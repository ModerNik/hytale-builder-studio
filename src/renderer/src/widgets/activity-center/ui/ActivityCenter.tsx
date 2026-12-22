import { useState, type ReactElement } from 'react'
import {
  Activity,
  ArrowUpRight,
  Bell,
  Camera,
  GitBranch,
  Hammer,
  MessageCircle,
  RotateCcw,
  ScanEye,
  Square,
  Wrench,
  X,
  type LucideIcon
} from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Progress } from '@/shared/ui/primitives/progress'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { StatusDot } from '@/shared/ui/status/StatusDot'
import { Tip } from '@/shared/ui/common/Tip'
import { formatElapsed, formatFullDateTime, formatRelativeTime } from '@/shared/ui/common/time'
import {
  filterActivities,
  isActiveStatus,
  type ActivityFilter,
  type ActivityItem,
  type ActivityKind,
  type ActivitySummary
} from '../model/activity'

const KIND_ICON: Record<ActivityKind, LucideIcon> = {
  approval: Bell,
  job: Hammer,
  agent: MessageCircle,
  variant: GitBranch,
  render: Camera,
  review: ScanEye,
  runtime: Wrench
}

const KIND_LABEL: Record<ActivityKind, string> = {
  approval: 'Approval',
  job: 'Build job',
  agent: 'Agent',
  variant: 'Variant',
  render: 'Render export',
  review: 'Review',
  runtime: 'Setup'
}

export interface ActivityCenterContentProps {
  summary: ActivitySummary
  now: number
  onNavigate?: (item: ActivityItem) => void
  onCancel?: (item: ActivityItem) => void
  onRetry?: (item: ActivityItem) => void
  onDismiss?: (item: ActivityItem) => void
  onClearFinished?: (items: readonly ActivityItem[]) => void
  className?: string
}

function TimingLabel({ item, now }: { item: ActivityItem; now: number }): ReactElement | null {
  const live = item.status === 'running' || item.status === 'queued'
  if (live && item.startedAt !== undefined) {
    const seconds = Math.max(0, Math.floor((now - item.startedAt) / 1000))
    return (
      <span className="shrink-0 font-mono text-2xs text-fg-muted tabular-nums">
        {formatElapsed(seconds)}
      </span>
    )
  }
  if (item.endedAt !== undefined) {
    const duration =
      item.startedAt !== undefined
        ? formatElapsed(Math.max(0, Math.round((item.endedAt - item.startedAt) / 1000)))
        : null
    const rel = formatRelativeTime(item.endedAt, now)
    return (
      <Tip label={formatFullDateTime(item.endedAt)}>
        <span className="shrink-0 font-mono text-2xs text-fg-muted tabular-nums">
          {duration ? `${duration} · ${rel}` : rel}
        </span>
      </Tip>
    )
  }
  if (item.startedAt !== undefined) {
    const rel = formatRelativeTime(item.startedAt, now)
    return (
      <Tip label={formatFullDateTime(item.startedAt)}>
        <span className="shrink-0 font-mono text-2xs text-fg-muted tabular-nums">{rel}</span>
      </Tip>
    )
  }
  return null
}

function ActivityRow({
  item,
  now,
  onNavigate,
  onCancel,
  onRetry,
  onDismiss
}: {
  item: ActivityItem
  now: number
  onNavigate?: (item: ActivityItem) => void
  onCancel?: (item: ActivityItem) => void
  onRetry?: (item: ActivityItem) => void
  onDismiss?: (item: ActivityItem) => void
}): ReactElement {
  const KindIcon = KIND_ICON[item.kind]
  const live = item.status === 'running' || item.status === 'queued'
  const waiting = item.status === 'awaiting-approval'
  const failed = item.status === 'failed'

  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border px-3 py-2.5 transition-colors duration-fast ease-standard',
        waiting
          ? 'border-warning-subtle-border bg-warning-subtle/40'
          : failed
            ? 'border-danger-subtle-border bg-danger-subtle/30'
            : 'border-border-subtle bg-surface-raised/70'
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
          {live ? (
            <span aria-hidden="true" className="working-dot" />
          ) : (
            <StatusDot state={item.status} label="" className="[&_svg]:size-3.5" />
          )}
          <KindIcon
            aria-hidden="true"
            className={cn(
              'size-3.5',
              waiting
                ? 'text-warning-text'
                : failed
                  ? 'text-danger-text'
                  : live
                    ? 'text-primary-text'
                    : 'text-fg-muted'
            )}
          />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium text-fg">{item.title}</span>
            <TimingLabel item={item} now={now} />
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-secondary">
            <span className="text-fg-muted">{KIND_LABEL[item.kind]}</span>
            {item.buildLabel && (
              <>
                <span aria-hidden="true" className="text-fg-muted">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate?.(item)}
                  className="focus-ring inline-flex max-w-44 cursor-pointer items-center gap-0.5 truncate rounded-xs font-medium text-fg-secondary transition-colors duration-fast can-hover:text-fg"
                >
                  <span className="truncate">{item.buildLabel}</span>
                  <ArrowUpRight aria-hidden="true" className="size-3 shrink-0 text-fg-muted" />
                </button>
              </>
            )}
            {item.approvalCount !== undefined && item.approvalCount > 1 && (
              <span className="rounded-full bg-warning-solid px-1.5 text-2xs font-semibold text-warning-on-solid tabular-nums">
                {item.approvalCount}
              </span>
            )}
          </div>

          {item.subtitle && !item.progress && !failed && (
            <p className="mt-1 line-clamp-2 text-xs text-fg-secondary">{item.subtitle}</p>
          )}
        </div>

        {item.dismissible && onDismiss && (
          <IconButton
            size="icon-xs"
            label={`Dismiss ${item.title}`}
            onClick={() => onDismiss(item)}
            className="-me-1 -mt-0.5 shrink-0 text-fg-muted"
          >
            <X aria-hidden="true" className="size-3.5" />
          </IconButton>
        )}
      </div>

      {item.progress && live && (
        <Progress
          value={
            item.progress.fraction !== undefined ? Math.round(item.progress.fraction * 100) : null
          }
          label={item.progress.label}
          showValue={item.progress.fraction !== undefined}
          className="[&_[data-slot=progress]]:h-1 [&_span]:text-xs"
        />
      )}

      {failed && item.error && (
        <p className="rounded-md bg-danger-subtle px-2 py-1.5 text-xs text-danger-text">
          {item.error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {item.canRetry && onRetry && (
          <Button size="xs" variant="outline" onClick={() => onRetry(item)} className="gap-1">
            <RotateCcw aria-hidden="true" className="size-3" />
            Retry
          </Button>
        )}
        {item.canCancel && onCancel && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onCancel(item)}
            className="gap-1 text-danger-text can-hover:bg-danger-subtle can-hover:text-danger-text"
          >
            <Square aria-hidden="true" className="size-3" />
            {item.cancelLabel ?? 'Stop'}
          </Button>
        )}
        {onNavigate && (
          <Button
            size="xs"
            variant={waiting ? 'primary' : 'outline'}
            onClick={() => onNavigate(item)}
            className="gap-1"
          >
            {item.actionLabel ?? 'Open'}
          </Button>
        )}
      </div>
    </li>
  )
}

