import { useState, type ReactElement, type ReactNode } from 'react'
import { Check, Ellipsis, Undo2 } from 'lucide-react'
import type { Provider } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Spinner } from '@/shared/ui/primitives/spinner'
import { formatFullDateTime, useRelativeTime } from '@/shared/ui/common/time'
import { IconAction } from '@/shared/ui/common/Tip'
import type { ThreadStatus } from '../model/thread-list'
import { PROVIDER_TEXT } from '../model/providers'
import { ProviderIcon } from './ProviderIcon'
import { ThreadStatusLabel } from './ThreadStatus'

export function ThreadListItem({
  title,
  provider,
  status = null,
  at,
  active = false,
  settled = false,
  opening = false,
  menu,
  onSelect,
  onSettle,
  onUnsettle
}: {
  title: string
  provider: Provider
  status?: ThreadStatus | null
  /** Last activity; shown when there is no status. */
  at?: number
  active?: boolean
  settled?: boolean
  opening?: boolean
  /** Items of the row's More menu. */
  menu?: ReactNode
  onSelect: () => void
  /** Omit while the thread is busy. */
  onSettle?: () => void
  onUnsettle?: () => void
}): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false)
  const ago = useRelativeTime(at)
  const news = !settled && !!status && status !== 'working' && status !== 'waiting'
  // the check takes the status' place; a busy row has no check and keeps its status in view
  const swaps = !!(onSettle || onUnsettle)
  return (
    <div
      className={cn(
        'group relative flex min-h-(--density-row) min-w-0 items-center gap-1 rounded-md pr-1 pl-2 transition-colors duration-(--dur-fast) hover:bg-surface-hover',
        active && 'bg-surface-active hover:bg-surface-active'
      )}
    >
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        aria-busy={opening || undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md text-left outline-hidden after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-focus"
      >
        {opening ? (
          <Spinner label="Opening" className="size-3.5" />
        ) : (
          <ProviderIcon provider={provider} className={cn('size-3.5', settled && 'opacity-60')} />
        )}
        <span
          className={cn(
            'relative min-w-0 flex-1 truncate', // relative: clips the sr-only text too
            settled ? 'text-fg-muted' : 'text-fg-secondary',
            news && 'font-semibold',
            (news || active) && 'text-fg'
          )}
        >
          {title}
          <span className="sr-only">, {PROVIDER_TEXT[provider].name}, </span>
        </span>
        <span
          className={cn(
            'mr-1 flex shrink-0 items-center',
            swaps &&
              'group-hover:sr-only group-has-focus-visible:sr-only pointer-coarse:not-sr-only pointer-coarse:mr-1',
            swaps && menuOpen && 'sr-only'
          )}
        >
          {status ? (
            <ThreadStatusLabel status={status} />
          ) : (
            at !== undefined && (
              <time
                dateTime={new Date(at).toISOString()}
                title={formatFullDateTime(at)}
                className="text-xs text-fg-muted tabular-nums"
              >
                {ago}
              </time>
            )
          )}
        </span>
      </button>
      {(menu || swaps) && (
        <span
          className={cn(
            'relative hidden shrink-0 items-center group-hover:flex group-has-focus-visible:flex pointer-coarse:flex',
            menuOpen && 'flex'
          )}
        >
          {menu && (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <IconButton
                  label={`More for ${title}`}
                  size="icon-xs"
                  className="text-fg-secondary hover:text-fg"
                >
                  <Ellipsis aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              {/* the list is a popover, and popovers sit above menus */}
              <DropdownMenuContent align="end" className="z-popover">
                {menu}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {onSettle && (
            <IconAction
              size="xs"
              label={`Settle ${title}`}
              tip="Settle: done with this thread, nothing is deleted"
              icon={Check}
              onClick={onSettle}
            />
          )}
          {onUnsettle && (
            <IconAction
              size="xs"
              label={`Move ${title} back to open threads`}
              tip="Move back to open threads"
              icon={Undo2}
              onClick={onUnsettle}
            />
          )}
        </span>
      )}
    </div>
  )
}
