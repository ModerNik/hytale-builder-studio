import { useState, type ReactElement } from 'react'
import { ActivityTriggerButton } from '@/widgets/activity-center/ui/ActivityTrigger'
import { ActivityCenterContent } from '@/widgets/activity-center/ui/ActivityCenter'
import type { ActivityItem, ActivitySummary } from '@/widgets/activity-center/model/activity'
import { Specimen, Specimens, Guidance } from '../specimen'

export const meta = { group: 'Shell', title: 'Background activity center' }

const NOW = Date.UTC(2026, 11, 21, 18, 0, 0)

const DEMO_ITEMS: ActivityItem[] = [
  {
    id: 'review:harbor:req-1',
    kind: 'review',
    status: 'awaiting-approval',
    title: 'Review requested',
    subtitle: 'Compare the lantern arch proportions before finalizing',
    build: 'harbor',
    buildLabel: 'Harbor Lighthouse',
    startedAt: NOW - 45_000,
    approvalCount: 1,
    canCancel: true,
    cancelLabel: 'Decline',
    actionLabel: 'Open review',
    target: { kind: 'review', build: 'harbor' },
    dismissible: false
  },
  {
    id: 'job:12',
    kind: 'job',
    status: 'running',
    title: 'Draft generation',
    subtitle: 'Checking blocks · 2/5',
    build: 'harbor',
    buildLabel: 'Harbor Lighthouse',
    startedAt: NOW - 14_000,
    progress: { fraction: 0.3, label: 'Checking blocks · 2/5' },
    canCancel: true,
    cancelLabel: 'Stop',
    actionLabel: 'View log',
    target: { kind: 'workspace', build: 'harbor', openActivity: true },
    dismissible: false
  },
  {
    id: 'render:batch-1',
    kind: 'render',
    status: 'running',
    title: 'Batch export (5 images)',
    subtitle: 'Encoding 3/5 (iso_nw)…',
    build: 'citadel',
    buildLabel: 'Frost Citadel',
    startedAt: NOW - 8_000,
    progress: { fraction: 0.6, label: 'Encoding 3/5 (iso_nw)…' },
    canCancel: true,
    cancelLabel: 'Cancel',
    actionLabel: 'Render Studio',
    target: { kind: 'render', build: 'citadel' },
    dismissible: false
  },
  {
    id: 'runtime:2',
    kind: 'runtime',
    status: 'failed',
    title: 'Install preview browser',
    build: null,
    startedAt: NOW - 120_000,
    endedAt: NOW - 95_000,
    error: 'Network timeout while downloading Chromium archive.',
    canCancel: false,
    canRetry: true,
    actionLabel: 'Tool settings',
    target: { kind: 'settings', section: 'tools' },
    dismissible: true
  },
  {
    id: 'variant:harbor:B:done',
    kind: 'variant',
    status: 'done',
    title: 'Variant B · roof',
    subtitle: 'Stepped copper lantern crown',
    build: 'harbor',
    buildLabel: 'Harbor Lighthouse',
    startedAt: NOW - 300_000,
    endedAt: NOW - 210_000,
    canCancel: false,
    actionLabel: 'Open variants',
    target: { kind: 'variants', build: 'harbor', lane: 'B' },
    dismissible: true
  }
]

function summarize(items: ActivityItem[]): ActivitySummary {
  return {
    items,
    runningCount: items.filter((i) => i.status === 'running' || i.status === 'queued').length,
    approvalCount: items.reduce((n, i) => n + (i.approvalCount ?? 0), 0),
    failedCount: items.filter((i) => i.status === 'failed').length,
    recentCount: items.filter((i) => i.status === 'done' || i.status === 'canceled').length,
    hasDismissible: items.some((i) => i.dismissible)
  }
}

export default function ActivityCenterDemo(): ReactElement {
  const [items, setItems] = useState<ActivityItem[]>(DEMO_ITEMS)

  return (
    <div className="flex flex-col gap-6">
      <Specimens title="TitleBar trigger states">
        <Specimen label="idle">
          <ActivityTriggerButton runningCount={0} failedCount={0} keys="Ctrl+Shift+B" />
        </Specimen>
        <Specimen label="running (2 active)">
          <ActivityTriggerButton
            runningCount={2}
            approvalCount={1}
            failedCount={0}
            keys="Ctrl+Shift+B"
          />
        </Specimen>
        <Specimen label="idle with failure">
          <ActivityTriggerButton runningCount={0} failedCount={1} keys="Ctrl+Shift+B" />
        </Specimen>
      </Specimens>

      <Specimens title="Popover / Sheet body">
        <Specimen label="concurrent work, approval, failure, and completed">
          <div className="w-104 max-w-full overflow-hidden rounded-xl border border-border-default bg-surface-overlay shadow-lg">
            <ActivityCenterContent
              summary={summarize(items)}
              now={NOW}
              onNavigate={() => {}}
              onCancel={(target) =>
                setItems((prev) =>
                  prev.map((item) =>
                    item.id === target.id
                      ? {
                          ...item,
                          status: 'canceled',
                          subtitle: 'Stopped',
                          progress: undefined,
                          canCancel: false,
                          endedAt: NOW,
                          dismissible: true
                        }
                      : item
                  )
                )
              }
              onRetry={(target) =>
                setItems((prev) =>
                  prev.map((item) =>
                    item.id === target.id
                      ? {
                          ...item,
                          status: 'running',
                          error: undefined,
                          progress: { fraction: 0.25, label: 'Downloading · 21.0 MB / 84.0 MB' },
                          canCancel: true,
                          canRetry: false,
                          endedAt: undefined,
                          dismissible: false
                        }
                      : item
                  )
                )
              }
              onDismiss={(target) =>
                setItems((prev) => prev.filter((item) => item.id !== target.id))
              }
              onClearFinished={(all) =>
                setItems((prev) =>
                  prev.filter((item) => !all.find((a) => a.id === item.id && a.dismissible))
                )
              }
            />
          </div>
        </Specimen>
        <Specimen label="empty">
          <div className="w-96 max-w-full overflow-hidden rounded-xl border border-border-default bg-surface-overlay shadow-lg">
            <ActivityCenterContent summary={summarize([])} now={NOW} />
          </div>
        </Specimen>
      </Specimens>

      <Guidance>
        Sits beside the preserved pending-approvals badge in the TitleBar and opens on Ctrl+Shift+B.
        Aggregates jobs, agent sessions, variant lanes, render exports, approvals, reviews, and
        runtime setup directly from their owning stores.
      </Guidance>
    </div>
  )
}
