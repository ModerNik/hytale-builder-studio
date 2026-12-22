import { isBuildRun, type Item } from './transcript'
import { turnFooterLabel } from './turns'

export const VIRTUALIZE_THRESHOLD = 24
export const DEFAULT_VIEWPORT_HEIGHT = 640
export const OVERSCAN_PX = 480
export const MIN_OVERSCAN_ROWS = 4
export const ROW_GAP = 12
export const NEAR_BOTTOM_PX = 80
export const LOAD_OLDER_THRESHOLD_PX = 120

const SUBAGENT = new Set(['Agent', 'Task'])
const MAX_PINNED_SELECTION_ROWS = 80

export interface ProjectedRow {
  key: string
  item: Item
  estimate: number
}

export interface ProjectedTranscript {
  rows: ProjectedRow[]
  childrenByParent: Map<string, Item[]>
  indexByKey: Map<string, number>
}

export interface VirtualMetrics {
  /** Prefix layout positions: offsets[i] is top of row i, offsets[rows.length] is totalHeight. */
  offsets: Float64Array
  totalHeight: number
}

export interface VirtualSegment {
  index: number
  row: ProjectedRow
  /** Exact vertical space (margin-top in flex column) between the previous mounted segment and this row. */
  spacerBefore: number
}

export interface VirtualWindow {
  virtualized: boolean
  startIndex: number
  endIndex: number
  segments: VirtualSegment[]
  spacerAfter: number
  totalHeight: number
}

export interface ScrollAnchor {
  key: string
  /** Signed distance from the scroll viewport's top edge to the anchor row's top edge (`rowTop - scrollTop`). */
  offset: number
}

export {
  clearAllReadingPositions,
  clearReadingPosition,
  getReadingPosition,
  saveReadingPosition,
  type ReadingPosition
} from './reading-position'

function countNewlines(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

export function estimateRowHeight(
  item: Item,
  childrenByParent?: ReadonlyMap<string, readonly Item[]>
): number {
  if (item.kind === 'note') return turnFooterLabel(item) === undefined ? 32 : 16
  if (item.kind === 'user') {
    const lines = Math.ceil(Math.max(1, item.text.length) / 52) + countNewlines(item.text)
    return 30 + Math.min(360, lines * 22) + (item.attachments?.length ? 56 : 0)
  }
  if (item.kind === 'text') {
    if (item.plan && !item.live) return 240
    const lines = Math.ceil(Math.max(1, item.text.length) / 58) + countNewlines(item.text)
    return 8 + Math.min(480, lines * 22)
  }
  if (SUBAGENT.has(item.name)) {
    const nested = childrenByParent?.get(item.id)?.length ?? 0
    return 84 + Math.min(420, nested * 40)
  }
  if (isBuildRun(item.input) || (item.events && item.events.length > 0)) {
    return item.events?.some((e) => e.event === 'wrote') ? 86 : 76
  }
  return 16
}

interface ProjectionMeta {
  items: readonly Item[]
  openAskIds: ReadonlySet<string>
  /** Maps each item index to its row index (>= 0), or -1 if nested or filtered. */
  itemToRow: Int32Array
  /** Per-id occurrence counts among top-level rows. */
  seenCounts: Map<string, number>
}

interface MetricsMeta {
  rows: readonly ProjectedRow[]
  heights: ReadonlyMap<string, number>
  gap: number
}

const projectionMeta = new WeakMap<ProjectedTranscript, ProjectionMeta>()
const metricsMeta = new WeakMap<VirtualMetrics, MetricsMeta>()
const MAX_INCREMENTAL_PATCHES = 16
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

function snapshotStringSet(s: ReadonlySet<string>): ReadonlySet<string> {
  return s.size === 0 ? EMPTY_STRING_SET : new Set(s)
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const v of a) if (!b.has(v)) return false
  return true
}

function isFilteredOpenAsk(item: Item, openAskIds: ReadonlySet<string>): boolean {
  return (
    item.kind === 'tool' &&
    (item.name === 'ExitPlanMode' || item.name === 'AskUserQuestion') &&
    openAskIds.has(item.id)
  )
}

function itemParent(item: Item): string | null {
  return item.kind === 'user' || item.kind === 'note' ? null : item.parent
}