export function ActivityCenterContent({
  summary,
  now,
  onNavigate,
  onCancel,
  onRetry,
  onDismiss,
  onClearFinished,
  className
}: ActivityCenterContentProps): ReactElement {
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const visible = filterActivities(summary.items, filter)
  const activeCount = summary.runningCount + summary.approvalCount
  const issueCount = summary.approvalCount + summary.failedCount

  const needsYou = visible.filter((i) => i.status === 'awaiting-approval')
  const running = visible.filter((i) => i.status === 'running' || i.status === 'queued')
  const rest = visible.filter((i) => !isActiveStatus(i.status))

  const groups: { id: string; label: string; items: ActivityItem[] }[] = [
    ...(needsYou.length ? [{ id: 'needs', label: 'Needs you', items: needsYou }] : []),
    ...(running.length ? [{ id: 'running', label: 'Running', items: running }] : []),
    ...(rest.length
      ? [
          {
            id: 'recent',
            label: rest.some((i) => i.status === 'failed') ? 'Issues & recent' : 'Recent',
            items: rest
          }
        ]
      : [])
  ]

  return (
    <div className={cn('flex flex-col', className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg">Background activity</h2>
          <p className="text-xs text-fg-muted">
            {summary.runningCount > 0 || summary.approvalCount > 0 || summary.failedCount > 0
              ? [
                  summary.approvalCount > 0 && `${summary.approvalCount} waiting`,
                  summary.runningCount > 0 && `${summary.runningCount} running`,
                  summary.failedCount > 0 && `${summary.failedCount} failed`
                ]
                  .filter(Boolean)
                  .join(' · ')
              : 'All tasks idle'}
          </p>
        </div>
        {summary.hasDismissible && onClearFinished && (
          <Button size="xs" variant="ghost" onClick={() => onClearFinished(summary.items)}>
            Clear finished
          </Button>
        )}
      </div>

      {summary.items.length > 0 && (
        <div className="border-b border-border-subtle px-3 py-2">
          <SegmentedControl
            size="sm"
            aria-label="Filter background activity"
            value={filter}
            onValueChange={(v) => v && setFilter(v as ActivityFilter)}
            className="w-full"
          >
            <SegmentedControlItem value="all" className="flex-1 text-xs">
              All ({summary.items.length})
            </SegmentedControlItem>
            <SegmentedControlItem value="active" className="flex-1 text-xs">
              Active ({activeCount})
            </SegmentedControlItem>
            <SegmentedControlItem value="issues" className="flex-1 text-xs">
              Issues ({issueCount})
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      )}

      <div className="max-h-[min(30rem,68dvh)] overflow-y-auto px-3 py-3">
        {visible.length === 0 ? (
          <EmptyState
            icon={Activity}
            size="panel"
            title={filter === 'all' ? 'All quiet' : `No ${filter} activity`}
          >
            {filter === 'all'
              ? 'Build jobs, agent sessions, variant lanes, render exports, approvals, reviews, and setup tasks appear here.'
              : 'Switch back to All to inspect recent completed tasks.'}
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <section key={group.id} aria-label={group.label} className="flex flex-col gap-1.5">
                <h3 className="px-0.5 text-2xs font-medium tracking-wide text-fg-muted uppercase">
                  {group.label}
                </h3>
                <ul className="flex flex-col gap-2">
                  {group.items.map((item) => (
                    <ActivityRow
                      key={item.id}
                      item={item}
                      now={now}
                      onNavigate={onNavigate}
                      onCancel={onCancel}
                      onRetry={onRetry}
                      onDismiss={onDismiss}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
