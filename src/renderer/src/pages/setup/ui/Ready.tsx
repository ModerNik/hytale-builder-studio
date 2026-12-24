import type { ReactElement } from 'react'
import { Check, CircleCheck, CircleDashed, TriangleAlert } from 'lucide-react'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { Spinner } from '@/shared/ui/primitives/spinner'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import type { Settings } from '@shared/api'
import { SETUP_REQUIREMENTS } from '@shared/availability'
import { StepHeader } from './parts'
import { STEPS } from '../model/steps'
import { useFreshAvailability } from '../model/setup'

const SUMMARY = ['workspace', 'runtime', 'hytale', 'ai'] as const

export function Ready({
  skipped
}: {
  skipped: ReadonlySet<Settings['setup']['step']>
}): ReactElement {
  const availability = useFreshAvailability()
  const data = availability.data
  const checking = !data && availability.isFetching
  const ready = data && SETUP_REQUIREMENTS.every((r) => data.requirements[r].ok)
  const hytaleReady = !!data?.requirements.pack.ok
  const aiReady = !!data?.requirements.ai.ok
  return (
    <div className="flex flex-col gap-6">
      <span className="grid size-12 place-items-center rounded-full bg-primary-subtle">
        {checking ? (
          <Spinner label="" className="size-6 text-primary-text" />
        ) : ready ? (
          <Check className="size-6 text-primary-text" aria-hidden />
        ) : (
          <TriangleAlert className="size-6 text-warning-text" aria-hidden />
        )}
      </span>
      <StepHeader
        title={
          checking
            ? 'Checking your setup'
            : ready
              ? 'You’re ready to build'
              : 'Let’s finish getting ready'
        }
      >
        {checking
          ? 'We check everything required before opening Hytale Builder Studio.'
          : ready
            ? hytaleReady
              ? aiReady
                ? 'Your workspace, build tools, Hytale assets, and AI provider are ready.'
                : 'Your workspace, build tools, and Hytale assets are ready. AI can be connected later in Settings.'
              : 'Your folders and tools are ready. You can create and export prefabs; connect Hytale Assets.zip whenever you want the 3D view. AI can be connected later in Settings.'
            : 'Return to any step that needs attention. We check everything required before opening Hytale Builder Studio.'}
      </StepHeader>
      <SettingsPanel>
        {SUMMARY.map((step) => {
          const ok = data && STEPS[step].needs.every((r) => data.requirements[r].ok)
          return (
            <SettingsRow key={step} title={STEPS[step].label}>
              {!data ? (
                checking ? (
                  <StatusBadge state="running">Checking…</StatusBadge>
                ) : (
                  <StatusBadge tone="neutral" icon={CircleDashed}>
                    Unknown
                  </StatusBadge>
                )
              ) : ok ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  Ready
                </StatusBadge>
              ) : skipped.has(step) ? (
                <StatusBadge tone="warning" icon={TriangleAlert}>
                  Skipped · in Settings
                </StatusBadge>
              ) : (
                <StatusBadge tone="neutral" icon={CircleDashed}>
                  Not set up
                </StatusBadge>
              )}
            </SettingsRow>
          )
        })}
      </SettingsPanel>
      {availability.error && (
        <InlineNotice tone="danger">{String(availability.error)}</InlineNotice>
      )}
    </div>
  )
}