function tryIncrementalProject(
  items: readonly Item[],
  openAskIds: ReadonlySet<string>,
  prev: ProjectedTranscript,
  prevMeta: ProjectionMeta
): ProjectedTranscript | null {
  const prevItems = prevMeta.items
  const prevLen = prevItems.length
  const len = items.length
  if (len < prevLen) return null

  const changed: number[] = []
  for (let i = 0; i < prevLen; i++) {
    if (items[i] !== prevItems[i]) {
      changed.push(i)
      if (changed.length > MAX_INCREMENTAL_PATCHES) return null
    }
  }

  // Validate that every changed index keeps the same structural role (top-level / same parent / filtered).
  let keyChanges = len > prevLen
  let renamedTargets: Set<string> | null = null
  for (const i of changed) {
    const oldItem = prevItems[i]
    const newItem = items[i]
    const oldParent = itemParent(oldItem)
    const newParent = itemParent(newItem)
    if (oldParent !== newParent) return null
    if (oldParent === null) {
      const oldFiltered = isFilteredOpenAsk(oldItem, openAskIds)
      const newFiltered = isFilteredOpenAsk(newItem, openAskIds)
      if (oldFiltered !== newFiltered) return null
      if (!oldFiltered && oldItem.id !== newItem.id) {
        if (
          prev.indexByKey.size !== prev.rows.length ||
          (prevMeta.seenCounts.get(oldItem.id) ?? 0) !== 1 ||
          prevMeta.seenCounts.has(newItem.id) ||
          prev.indexByKey.has(newItem.id) ||
          renamedTargets?.has(newItem.id)
        ) {
          return null
        }
        if (!renamedTargets) renamedTargets = new Set()
        renamedTargets.add(newItem.id)
        keyChanges = true
      }
    }
  }

  let rows: ProjectedRow[] = prev.rows
  let rowsCopied = false
  const ensureRows = (): ProjectedRow[] => {
    if (!rowsCopied) {
      rows = prev.rows.slice()
      rowsCopied = true
    }
    return rows
  }

  let childrenByParent = prev.childrenByParent
  let childrenCopied = false
  const ensureChildren = (): Map<string, Item[]> => {
    if (!childrenCopied) {
      childrenByParent = new Map(prev.childrenByParent)
      childrenCopied = true
    }
    return childrenByParent
  }

  let indexByKey = prev.indexByKey
  let seenCounts = prevMeta.seenCounts
  let itemToRow = prevMeta.itemToRow
  if (keyChanges) {
    indexByKey = new Map(prev.indexByKey)
    seenCounts = new Map(prevMeta.seenCounts)
    itemToRow = new Int32Array(len)
    itemToRow.set(prevMeta.itemToRow)
  }

  const touchedParents = new Set<string>()
  const grownParents = new Set<string>()

  // Apply in-place updates
  for (const i of changed) {
    const oldItem = prevItems[i]
    const newItem = items[i]
    const parent = itemParent(newItem)
    if (parent !== null) {
      const map = ensureChildren()
      const curList = map.get(parent)
      if (!curList) return null
      const pos = curList.indexOf(oldItem)
      if (pos < 0 || curList.indexOf(oldItem, pos + 1) >= 0) return null
      map.set(parent, curList.with(pos, newItem))
      touchedParents.add(parent)
      continue
    }
    const r = itemToRow[i]
    if (r < 0) continue
    const prevRow = rows[r]
    let key = prevRow.key
    if (oldItem.id !== newItem.id) {
      indexByKey.delete(prevRow.key)
      seenCounts.delete(oldItem.id)
      key = newItem.id
      seenCounts.set(newItem.id, 1)
      indexByKey.set(key, r)
    }
    ensureRows()[r] = {
      key,
      item: newItem,
      estimate: estimateRowHeight(newItem, childrenByParent)
    }
  }

  // Apply tail appends
  for (let i = prevLen; i < len; i++) {
    const item = items[i]
    const parent = itemParent(item)
    if (parent !== null) {
      itemToRow[i] = -1
      const map = ensureChildren()
      const prevList = map.get(parent)
      map.set(parent, prevList ? [...prevList, item] : [item])
      grownParents.add(parent)
      continue
    }
    if (isFilteredOpenAsk(item, openAskIds)) {
      itemToRow[i] = -1
      continue
    }
    const r = ensureRows().length
    itemToRow[i] = r
    const seen = seenCounts.get(item.id) ?? 0
    seenCounts.set(item.id, seen + 1)
    const key = seen === 0 ? item.id : `${item.id}#${seen}`
    rows.push({
      key,
      item,
      estimate: estimateRowHeight(item, childrenByParent)
    })
    indexByKey.set(key, r)
  }

  // Refresh subagent parent estimates if new nested children were appended
  for (const parentId of grownParents) {
    if ((seenCounts.get(parentId) ?? 0) > 1) return null
    const parentRowIdx = indexByKey.get(parentId)
    if (parentRowIdx === undefined) continue
    const parentRow = rows[parentRowIdx]
    if (parentRow.item.kind === 'tool' && SUBAGENT.has(parentRow.item.name)) {
      const nextEst = estimateRowHeight(parentRow.item, childrenByParent)
      if (nextEst !== parentRow.estimate) {
        ensureRows()[parentRowIdx] = { ...parentRow, estimate: nextEst }
      }
    }
  }

  if (!rowsCopied && !childrenCopied && !keyChanges && touchedParents.size === 0) {
    return prev
  }

  const result: ProjectedTranscript = { rows, childrenByParent, indexByKey }
  projectionMeta.set(result, {
    items,
    openAskIds: prevMeta.openAskIds,
    itemToRow,
    seenCounts
  })
  return result
}

