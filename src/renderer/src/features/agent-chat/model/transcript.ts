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
  m: Exclude<AgentMsg, { type: 'suggestion' | 'tool-result' | 'text' }>,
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
      ...(timestamp !== undefined ? { timestamp } : {})
    }
  }
  return { kind: 'note', id: m.id, text: m.text, error: m.error }
}

/**
 * Ordered indexed transcript builder for O(N) session hydration with the exact semantics of `reduce`.
 * Uses append-only slots with tombstones for removed `live:` items so map indices stay stable.
 */
export class TranscriptBuilder {
  private readonly slots: (Item | null)[] = []
  private tombstones = 0
  private readonly indexById = new Map<string, number>()
  private duplicatesById: Map<string, number[]> | null = null
  private readonly toolIndexById = new Map<string, number>()
  private readonly liveTextSlots = new Set<number>()

  constructor(initial?: readonly Item[]) {
    if (initial) {
      for (const item of initial) this.appendSlot(item)
    }
  }

  push(m: AgentMsg): this {
    if (m.type === 'suggestion') return this
    if (m.type === 'tool-result') {
      const at = this.toolIndexById.get(m.id)
      if (at === undefined) return this
      const t = this.slots[at] as Extract<Item, { kind: 'tool' }>
      this.slots[at] = applyToolResult(t, m)
      return this
    }
    if (m.type === 'text') {
      let liveItem: Extract<Item, { kind: 'text' }> | undefined
      if (m.replaceLive) {
        const liveId = `live:${m.parent ?? ''}`
        liveItem = this.findTextById(liveId)
        this.removeAllById(liveId)
      }
      const at = this.indexById.get(m.id)
      const previous = at !== undefined ? (this.slots[at] ?? undefined) : undefined
      const item = makeTextItem(m, previous, liveItem)
      if (at === undefined) this.appendSlot(item)
      else this.replaceSlot(at, item)
      return this
    }
    if (m.type === 'turn-end') {
      if (this.liveTextSlots.size > 0) {
        for (const idx of this.liveTextSlots) {
          const cur = this.slots[idx]
          if (cur?.kind === 'text' && cur.live) this.slots[idx] = { ...cur, live: false }
        }
        this.liveTextSlots.clear()
      }
      this.appendSlot({ kind: 'note', id: m.id, text: m.text, error: m.error })
      return this
    }
    const at = this.indexById.get(m.id)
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
      const existing = this.findTextById(lookupId)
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

  private appendSlot(item: Item): void {
    const idx = this.slots.length
    this.slots.push(item)
    if (!this.indexById.has(item.id)) {
      this.indexById.set(item.id, idx)
    } else {
      if (!this.duplicatesById) this.duplicatesById = new Map()
      let list = this.duplicatesById.get(item.id)
      if (!list) {
        list = []
        this.duplicatesById.set(item.id, list)
      }
      list.push(idx)
    }
    if (item.kind === 'tool' && !this.toolIndexById.has(item.id)) {
      this.toolIndexById.set(item.id, idx)
    }
    if (item.kind === 'text' && item.live) {
      this.liveTextSlots.add(idx)
    }
  }

  private replaceSlot(at: number, next: Item): void {
    const prev = this.slots[at]!
    this.slots[at] = next
    if (next.kind === 'text' && next.live) {
      this.liveTextSlots.add(at)
    } else if (prev.kind === 'text' && prev.live) {
      this.liveTextSlots.delete(at)
    }
    if (next.kind === 'tool') {
      const existing = this.toolIndexById.get(next.id)
      if (existing === undefined || at < existing) this.toolIndexById.set(next.id, at)
    } else if (prev.kind === 'tool' && this.toolIndexById.get(prev.id) === at) {
      const extras = this.duplicatesById?.get(prev.id)
      const fallback = extras?.find((idx) => this.slots[idx]?.kind === 'tool')
      if (fallback !== undefined) this.toolIndexById.set(prev.id, fallback)
      else this.toolIndexById.delete(prev.id)
    }
  }

  private findTextById(id: string): Extract<Item, { kind: 'text' }> | undefined {
    const first = this.indexById.get(id)
    if (first === undefined) return undefined
    const firstItem = this.slots[first]
    if (firstItem?.kind === 'text') return firstItem
    const extras = this.duplicatesById?.get(id)
    if (extras) {
      for (const idx of extras) {
        const item = this.slots[idx]
        if (item?.kind === 'text') return item
      }
    }
    return undefined
  }

  private tombstone(idx: number): void {
    if (this.slots[idx] !== null) {
      this.slots[idx] = null
      this.tombstones++
    }
    this.liveTextSlots.delete(idx)
  }

  private removeAllById(id: string): void {
    const first = this.indexById.get(id)
    if (first === undefined) return
    this.tombstone(first)
    this.indexById.delete(id)
    const extras = this.duplicatesById?.get(id)
    if (extras) {
      for (const idx of extras) this.tombstone(idx)
      this.duplicatesById!.delete(id)
    }
    this.toolIndexById.delete(id)
  }
}

/** Reconstructs a transcript from stored or replayed messages in O(N) time. */
export function buildTranscript(msgs: Iterable<AgentMsg>, initial?: readonly Item[]): Item[] {
  if (Array.isArray(msgs) && msgs.length === 0) return initial ? [...initial] : []
  return new TranscriptBuilder(initial).pushAll(msgs).toItems()
}

export function reduce(items: Item[], m: AgentMsg): Item[] {
  if (m.type === 'suggestion') return items
  if (m.type === 'tool-result') {
    const at = items.findIndex((x) => x.kind === 'tool' && x.id === m.id)
    if (at < 0) return items
    const t = items[at] as Extract<Item, { kind: 'tool' }>
    return items.with(at, applyToolResult(t, m))
  }
  if (m.type === 'text') {
    const liveItem = m.replaceLive
      ? (items.find((x) => x.kind === 'text' && x.id === `live:${m.parent ?? ''}`) as
          Extract<Item, { kind: 'text' }> | undefined)
      : undefined
    const kept = m.replaceLive ? items.filter((x) => x.id !== `live:${m.parent ?? ''}`) : items
    const at = kept.findIndex((x) => x.id === m.id)
    const item = makeTextItem(m, kept[at], liveItem)
    return at < 0 ? [...kept, item] : kept.with(at, item)
  }
  if (m.type === 'turn-end')
    return [
      ...items.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)),
      { kind: 'note', id: m.id, text: m.text, error: m.error }
    ]
  const at = items.findIndex((x) => x.id === m.id)
  const item = makeSimpleItem(m, items[at])
  return at < 0 ? [...items, item] : items.with(at, item)
}

/** Applies a live event, stamping `now` when the provider did not include a timestamp. */
export function reduceLive(items: Item[], m: AgentMsg, now = Date.now()): Item[] {
  if (m.type === 'user' && m.timestamp === undefined) {
    return reduce(items, { ...m, timestamp: now })
  }
  if (m.type === 'text' && m.timestamp === undefined) {
    const existing = m.replaceLive
      ? items.find((x) => x.kind === 'text' && x.id === `live:${m.parent ?? ''}`)
      : items.find((x) => x.kind === 'text' && x.id === m.id)
    const timestamp = existing?.kind === 'text' ? (existing.timestamp ?? now) : now
    return reduce(items, { ...m, timestamp })
  }
  return reduce(items, m)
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
export function activity(items: Item[], asks: number): string {
  if (asks) return 'Waiting for you'
  const tool = items.findLast((x) => x.kind === 'tool' && x.result === undefined)
  if (tool?.kind === 'tool') {
    if (tool.name === 'Bash') return isBuildRun(tool.input) ? 'Building' : 'Running'
    return VERBS.find(([re]) => re.test(tool.name))?.[1] ?? 'Working'
  }
  const last = items.at(-1)
  return last?.kind === 'text' && last.live ? 'Writing' : 'Thinking'
}
