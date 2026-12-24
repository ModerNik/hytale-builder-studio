import type { ReactElement } from 'react'
import { CircleCheck, KeyRound, Unplug } from 'lucide-react'
import { JOB_STATES, STATE } from '@/shared/ui/status/state'
import { StatusDot } from '@/shared/ui/status/StatusDot'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { Cell, Grid, Sub } from '../composites-demo'

export const meta = { group: 'Status', title: 'Status indicators' }

export default function StatusIndicators(): ReactElement {
  return (
    <div>
      <Sub
        title="StatusDot"
        note="Every job and agent state has its own shape and color, and its name for screen readers. Running spins unless motion is reduced."
      >
        <Cell label="All states">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {JOB_STATES.map((s) => (
              <li key={s} className="flex items-center gap-2">
                <StatusDot state={s} label="" />
                <span className="text-sm text-fg-secondary">{STATE[s].label}</span>
              </li>
            ))}
          </ul>
        </Cell>
      </Sub>
      <Sub
        title="StatusBadge"
        note="A job state as a chip, or a tone with its own words, like the provider cards in Settings."
      >
        <Grid min="20rem">
          <Cell label="Job states">
            <div className="flex flex-wrap gap-2">
              {JOB_STATES.map((s) => (
                <StatusBadge key={s} state={s} />
              ))}
            </div>
          </Cell>
          <Cell label="Provider status (tones)">
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone="success" icon={CircleCheck}>
                Ready
              </StatusBadge>
              <StatusBadge tone="warning" icon={KeyRound}>
                Sign-in needed
              </StatusBadge>
              <StatusBadge tone="neutral" icon={Unplug}>
                Not connected
              </StatusBadge>
              <StatusBadge tone="danger">lint 3 problems</StatusBadge>
              <StatusBadge tone="info">dry run</StatusBadge>
              <StatusBadge state="running">Checking…</StatusBadge>
            </div>
          </Cell>
          <Cell label="Long text in a narrow cell" className="w-48">
            <StatusBadge state="awaiting-approval">
              Awaiting approval from the builder for Bash
            </StatusBadge>
          </Cell>
        </Grid>
      </Sub>
    </div>
  )
}