/**
 * Projects a flat transcript into top-level virtualizable rows and an O(1) parent-to-children map
 * for nested subagents, preserving stable IDs and filtering out open ask placeholders.
 * When `prev` is provided, unchanged `ProjectedRow` objects and `childrenByParent` arrays keep
 * referential identity across streaming deltas, tool results, turn-ends, and history prepends.
 */
export function projectTranscript(
  items: readonly Item[],
  openAskIds: ReadonlySet<string>,
  prev?: ProjectedTranscript
): ProjectedTranscript {
  const prevMeta = prev ? projectionMeta.get(prev) : undefined
  if (prev && prevMeta && sameStringSet(prevMeta.openAskIds, openAskIds)) {
    if (prevMeta.items === items) return prev
    const incremental = tryIncrementalProject(items, openAskIds, prev, prevMeta)
    if (incremental) return incremental
  }

  const topItems: Item[] = []
  const childrenByParent = new Map<string, Item[]>()
  const itemToRow = new Int32Array(items.length)

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.kind === 'user' || item.kind === 'note') {
      itemToRow[i] = topItems.length
      topItems.push(item)
      continue
    }
    if (item.parent !== null) {
      itemToRow[i] = -1
      let list = childrenByParent.get(item.parent)
      if (!list) {
        list = []
        childrenByParent.set(item.parent, list)
      }
      list.push(item)
      continue
    }
    if (isFilteredOpenAsk(item, openAskIds)) {
      itemToRow[i] = -1
      continue
    }
    itemToRow[i] = topItems.length
    topItems.push(item)
  }

  if (prev && prev.childrenByParent.size > 0 && childrenByParent.size > 0) {
    for (const [parentId, nextList] of childrenByParent) {
      const prevList = prev.childrenByParent.get(parentId)
      if (prevList && prevList.length === nextList.length) {
        let same = true
        for (let j = 0; j < nextList.length; j++) {
          if (prevList[j] !== nextList[j]) {
            same = false
            break
          }
        }
        if (same) childrenByParent.set(parentId, prevList)
      }
    }
  }

  const rows: ProjectedRow[] = new Array(topItems.length)
  const indexByKey = new Map<string, number>()
  const seenCounts = new Map<string, number>()

  for (let i = 0; i < topItems.length; i++) {
    const item = topItems[i]
    const seen = seenCounts.get(item.id) ?? 0
    seenCounts.set(item.id, seen + 1)
    const key = seen === 0 ? item.id : `${item.id}#${seen}`
    const prevIdx = prev?.indexByKey.get(key)
    const prevRow = prevIdx !== undefined ? prev!.rows[prevIdx] : undefined
    if (
      prevRow &&
      prevRow.item === item &&
      (item.kind !== 'tool' ||
        !SUBAGENT.has(item.name) ||
        childrenByParent.get(item.id) === prev!.childrenByParent.get(item.id))
    ) {
      rows[i] = prevRow
    } else {
      rows[i] = {
        key,
        item,
        estimate: estimateRowHeight(item, childrenByParent)
      }
    }
    indexByKey.set(key, i)
  }

  const result: ProjectedTranscript = { rows, childrenByParent, indexByKey }
  projectionMeta.set(result, {
    items,
    openAskIds: snapshotStringSet(openAskIds),
    itemToRow,
    seenCounts
  })
  return result
}

/** Creates a stateful per-component projector that threads `prev` into `projectTranscript`. */
export function createTranscriptProjector(): (
  items: readonly Item[],
  openAskIds: ReadonlySet<string>
) => ProjectedTranscript {
  let prev: ProjectedTranscript | undefined
  return (items, openAskIds) => {
    prev = projectTranscript(items, openAskIds, prev)
    return prev
  }
}

