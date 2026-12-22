// The Variants screen's store: one transcript, ask list and state per lane, fed by main's variant:* events.
import { create } from 'zustand'
import type { AgentState, PermissionAsk } from '@shared/api'
import { studio } from '@/shared/api/studio'
import {
  appendTranscriptItem,
  findToolById,
  isBuildRun,
  jobSummary,
  reduce,
  type Item
} from './transcript'
import {
  beginTurnArtifacts,
  beginVariantRoundArtifacts,
  recordBuildToolResult,
  variantArtifactScope
} from './turn-artifacts'

export interface Lane {
  items: Item[]
  asks: PermissionAsk[]
  state: AgentState | null
  startedAt?: number
  endedAt?: number
  lastOutcome?: 'done' | 'failed' | 'canceled'
}
const empty = (): Lane => ({ items: [], asks: [], state: null })
const laneBusy = (s: AgentState | null): boolean =>
  !!s && (s.status === 'running' || s.status === 'starting')

/** What the round was started with, for its header and each lane's "Tries:" line (this window only). */
export interface Round {
  part: string
  brief: string
  forked: boolean
  tries: Record<string, string>
}

export const useVariants = create<{
  build: string | null
  lanes: Record<string, Lane>
  round?: Round
}>(() => ({
  build: null,
  lanes: {}
}))

const interruptedLanes = new Set<string>()

const patch = (lane: string, f: (l: Lane) => Partial<Lane>): void =>
  useVariants.setState((s) => {
    const l = s.lanes[lane] ?? empty()
    return { lanes: { ...s.lanes, [lane]: { ...l, ...f(l) } } }
  })

function applyLaneState(lane: string, data: AgentState): void {
  patch(lane, (cur) => {
    const wasBusy = laneBusy(cur.state)
    const isBusy = laneBusy(data)
    const now = Date.now()
    let lifecycle: Pick<Lane, 'startedAt' | 'endedAt' | 'lastOutcome'> = {}
    if (isBusy && !wasBusy) {
      interruptedLanes.delete(lane)
      lifecycle = { startedAt: cur.startedAt ?? now, endedAt: undefined, lastOutcome: undefined }
    } else if (!isBusy && wasBusy) {
      const wasInterrupted = interruptedLanes.delete(lane)
      lifecycle = {
        startedAt: cur.startedAt ?? now,
        endedAt: now,
        lastOutcome: data.error ? 'failed' : wasInterrupted ? 'canceled' : 'done'
      }
    } else if (!isBusy && data.error && data.error !== cur.state?.error) {
      interruptedLanes.delete(lane)
      lifecycle = { startedAt: cur.startedAt ?? now, endedAt: now, lastOutcome: 'failed' }
    }
    return { state: data, ...lifecycle }
  })
}

studio.variants.onMsg(({ lane, data }) => {
  let wroteCapture: {
    build: string
    toolId: string
    path: string
    otherLanes: string[]
  } | null = null
  useVariants.setState((s) => {
    const l = s.lanes[lane] ?? empty()
    const items = reduce(l.items, data)
    if (data.type === 'tool-result' && s.build) {
      const tool = findToolById(items, data.id)
      if (tool && (isBuildRun(tool.input) || tool.events?.length)) {
        const wrote = jobSummary(tool.events ?? []).wrote
        if (wrote) {
          wroteCapture = {
            build: s.build,
            toolId: tool.id,
            path: wrote.path,
            otherLanes: Object.keys(s.lanes).filter((x) => x !== lane)
          }
        }
      }
    }
    return { lanes: { ...s.lanes, [lane]: { ...l, items } } }
  })
  if (wroteCapture) {
    const cap = wroteCapture as {
      build: string
      toolId: string
      path: string
      otherLanes: string[]
    }
    recordBuildToolResult(variantArtifactScope(cap.build, lane), cap.build, cap.toolId, cap.path, {
      lane,
      otherLanes: cap.otherLanes
    })
  }
})
studio.variants.onState(({ lane, data }) => applyLaneState(lane, data))
studio.variants.onAsk(({ lane, data: a }) =>
  patch(lane, (l) => ({
    asks:
      'done' in a
        ? l.asks.filter((x) => x.id !== a.done)
        : [...l.asks.filter((x) => x.id !== a.id), a]
  }))
)
void studio.variants.state().then(async (st) => {
  const build = Object.values(st).find((s) => s.build)?.build ?? null
  for (const [lane, state] of Object.entries(st)) applyLaneState(lane, state)
  if (build) useVariants.setState((s) => (s.build ? s : { build }))
  const pending = await studio.variants.pending()
  for (const { lane, ask } of pending) {
    patch(lane, (l) => ({
      asks: [...l.asks.filter((x) => x.id !== ask.id), ask]
    }))
  }
})

/** Starts fresh transcripts for these lanes; main forks or starts their sessions. */
export function begin(build: string, prompts: Record<string, string>, round?: Round): void {
  interruptedLanes.clear()
  const now = Date.now()
  beginVariantRoundArtifacts(build, Object.keys(prompts))
  useVariants.setState({
    build,
    round,
    lanes: Object.fromEntries(
      Object.entries(prompts).map(([l, text]) => [
        l,
        { ...empty(), startedAt: now, items: [{ kind: 'user', id: `me:${l}`, text }] }
      ])
    )
  })
}

export function addUser(lane: string, text: string): void {
  const { build, lanes } = useVariants.getState()
  if (build) {
    beginTurnArtifacts(variantArtifactScope(build, lane), build, {
      lane,
      otherLanes: Object.keys(lanes).filter((x) => x !== lane)
    })
  }
  patch(lane, (l) => ({
    startedAt: Date.now(),
    endedAt: undefined,
    lastOutcome: undefined,
    items: appendTranscriptItem(l.items, { kind: 'user', id: `me:${Date.now()}`, text })
  }))
}

export function addError(lane: string, e: unknown): void {
  const text = String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')
  patch(lane, (l) => ({
    endedAt: Date.now(),
    lastOutcome: 'failed',
    items: appendTranscriptItem(l.items, {
      kind: 'note',
      id: `err:${Date.now()}`,
      text,
      error: true
    })
  }))
}

export function stopVariantLane(lane: string): Promise<void> {
  interruptedLanes.add(lane)
  return studio.variants.interrupt(lane)
}
