import { forwardRef, type ComponentProps, type ReactElement } from 'react'
import { DropdownMenu } from 'radix-ui'
import { Activity } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Tip } from '@/shared/ui/common/Tip'
import { TabBadge } from '@/shared/ui/common/parts'
import { chromeButton, menuItem } from '@/shared/ui/common/styles'
import { ariaKeyShortcuts, formatKeys, formatKeysText } from '@/shared/lib/shortcuts'

export interface ActivityTriggerProps extends Omit<ComponentProps<'button'>, 'children'> {
  runningCount: number
  approvalCount?: number
  failedCount: number
  keys?: string
  open?: boolean
}

function activityTriggerLabel(
  runningCount: number,
  approvalCount: number,
  failedCount: number
): string {
  const parts: string[] = []
  if (runningCount > 0) parts.push(`${runningCount} running`)
  if (approvalCount > 0) parts.push(`${approvalCount} awaiting approval`)
  if (failedCount > 0) parts.push(`${failedCount} failed`)
  return parts.length > 0 ? `Background activity (${parts.join(', ')})` : 'Background activity'
}

export const ActivityTriggerButton = forwardRef<HTMLButtonElement, ActivityTriggerProps>(
  function ActivityTriggerButton(
    { runningCount, approvalCount = 0, failedCount, keys, open, className, ...rest },
    ref
  ): ReactElement {
    const label = activityTriggerLabel(runningCount, approvalCount, failedCount)
    const tip = keys ? `${label} (${formatKeys(keys).join(' ')})` : label
    const running = runningCount > 0
    const failed = !running && failedCount > 0

    return (
      <Tip label={tip}>
        <button
          ref={ref}
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-keyshortcuts={ariaKeyShortcuts(keys)}
          className={cn(
            chromeButton,
            'relative h-[max(2rem,var(--density-control-sm))] shrink-0',
            running
              ? 'gap-1.5 rounded-full border border-primary-subtle-border bg-primary-subtle px-2.5 text-xs font-medium text-primary-text can-hover:bg-primary-subtle can-hover:text-primary-text'
              : 'min-w-[max(2rem,var(--density-control-sm))]',
            className
          )}
          {...rest}
        >
          {running ? (
            <>
              <span aria-hidden="true" className="working-dot" />
              <span className="tabular-nums">{runningCount > 99 ? '99+' : runningCount}</span>
            </>
          ) : (
            <>
              <Activity aria-hidden="true" />
              {failed && (
                <span aria-hidden="true" className="pointer-events-none absolute end-1 top-1 flex">
                  <TabBadge badge="dot" tone="danger" />
                </span>
              )}
            </>
          )}
        </button>
      </Tip>
    )
  }
)

export function ActivityMenuItem({
  runningCount,
  failedCount,
  keys,
  onSelect
}: {
  runningCount: number
  failedCount: number
  keys?: string
  onSelect: () => void
}): ReactElement {
  return (
    <DropdownMenu.Item className={menuItem} onSelect={onSelect}>
      <Activity aria-hidden="true" />
      <span className="flex-1">Background activity</span>
      {runningCount > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-primary-subtle px-1.5 py-0.5 text-2xs font-medium text-primary-text tabular-nums">
          <span aria-hidden="true" className="working-dot" />
          {runningCount}
        </span>
      ) : failedCount > 0 ? (
        <TabBadge badge={failedCount} tone="danger" label={`${failedCount} failed`} />
      ) : null}
      {keys && (
        <span className="ms-2 font-mono text-2xs text-fg-muted">{formatKeysText(keys)}</span>
      )}
    </DropdownMenu.Item>
  )
}