export function computeVirtualMetrics(
  rows: readonly ProjectedRow[],
  heights: ReadonlyMap<string, number>,
  gap = ROW_GAP,
  prev?: VirtualMetrics
): VirtualMetrics {
  const n = rows.length
  const prevMeta = prev ? metricsMeta.get(prev) : undefined
  if (prev && prevMeta && prevMeta.heights === heights && prevMeta.gap === gap) {
    if (prevMeta.rows === rows) return prev
    const prevRows = prevMeta.rows
    const minLen = Math.min(n, prevRows.length)
    let firstDiff = 0
    while (firstDiff < minLen && rows[firstDiff] === prevRows[firstDiff]) firstDiff++
    if (firstDiff === n && n === prevRows.length) return prev
    if (firstDiff > 0 && n > 0) {
      const start = n === prevRows.length ? firstDiff : Math.min(firstDiff, Math.max(0, minLen - 1))
      if (n === prevRows.length && start === n - 1) {
        const h = heights.get(rows[start].key) ?? rows[start].estimate
        if (prev.offsets[start] + h === prev.totalHeight) return prev
      }
      const offsets = new Float64Array(n + 1)
      offsets.set(prev.offsets.subarray(0, start + 1))
      let y = offsets[start]
      for (let i = start; i < n; i++) {
        offsets[i] = y
        const h = heights.get(rows[i].key) ?? rows[i].estimate
        y += h + (i < n - 1 ? gap : 0)
      }
      offsets[n] = y
      const res = { offsets, totalHeight: y }
      metricsMeta.set(res, { rows, heights, gap })
      return res
    }
  }

  const offsets = new Float64Array(n + 1)
  let y = 0
  for (let i = 0; i < n; i++) {
    offsets[i] = y
    const h = heights.get(rows[i].key) ?? rows[i].estimate
    y += h + (i < n - 1 ? gap : 0)
  }
  offsets[n] = y
  const res = { offsets, totalHeight: y }
  metricsMeta.set(res, { rows, heights, gap })
  return res
}

/** Creates a stateful per-component metrics calculator that threads `prev` into `computeVirtualMetrics`. */
export function createVirtualMetricsCalculator(): (
  rows: readonly ProjectedRow[],
  heights: ReadonlyMap<string, number>,
  gap?: number
) => VirtualMetrics {
  let prev: VirtualMetrics | undefined
  return (rows, heights, gap = ROW_GAP) => {
    prev = computeVirtualMetrics(rows, heights, gap, prev)
    return prev
  }
}

export function rowBottom(
  metrics: VirtualMetrics,
  index: number,
  rowCount: number,
  gap = ROW_GAP
): number {
  return index < rowCount - 1 ? metrics.offsets[index + 1] - gap : metrics.offsets[index + 1]
}

/** Binary search for the first row index whose end (`offsets[i + 1]`) is greater than `y`. */
export function findRowIndexAtOffset(metrics: VirtualMetrics, y: number): number {
  const count = metrics.offsets.length - 1
  if (count <= 0) return 0
  if (y <= 0) return 0
  if (y >= metrics.totalHeight) return count - 1

  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (metrics.offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function computeVirtualWindow(params: {
  rows: readonly ProjectedRow[]
  metrics: VirtualMetrics
  scrollTop: number
  viewportHeight: number
  overscanPx?: number
  minOverscanRows?: number
  pinnedKeys?: ReadonlySet<string>
  indexByKey?: ReadonlyMap<string, number>
  gap?: number
  threshold?: number
}): VirtualWindow {
  const {
    rows,
    metrics,
    scrollTop,
    viewportHeight,
    overscanPx = OVERSCAN_PX,
    minOverscanRows = MIN_OVERSCAN_ROWS,
    pinnedKeys,
    indexByKey,
    gap = ROW_GAP,
    threshold = VIRTUALIZE_THRESHOLD
  } = params
  const n = rows.length
  if (n === 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: -1,
      segments: [],
      spacerAfter: 0,
      totalHeight: 0
    }
  }

  if (n <= threshold) {
    const segments: VirtualSegment[] = new Array(n)
    for (let i = 0; i < n; i++) {
      segments[i] = { index: i, row: rows[i], spacerBefore: i === 0 ? 0 : gap }
    }
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: n - 1,
      segments,
      spacerAfter: 0,
      totalHeight: metrics.totalHeight
    }
  }

  const vp = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT
  const clampedScroll = Math.max(0, Math.min(scrollTop, Math.max(0, metrics.totalHeight - vp)))
  const visStart = findRowIndexAtOffset(metrics, clampedScroll)
  const visEnd = findRowIndexAtOffset(metrics, clampedScroll + vp)
  const startIndex = Math.max(
    0,
    Math.min(
      findRowIndexAtOffset(metrics, Math.max(0, clampedScroll - overscanPx)),
      visStart - minOverscanRows
    )
  )
  const endIndex = Math.min(
    n - 1,
    Math.max(
      findRowIndexAtOffset(metrics, clampedScroll + vp + overscanPx),
      visEnd + minOverscanRows
    )
  )

  const beforePinned: number[] = []
  const afterPinned: number[] = []
  if (pinnedKeys && pinnedKeys.size > 0 && indexByKey) {
    for (const key of pinnedKeys) {
      const idx = indexByKey.get(key)
      if (idx === undefined) continue
      if (idx < startIndex) beforePinned.push(idx)
      else if (idx > endIndex) afterPinned.push(idx)
    }
    if (beforePinned.length > 1) beforePinned.sort((a, b) => a - b)
    if (afterPinned.length > 1) afterPinned.sort((a, b) => a - b)
  }

  const mountedCount = beforePinned.length + (endIndex - startIndex + 1) + afterPinned.length
  const segments: VirtualSegment[] = new Array(mountedCount)
  let out = 0
  let prevIndex = -1

  const pushIndex = (idx: number): void => {
    const spacerBefore =
      prevIndex < 0
        ? metrics.offsets[idx]
        : metrics.offsets[idx] - rowBottom(metrics, prevIndex, n, gap)
    segments[out++] = { index: idx, row: rows[idx], spacerBefore }
    prevIndex = idx
  }

  for (const idx of beforePinned) pushIndex(idx)
  for (let idx = startIndex; idx <= endIndex; idx++) pushIndex(idx)
  for (const idx of afterPinned) pushIndex(idx)

  const lastBottom = rowBottom(metrics, prevIndex, n, gap)
  const spacerAfter = Math.max(0, metrics.totalHeight - lastBottom)

  return {
    virtualized: true,
    startIndex,
    endIndex,
    segments,
    spacerAfter,
    totalHeight: metrics.totalHeight
  }
}

