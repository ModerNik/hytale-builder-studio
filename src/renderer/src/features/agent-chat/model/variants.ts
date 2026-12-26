// The Variants screen's store: one transcript, ask list and state per lane, fed by main's variant:* events.
import { create } from 'zustand'
import type { AgentState, PermissionAsk, VariantRound } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import {
  appendTranscriptItem,
  findToolById,
  isBuildRun,
  jobSummary,
  reduceLive,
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

export interface BuildVariants {
  lanes: Record<string, Lane>
  round?: VariantRound // this window only
}

/** Each build's own variants: several builds can draft theirs at the same time. */
export const useVariants = create<{ builds: Record<string, BuildVariants> }>(() => ({
  builds: {}
}))

const interruptedLanes = new Set<string>()
const laneKey = (build: string, lane: string): string => `${build}#${lane}`

const patch = (build: string, lane: string, f: (l: Lane) => Partial<Lane>): void =>
  useVariants.setState((s) => {
    const b = s.builds[build] ?? { lanes: {} }
    const l = b.lanes[lane] ?? empty()
    return {
      builds: { ...s.builds, [build]: { ...b, lanes: { ...b.lanes, [lane]: { ...l, ...f(l) } } } }
    }
  })

function applyLaneState(build: string, lane: string, data: AgentState): void {
  const key = laneKey(build, lane)
  patch(build, lane, (cur) => {
    const wasBusy = laneBusy(cur.state)
    const isBusy = laneBusy(data)
    const now = Date.now()
    let lifecycle: Pick<Lane, 'startedAt' | 'endedAt' | 'lastOutcome'> = {}
    if (isBusy && !wasBusy) {
      interruptedLanes.delete(key)
      lifecycle = { startedAt: cur.startedAt ?? now, endedAt: undefined, lastOutcome: undefined }
    } else if (!isBusy && wasBusy) {
      const wasInterrupted = interruptedLanes.delete(key)
      lifecycle = {
        startedAt: cur.startedAt ?? now,
        endedAt: now,
        // a failed start can be reported before the session that it closed
        lastOutcome:
          data.error || (data.status === 'off' && cur.lastOutcome === 'failed')
            ? 'failed'
            : wasInterrupted
              ? 'canceled'
              : 'done'
      }
    } else if (!isBusy && data.error && data.error !== cur.state?.error) {
      interruptedLanes.delete(key)
      lifecycle = { startedAt: cur.startedAt ?? now, endedAt: now, lastOutcome: 'failed' }
    }
    return { state: data, ...lifecycle }
  })
}

const otherLanes = (build: string, lane: string): string[] =>
  Object.keys(useVariants.getState().builds[build]?.lanes ?? {}).filter((x) => x !== lane)

studio.variants.onMsg(({ build, lane, data }) => {
  let wroteCapture: { toolId: string; path: string } | null = null
  patch(build, lane, (l) => {
    const items = reduceLive(l.items, data)
    if (data.type === 'tool-result') {
      const tool = findToolById(items, data.id)
      if (tool && (isBuildRun(tool.input) || tool.events?.length)) {
        const wrote = jobSummary(tool.events ?? []).wrote
        if (wrote) wroteCapture = { toolId: tool.id, path: wrote.path }
      }
    }
    return { items }
  })
  if (wroteCapture) {
    const cap = wroteCapture as { toolId: string; path: string }
    recordBuildToolResult(variantArtifactScope(build, lane), build, cap.toolId, cap.path, {
      lane,
      otherLanes: otherLanes(build, lane)
    })
  }
})
studio.variants.onState(({ build, lane, data }) => {
  const before = useVariants.getState().builds[build]?.lanes[lane]
  applyLaneState(build, lane, data)
  // a finished turn used some of the plan
  if (before && laneBusy(before.state) && !laneBusy(data))
    void queryClient.invalidateQueries({ queryKey: ['agent-limits', data.provider] })
})
studio.variants.onAsk(({ build, lane, data: a }) =>
  patch(build, lane, (l) => ({
    asks:
      'done' in a
        ? l.asks.filter((x) => x.id !== a.done)
        : [...l.asks.filter((x) => x.id !== a.id), a]
  }))
)
// an agent did what the user can do on the Variants screen; main has done or is doing the work itself
studio.variants.onAct((a) => {
  if (a.act === 'start') begin(a.build, a.prompts, a.round)
  else if (a.act === 'send') addUser(a.build, a.lane, a.text)
  else if (a.act === 'stop') interruptedLanes.add(laneKey(a.build, a.lane))
  else addError(a.build, a.lane, a.error)
})
void studio.variants.state().then(async (st) => {
  for (const { build, lane, data } of st) applyLaneState(build, lane, data)
  const pending = await studio.variants.pending()
  for (const { build, lane, data: ask } of pending) {
    patch(build, lane, (l) => ({
      asks: [...l.asks.filter((x) => x.id !== ask.id), ask]
    }))
  }
})

/** Starts fresh transcripts for these lanes; main forks or starts their sessions. */
export function begin(build: string, prompts: Record<string, string>, round?: VariantRound): void {
  for (const lane of Object.keys(prompts)) interruptedLanes.delete(laneKey(build, lane))
  const now = Date.now()
  beginVariantRoundArtifacts(build, Object.keys(prompts))
  const lanes = Object.fromEntries(
    Object.entries(prompts).map(([l, text]): [string, Lane] => [
      l,
      { ...empty(), startedAt: now, items: [{ kind: 'user', id: `me:${l}`, text, timestamp: now }] }
    ])
  )
  useVariants.setState((s) => ({ builds: { ...s.builds, [build]: { round, lanes } } }))
}

export function addUser(build: string, lane: string, text: string): void {
  beginTurnArtifacts(variantArtifactScope(build, lane), build, {
    lane,
    otherLanes: otherLanes(build, lane)
  })
  patch(build, lane, (l) => ({
    startedAt: Date.now(),
    endedAt: undefined,
    lastOutcome: undefined,
    items: appendTranscriptItem(l.items, {
      kind: 'user',
      id: `me:${Date.now()}`,
      text,
      timestamp: Date.now()
    })
  }))
}

export function addError(build: string, lane: string, e: unknown): void {
  const text = String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/, '')
  patch(build, lane, (l) => ({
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

export function stopVariantLane(build: string, lane: string): Promise<void> {
  interruptedLanes.add(laneKey(build, lane))
  return studio.variants.interrupt(build, lane)
}
