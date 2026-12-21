import { isBuildRun, type Item } from './transcript'

export const VIRTUALIZE_THRESHOLD = 24
export const DEFAULT_VIEWPORT_HEIGHT = 640
export const OVERSCAN_PX = 480
export const MIN_OVERSCAN_ROWS = 4
export const ROW_GAP = 12
export const NEAR_BOTTOM_PX = 80
export const LOAD_OLDER_THRESHOLD_PX = 120

const SUBAGENT = new Set(['Agent', 'Task'])
const MAX_READING_POSITIONS = 64
const MAX_SAVED_HEIGHTS_PER_THREAD = 1200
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

export interface ReadingPosition {
  stick: boolean
  scrollTop: number
  anchorKey: string | null
  anchorOffset: number
  heights: Map<string, number>
}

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
  if (item.kind === 'note') return 32
  if (item.kind === 'user') {
    const lines = Math.ceil(Math.max(1, item.text.length) / 52) + countNewlines(item.text)
    return 44 + Math.min(360, lines * 22) + (item.attachments?.length ? 56 : 0)
  }
  if (item.kind === 'text') {
    if (item.plan && !item.live) return 240
    const lines = Math.ceil(Math.max(1, item.text.length) / 58) + countNewlines(item.text)
    return 36 + Math.min(480, lines * 22)
  }
  if (SUBAGENT.has(item.name)) {
    const nested = childrenByParent?.get(item.id)?.length ?? 0
    return 84 + Math.min(420, nested * 40)
  }
  if (isBuildRun(item.input) || (item.events && item.events.length > 0)) {
    return item.events?.some((e) => e.event === 'wrote') ? 132 : 88
  }
  return 36
}

/**
 * Projects a flat transcript into top-level virtualizable rows and an O(1) parent-to-children map
 * for nested subagents, preserving stable IDs and filtering out open ask placeholders.
 */
export function projectTranscript(
  items: readonly Item[],
  openAskIds: ReadonlySet<string>
): ProjectedTranscript {
  const topItems: Item[] = []
  const childrenByParent = new Map<string, Item[]>()

  for (const item of items) {
    if (item.kind === 'user' || item.kind === 'note') {
      topItems.push(item)
      continue
    }
    if (item.parent !== null) {
      let list = childrenByParent.get(item.parent)
      if (!list) {
        list = []
        childrenByParent.set(item.parent, list)
      }
      list.push(item)
      continue
    }
    if (
      item.kind === 'tool' &&
      (item.name === 'ExitPlanMode' || item.name === 'AskUserQuestion') &&
      openAskIds.has(item.id)
    ) {
      continue
    }
    topItems.push(item)
  }

  const rows: ProjectedRow[] = new Array(topItems.length)
  const indexByKey = new Map<string, number>()
  const seenCounts = new Map<string, number>()

  for (let i = 0; i < topItems.length; i++) {
    const item = topItems[i]
    const seen = seenCounts.get(item.id) ?? 0
    seenCounts.set(item.id, seen + 1)
    const key = seen === 0 ? item.id : `${item.id}#${seen}`
    rows[i] = {
      key,
      item,
      estimate: estimateRowHeight(item, childrenByParent)
    }
    indexByKey.set(key, i)
  }

  return { rows, childrenByParent, indexByKey }
}

export function computeVirtualMetrics(
  rows: readonly ProjectedRow[],
  heights: ReadonlyMap<string, number>,
  gap = ROW_GAP
): VirtualMetrics {
  const n = rows.length
  const offsets = new Float64Array(n + 1)
  let y = 0
  for (let i = 0; i < n; i++) {
    offsets[i] = y
    const h = heights.get(rows[i].key) ?? rows[i].estimate
    y += h + (i < n - 1 ? gap : 0)
  }
  offsets[n] = y
  return { offsets, totalHeight: y }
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

const readingPositions = new Map<string, ReadingPosition>()

export function getReadingPosition(key: string): ReadingPosition | undefined {
  const found = readingPositions.get(key)
  if (!found) return undefined
  // Refresh LRU order on read
  readingPositions.delete(key)
  readingPositions.set(key, found)
  return found
}

export function saveReadingPosition(key: string, pos: ReadingPosition): void {
  const boundedHeights = new Map<string, number>()
  if (pos.heights.size <= MAX_SAVED_HEIGHTS_PER_THREAD) {
    for (const [k, v] of pos.heights) boundedHeights.set(k, v)
  } else {
    let skip = pos.heights.size - MAX_SAVED_HEIGHTS_PER_THREAD
    for (const [k, v] of pos.heights) {
      if (skip > 0) {
        skip--
        continue
      }
      boundedHeights.set(k, v)
    }
  }
  readingPositions.delete(key)
  readingPositions.set(key, { ...pos, heights: boundedHeights })
  while (readingPositions.size > MAX_READING_POSITIONS) {
    const oldest = readingPositions.keys().next().value
    if (oldest === undefined) break
    readingPositions.delete(oldest)
  }
}

export function clearReadingPosition(key: string): void {
  readingPositions.delete(key)
}

export function clearAllReadingPositions(): void {
  readingPositions.clear()
}