/** Captures the top-most visible row anchor relative to the scroll viewport. */
export function captureAnchor(
  rows: readonly ProjectedRow[],
  metrics: VirtualMetrics,
  scrollTop: number,
  listOffsetTop = 0
): ScrollAnchor | null {
  if (rows.length === 0) return null
  const localY = Math.max(0, scrollTop - listOffsetTop)
  const idx = findRowIndexAtOffset(metrics, localY)
  return {
    key: rows[idx].key,
    offset: listOffsetTop + metrics.offsets[idx] - scrollTop
  }
}

/** Computes the new scrollTop that keeps `anchor` visually fixed after prepending or restoring rows. */
export function computePrependScrollTop(
  anchor: ScrollAnchor | null,
  nextMetrics: VirtualMetrics,
  nextIndexByKey: ReadonlyMap<string, number>,
  listOffsetTop = 0
): number | null {
  if (!anchor) return null
  const idx = nextIndexByKey.get(anchor.key)
  if (idx === undefined) return null
  return Math.max(0, listOffsetTop + nextMetrics.offsets[idx] - anchor.offset)
}

/**
 * Computes the scrollTop adjustment when a row changes height.
 * - Returns `null` when following bottom (caller pins to `scrollHeight`).
 * - Adjusts `scrollTop` by `newHeight - oldHeight` only when the row starts above the viewport top edge
 *   (so expanding a visible diff opens downward, while expanding an above-viewport diff or newly prepended
 *   row keeps current viewport content anchored).
 */
export function computeResizeScrollDelta(params: {
  rowTop: number
  oldHeight: number
  newHeight: number
  scrollTop: number
  stick: boolean
}): number | null {
  const { rowTop, oldHeight, newHeight, scrollTop, stick } = params
  if (stick) return null
  const delta = newHeight - oldHeight
  if (Math.abs(delta) < 0.5) return 0
  return rowTop < scrollTop - 0.5 ? delta : 0
}

/** Collects `[data-row-key]` values inside `container` that intersect the current DOM text selection. */
export function collectSelectedRowKeys(container: HTMLElement | null): string[] {
  if (!container || typeof window === 'undefined') return []
  const sel = window.getSelection?.()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return []
  const range = sel.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer) && !range.intersectsNode(container)) {
    return []
  }
  const nodes = container.querySelectorAll<HTMLElement>('[data-row-key]')
  const keys: string[] = []
  for (const node of nodes) {
    if (keys.length >= MAX_PINNED_SELECTION_ROWS) break
    try {
      if (range.intersectsNode(node) && node.dataset.rowKey) {
        keys.push(node.dataset.rowKey)
      }
    } catch {
      /* detached node during concurrent update */
    }
  }
  return keys
}
