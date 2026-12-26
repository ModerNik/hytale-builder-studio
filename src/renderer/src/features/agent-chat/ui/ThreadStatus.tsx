import type { ReactElement } from 'react'
import { CircleDotDashed, CircleQuestionMark, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { STATE } from '@/shared/ui/status/state'
import type { ThreadStatus } from '../model/thread-list'

const STATUS: Record<ThreadStatus, { label: string; icon: LucideIcon; fg: string }> = {
  approval: { ...STATE['awaiting-approval'], label: 'Approval' },
  input: { label: 'Input', icon: CircleQuestionMark, fg: 'text-info-text' },
  working: { ...STATE.running, label: 'Working' },
  waiting: { label: 'Waiting', icon: CircleDotDashed, fg: 'text-fg-secondary' },
  failed: STATE.failed,
  done: STATE.done
}

export function ThreadStatusIcon({
  status,
  hidden = false,
  className
}: {
  status: ThreadStatus
  /** Set when visible text beside it already says the status. */
  hidden?: boolean
  className?: string
}): ReactElement {
  const { icon: Icon, fg, label } = STATUS[status]
  return (
    <span className={cn('inline-flex shrink-0', fg, className)} data-status={status}>
      <Icon
        aria-hidden
        className={cn('size-3.5', status === 'working' && 'motion-safe:animate-spin')}
        strokeWidth={2.25}
      />
      {!hidden && <span className="sr-only">{label}</span>}
    </span>
  )
}

export function ThreadStatusLabel({ status }: { status: ThreadStatus }): ReactElement {
  const { fg, label } = STATUS[status]
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', fg)}>
      <ThreadStatusIcon status={status} hidden />
      {label}
    </span>
  )
}

/** How many threads wait for an approval or an answer. */
export function NeedsYouBadge({ count }: { count: number }): ReactElement | null {
  if (!count) return null
  return (
    <span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-state-awaiting-approval-bg px-1.5 text-2xs text-state-awaiting-approval tabular-nums">
      {count}
      <span className="sr-only"> waiting for you</span>
    </span>
  )
}
