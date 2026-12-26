// How a lane stands, for its badge and the switcher.
type LaneLike = {
  asks: unknown[]
  state: { status: string; error?: string | null } | null
  lastOutcome?: string
}
type LaneState = 'queued' | 'running' | 'awaiting-approval' | 'done' | 'failed' | 'idle'

/** A lane's status for its badge and the switcher: Starting, Needs you, Running, Failed or Done. */
export function laneState(l: LaneLike | undefined): LaneState {
  if (!l?.state) return l?.lastOutcome === 'failed' ? 'failed' : 'queued'
  if (l.state.status === 'starting') return 'queued'
  if (l.asks.length) return 'awaiting-approval'
  if (l.state.status === 'running') return 'running'
  if (l.state.error || l.lastOutcome === 'failed') return 'failed'
  return l.state.status === 'idle' ? 'done' : 'idle'
}

/** "1 needs you · 1 failed · 1 done", leaving out the running and starting lanes. */
export function laneSummary(states: LaneState[]): string {
  const n = (s: LaneState): number => states.filter((x) => x === s).length
  return [
    n('awaiting-approval') && `${n('awaiting-approval')} needs you`,
    n('failed') && `${n('failed')} failed`,
    n('done') && `${n('done')} done`
  ]
    .filter(Boolean)
    .join(' · ')
}
