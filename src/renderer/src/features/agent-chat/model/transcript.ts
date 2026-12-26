// The Agent panel's transcript: normalized live or stored provider events reduced to a flat list
// of items. Subagent items carry the Agent/Task tool call they belong to in `parent`.
import type { AgentMsg, McbEvent, ToolOutputRef } from '@shared/api'
import { extractBuildEvents } from '@shared/events'

export type Item =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: string[]
      point?: string
      timestamp?: number
      /** Sent while a turn ran, so it belongs to that turn. */
      steer?: 'read' | 'dropped'
    } // workspace-relative paths
  | {
      kind: 'text'
      id: string
      text: string
      parent: string | null
      live?: boolean
      plan?: boolean // a plan-mode proposal
      timestamp?: number
    }
  | {
      kind: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parent: string | null
      result?: string
      error?: boolean
      events?: McbEvent[] // a Bash run of build.py: its @hyb lines
      output?: ToolOutputRef
    }
  | { kind: 'note'; id: string; text: string; error?: boolean }

export const isBuildRun = (input: Record<string, unknown>): boolean => {
  const cmd = String(input.command ?? '')
  return (
    /\bbuild(?:_[A-F])?\.py\b/.test(cmd) ||
    /(?:^|[\s"'/\\])[\w-]+\.py["']?\s+(?:proto|check|full|dump)\b/.test(cmd)
  )
}

function applyToolResult(
  t: Extract<Item, { kind: 'tool' }>,
  m: Extract<AgentMsg, { type: 'tool-result' }>
): Extract<Item, { kind: 'tool' }> {
  const extracted = m.events ?? (isBuildRun(t.input) ? extractBuildEvents(m.text) : undefined)
  const events =
    extracted && extracted.length > 0 ? extracted : isBuildRun(t.input) ? [] : undefined
  return {
    kind: 'tool',
    id: t.id,
    name: t.name,
    input: t.input,
    parent: t.parent,
    result: m.text,
    error: m.error,
    events,
    ...(m.output ? { output: m.output } : {})
  }
}

function makeTextItem(
  m: Extract<AgentMsg, { type: 'text' }>,
  previous: Item | undefined,
  liveItem: Extract<Item, { kind: 'text' }> | undefined
): Extract<Item, { kind: 'text' }> {
  const timestamp =
    m.timestamp ??
    (previous?.kind === 'text' ? previous.timestamp : undefined) ??
    liveItem?.timestamp
  return {
    kind: 'text',
    id: m.id,
    parent: m.parent,
    text: m.delta && previous?.kind === 'text' ? previous.text + m.text : m.text,
    ...(m.delta ? { live: true } : {}),
    ...(m.plan ? { plan: true } : {}),
    ...(timestamp !== undefined ? { timestamp } : {})
  }
}

function makeSimpleItem(
  m: Exclude<AgentMsg, { type: 'suggestion' | 'steer' | 'tool-result' | 'text' }>,
  previous: Item | undefined
): Item {
  if (m.type === 'tool')
    return { kind: 'tool', id: m.id, name: m.name, input: m.input, parent: m.parent }
  if (m.type === 'user') {
    const timestamp = m.timestamp ?? (previous?.kind === 'user' ? previous.timestamp : undefined)
    return {
      kind: 'user',
      id: m.id,
      text: m.text,
      ...(m.point ? { point: m.point } : {}),
      ...(m.steer ? { steer: 'read' } : {}),
      ...(timestamp !== undefined ? { timestamp } : {})
    }
  }
  return { kind: 'note', id: m.id, text: m.text, error: m.error }
}

interface TranscriptIndex {
  length: number
  firstById: Map<string, number>
  dupsById: Map<string, number[]> | null
  toolById: Map<string, number>
  liveText: Set<number>
}

const indexCache = new WeakMap<readonly Item[], TranscriptIndex>()

function indexAppend(idx: TranscriptIndex, item: Item, at: number): void {
  if (!idx.firstById.has(item.id)) {
    idx.firstById.set(item.id, at)
  } else {
    if (!idx.dupsById) idx.dupsById = new Map()
    let list = idx.dupsById.get(item.id)
    if (!list) {
      list = []
      idx.dupsById.set(item.id, list)
    }
    list.push(at)
  }
  if (item.kind === 'tool' && !idx.toolById.has(item.id)) {
    idx.toolById.set(item.id, at)
  }
  if (item.kind === 'text' && item.live) {
    idx.liveText.add(at)
  }
  idx.length = at + 1
}

function indexReplace(
  idx: TranscriptIndex,
  at: number,
  prev: Item,
  next: Item,
  items: readonly (Item | null)[]
): void {
  if (next.kind === 'text' && next.live) {
    idx.liveText.add(at)
  } else if (prev.kind === 'text' && prev.live) {
    idx.liveText.delete(at)
  }
  if (next.kind === 'tool') {
    const existing = idx.toolById.get(next.id)
    if (existing === undefined || at < existing) idx.toolById.set(next.id, at)
  } else if (prev.kind === 'tool' && idx.toolById.get(prev.id) === at) {
    const extras = idx.dupsById?.get(prev.id)
    const fallback = extras?.find((i) => items[i]?.kind === 'tool')
    if (fallback !== undefined) idx.toolById.set(prev.id, fallback)
    else idx.toolById.delete(prev.id)
  }
}

function findTextInIndex(
  items: readonly (Item | null)[],
  idx: TranscriptIndex,
  id: string
): Extract<Item, { kind: 'text' }> | undefined {
  const first = idx.firstById.get(id)
  if (first === undefined) return undefined
  const firstItem = items[first]
  if (firstItem?.kind === 'text') return firstItem
  const extras = idx.dupsById?.get(id)
  if (extras) {
    for (const i of extras) {
      const item = items[i]
      if (item?.kind === 'text') return item
    }
  }
  return undefined
}

function createEmptyIndex(): TranscriptIndex {
  return {
    length: 0,
    firstById: new Map(),
    dupsById: null,
    toolById: new Map(),
    liveText: new Set()
  }
}

function buildIndex(items: readonly Item[]): TranscriptIndex {
  const idx = createEmptyIndex()
  for (let i = 0; i < items.length; i++) indexAppend(idx, items[i], i)
  return idx
}

function getValidIndex(items: readonly Item[]): TranscriptIndex | undefined {
  const idx = indexCache.get(items)
  return idx && idx.length === items.length ? idx : undefined
}

function getOrCreateIndex(items: readonly Item[]): TranscriptIndex {
  let idx = getValidIndex(items)
  if (!idx) {
    idx = buildIndex(items)
    indexCache.set(items, idx)
  }
  return idx
}

function takeIndex(items: readonly Item[]): TranscriptIndex {
  const idx = getValidIndex(items)
  if (idx) {
    indexCache.delete(items)
    return idx
  }
  return buildIndex(items)
}

/**
 * Ordered indexed transcript builder for O(N) session hydration with the exact semantics of `reduce`.
 * Uses append-only slots with tombstones for removed `live:` items so map indices stay stable.
 */
export class TranscriptBuilder {
  private readonly slots: (Item | null)[] = []
  private tombstones = 0
  private idx: TranscriptIndex = createEmptyIndex()

  constructor(initial?: readonly Item[]) {
    if (initial) {
      for (const item of initial) this.appendSlot(item)
    }
  }

  push(m: AgentMsg): this {
    if (m.type === 'suggestion' || m.type === 'steer') return this
    if (m.type === 'tool-result') {
      const at = this.idx.toolById.get(m.id)
      if (at === undefined) return this
      const t = this.slots[at] as Extract<Item, { kind: 'tool' }>
      this.slots[at] = applyToolResult(t, m)
      return this
    }
    if (m.type === 'text') {
      let liveItem: Extract<Item, { kind: 'text' }> | undefined
      if (m.replaceLive) {
        const liveId = `live:${m.parent ?? ''}`
        liveItem = findTextInIndex(this.slots, this.idx, liveId)
        this.removeAllById(liveId)
      }
      const at = this.idx.firstById.get(m.id)
      const previous = at !== undefined ? (this.slots[at] ?? undefined) : undefined
      const item = makeTextItem(m, previous, liveItem)
      if (at === undefined) this.appendSlot(item)
      else this.replaceSlot(at, item)
      return this
    }
    if (m.type === 'turn-end') {
      if (this.idx.liveText.size > 0) {
        for (const i of this.idx.liveText) {
          const cur = this.slots[i]
          if (cur?.kind === 'text' && cur.live) this.slots[i] = { ...cur, live: false }
        }
        this.idx.liveText.clear()
      }
      this.appendSlot({ kind: 'note', id: m.id, text: m.text, error: m.error })
      return this
    }
    const at = this.idx.firstById.get(m.id)
    const previous = at !== undefined ? (this.slots[at] ?? undefined) : undefined
    const item = makeSimpleItem(m, previous)
    if (at === undefined) this.appendSlot(item)
    else this.replaceSlot(at, item)
    return this
  }

  pushAll(msgs: Iterable<AgentMsg>): this {
    for (const m of msgs) this.push(m)
    return this
  }

  pushLive(m: AgentMsg, now = Date.now()): this {
    if (m.type === 'user' && m.timestamp === undefined) {
      return this.push({ ...m, timestamp: now })
    }
    if (m.type === 'text' && m.timestamp === undefined) {
      const lookupId = m.replaceLive ? `live:${m.parent ?? ''}` : m.id
      const existing = findTextInIndex(this.slots, this.idx, lookupId)
      const timestamp = existing?.timestamp ?? now
      return this.push({ ...m, timestamp })
    }
    return this.push(m)
  }

  toItems(): Item[] {
    if (this.tombstones === 0) return this.slots.slice() as Item[]
    const out: Item[] = []
    for (const slot of this.slots) {
      if (slot !== null) out.push(slot)
    }
    return out
  }

  /** Consumes this builder into an `Item[]` with a warm `TranscriptIndex` attached. */
  finish(): Item[] {
    if (this.tombstones === 0) {
      const out = this.slots.slice() as Item[]
      const idx = this.idx
      idx.length = out.length
      this.slots.length = 0
      this.idx = createEmptyIndex()
      indexCache.set(out, idx)
      return out
    }
    const out: Item[] = []
    const compactIdx = createEmptyIndex()
    for (const slot of this.slots) {
      if (slot !== null) {
        const at = out.length
        out.push(slot)
        indexAppend(compactIdx, slot, at)
      }
    }
    this.slots.length = 0
    this.tombstones = 0
    this.idx = createEmptyIndex()
    indexCache.set(out, compactIdx)
    return out
  }

  private appendSlot(item: Item): void {
    const at = this.slots.length
    this.slots.push(item)
    indexAppend(this.idx, item, at)
  }

  private replaceSlot(at: number, next: Item): void {
    const prev = this.slots[at]!
    this.slots[at] = next
    indexReplace(this.idx, at, prev, next, this.slots)
  }

  private tombstone(at: number): void {
    if (this.slots[at] !== null) {
      this.slots[at] = null
      this.tombstones++
    }
    this.idx.liveText.delete(at)
  }

  private removeAllById(id: string): void {
    const first = this.idx.firstById.get(id)
    if (first === undefined) return
    this.tombstone(first)
    this.idx.firstById.delete(id)
    const extras = this.idx.dupsById?.get(id)
    if (extras) {
      for (const i of extras) this.tombstone(i)
      this.idx.dupsById!.delete(id)
    }
    this.idx.toolById.delete(id)
  }
}

/** Reconstructs a transcript from stored or replayed messages in O(N) time. */
export function buildTranscript(msgs: Iterable<AgentMsg>, initial?: readonly Item[]): Item[] {
  if (Array.isArray(msgs) && msgs.length === 0) return initial ? [...initial] : []
  return new TranscriptBuilder(initial).pushAll(msgs).finish()
}

function reduceIndexed(items: Item[], m: AgentMsg): Item[] {
  if (m.type === 'suggestion' || m.type === 'steer') return items
  if (m.type === 'tool-result') {
    const readIdx = getOrCreateIndex(items)
    const at = readIdx.toolById.get(m.id)
    if (at === undefined) return items
    const idx = takeIndex(items)
    const t = items[at] as Extract<Item, { kind: 'tool' }>
    const next = items.with(at, applyToolResult(t, m))
    indexCache.set(next, idx)
    return next
  }
  if (m.type === 'turn-end') {
    const idx = takeIndex(items)
    const next = items.slice()
    if (idx.liveText.size > 0) {
      for (const i of idx.liveText) {
        const cur = next[i]
        if (cur?.kind === 'text' && cur.live) next[i] = { ...cur, live: false }
      }
      idx.liveText.clear()
    }
    const note: Item = { kind: 'note', id: m.id, text: m.text, error: m.error }
    next.push(note)
    indexAppend(idx, note, next.length - 1)
    indexCache.set(next, idx)
    return next
  }
  if (m.type === 'text') {
    const idx = takeIndex(items)
    let liveItem: Extract<Item, { kind: 'text' }> | undefined
    let base: Item[] = items
    if (m.replaceLive) {
      const liveId = `live:${m.parent ?? ''}`
      liveItem = findTextInIndex(items, idx, liveId)
      const firstLive = idx.firstById.get(liveId)
      if (firstLive !== undefined) {
        const dups = idx.dupsById?.get(liveId)
        if ((!dups || dups.length === 0) && firstLive === items.length - 1) {
          // Fast tail removal: no remaining indices shift.
          const removed = items[firstLive]
          idx.firstById.delete(liveId)
          idx.toolById.delete(liveId)
          if (removed.kind === 'text' && removed.live) idx.liveText.delete(firstLive)
          idx.length = firstLive
          const at = idx.firstById.get(m.id)
          const item = makeTextItem(m, at !== undefined ? items[at] : undefined, liveItem)
          if (at === undefined) {
            const next = items.with(firstLive, item)
            indexAppend(idx, item, firstLive)
            indexCache.set(next, idx)
            return next
          }
          const next = items.slice(0, firstLive)
          const prev = next[at]
          next[at] = item
          indexReplace(idx, at, prev, item, next)
          indexCache.set(next, idx)
          return next
        }
        // Non-tail removal: only re-index items from firstLive onward.
        idx.firstById.delete(liveId)
        idx.dupsById?.delete(liveId)
        idx.toolById.delete(liveId)
        const kept = items.slice(0, firstLive)
        for (let oldIdx = firstLive; oldIdx < items.length; oldIdx++) {
          const cur = items[oldIdx]
          if (cur.id === liveId) {
            idx.liveText.delete(oldIdx)
            continue
          }
          const newIdx = kept.length
          kept.push(cur)
          if (cur.kind === 'text' && cur.live) {
            idx.liveText.delete(oldIdx)
            idx.liveText.add(newIdx)
          }
          if (idx.firstById.get(cur.id) === oldIdx) {
            idx.firstById.set(cur.id, newIdx)
          } else {
            const list = idx.dupsById?.get(cur.id)
            if (list) {
              const pos = list.indexOf(oldIdx)
              if (pos >= 0) list[pos] = newIdx
            }
          }
          if (cur.kind === 'tool' && idx.toolById.get(cur.id) === oldIdx) {
            idx.toolById.set(cur.id, newIdx)
          }
        }
        idx.length = kept.length
        base = kept
      }
    }
    const at = idx.firstById.get(m.id)
    const prev = at !== undefined ? base[at] : undefined
    const item = makeTextItem(m, prev, liveItem)
    let next: Item[]
    if (at === undefined) {
      next = base === items ? items.slice() : base
      next.push(item)
      indexAppend(idx, item, next.length - 1)
    } else {
      next = base === items ? items.with(at, item) : base
      if (base !== items) next[at] = item
      indexReplace(idx, at, prev!, item, next)
    }
    indexCache.set(next, idx)
    return next
  }
  const idx = takeIndex(items)
  const at = idx.firstById.get(m.id)
  const prev = at !== undefined ? items[at] : undefined
  const item = makeSimpleItem(m, prev)
  let next: Item[]
  if (at === undefined) {
    next = items.slice()
    next.push(item)
    indexAppend(idx, item, next.length - 1)
  } else {
    next = items.with(at, item)
    indexReplace(idx, at, prev!, item, next)
  }
  indexCache.set(next, idx)
  return next
}

export function reduce(items: Item[], m: AgentMsg): Item[] {
  return reduceIndexed(items, m)
}

/** Applies a live event, stamping `now` when the provider did not include a timestamp. */
export function reduceLive(items: Item[], m: AgentMsg, now = Date.now()): Item[] {
  if (m.type === 'user' && m.timestamp === undefined) {
    return reduceIndexed(items, { ...m, timestamp: now })
  }
  if (m.type === 'text' && m.timestamp === undefined) {
    const lookupId = m.replaceLive ? `live:${m.parent ?? ''}` : m.id
    const existing = findTextInIndex(items, getOrCreateIndex(items), lookupId)
    const timestamp = existing?.timestamp ?? now
    return reduceIndexed(items, { ...m, timestamp })
  }
  return reduceIndexed(items, m)
}

/** O(1) lookup for the first tool item matching `id` when `items` is indexed, falling back to a scan. */
export function findToolById(
  items: readonly Item[],
  id: string
): Extract<Item, { kind: 'tool' }> | undefined {
  const idx = getValidIndex(items)
  if (idx) {
    const at = idx.toolById.get(id)
    const item = at !== undefined ? items[at] : undefined
    return item?.kind === 'tool' ? item : undefined
  }
  return items.find((x): x is Extract<Item, { kind: 'tool' }> => x.kind === 'tool' && x.id === id)
}

/** Appends a single item while transferring any warm transcript index in O(1). */
export function appendTranscriptItem(items: Item[], item: Item): Item[] {
  const idx = getValidIndex(items)
  const next = items.slice()
  next.push(item)
  if (idx) {
    indexCache.delete(items)
    indexAppend(idx, item, next.length - 1)
    indexCache.set(next, idx)
  }
  return next
}

/** Attaches a persisted turn checkpoint `point` to a user item in O(1) when indexed. */
export function patchUserPoint(items: Item[], id: string, point: string): Item[] {
  const idx = getValidIndex(items)
  if (idx) {
    const at = idx.firstById.get(id)
    if (at === undefined) return items
    const dups = idx.dupsById?.get(id)
    if (!dups || dups.length === 0) {
      const cur = items[at]
      if (cur.kind !== 'user') return items
      indexCache.delete(items)
      const next = items.with(at, { ...cur, point })
      indexCache.set(next, idx)
      return next
    }
  }
  return items.map((x) => (x.kind === 'user' && x.id === id ? { ...x, point } : x))
}

/**
 * Prepends an older history page while deduplicating overlapping ids without allocating a
 * full-history Set over `current`: reuses `current`'s live index in O(|older|) time when warm,
 * otherwise indexes only `older`'s ids in O(|older|) memory.
 */
export function prependOlderItems(older: readonly Item[], current: Item[]): Item[] {
  if (!older.length) return current
  if (!current.length) return older as Item[]
  const idx = getValidIndex(current)
  let fresh: readonly Item[]
  if (idx) {
    fresh = older.filter((x) => !idx.firstById.has(x.id))
  } else {
    const olderIds = new Set<string>()
    for (const item of older) olderIds.add(item.id)
    const seen = new Set<string>()
    for (const item of current) {
      if (olderIds.has(item.id)) {
        seen.add(item.id)
        if (seen.size === olderIds.size) break
      }
    }
    fresh = seen.size === 0 ? older : older.filter((x) => !seen.has(x.id))
  }
  if (!fresh.length) return current
  return [...fresh, ...current]
}

/** The newest event of each kind in a job card. */
export function jobSummary(events: McbEvent[]): {
  [K in 'stage' | 'lint' | 'wrote' | 'sheet' | 'done']: Extract<McbEvent, { event: K }> | undefined
} {
  const last = <E extends McbEvent['event']>(e: E): Extract<McbEvent, { event: E }> | undefined =>
    events.findLast((x) => x.event === e) as Extract<McbEvent, { event: E }> | undefined
  return {
    stage: last('stage'),
    lint: last('lint'),
    wrote: last('wrote'),
    sheet: last('sheet'),
    done: last('done')
  }
}

const VERBS: [RegExp, string][] = [
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, 'Editing'],
  [/^Read$/, 'Reading'],
  [/^(Grep|Glob|LS|ToolSearch)$/, 'Searching'],
  [/^Web(Fetch|Search)$/, 'Browsing'],
  [/^(Agent|Task)$/, 'Delegating'],
  [/^(TodoWrite|ExitPlanMode)$/, 'Planning'],
  [/^(AskUserQuestion|request_user_input)$/, 'Asking'],
  [/__request_review$/, 'Waiting for review']
]

/** What a working agent is doing now, for the status line: its newest unfinished tool, else writing or thinking. */
export function activity(items: Item[], asks: number, compacting = false): string {
  if (asks) return 'Waiting for you'
  if (compacting) return 'Compacting'
  const tool = items.findLast((x) => x.kind === 'tool' && x.result === undefined)
  if (tool?.kind === 'tool') {
    if (tool.name === 'Bash') return isBuildRun(tool.input) ? 'Building' : 'Running'
    return VERBS.find(([re]) => re.test(tool.name))?.[1] ?? 'Working'
  }
  const last = items.at(-1)
  return last?.kind === 'text' && last.live ? 'Writing' : 'Thinking'
}
