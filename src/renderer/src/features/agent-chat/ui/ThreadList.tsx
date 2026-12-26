import { useState, type ReactElement } from 'react'
import { ChevronRight, CheckCheck, GitFork, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { CAPABILITIES } from '@shared/constants'
import type { SessionRef } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/shared/ui/primitives/dropdown-menu'
import { Input } from '@/shared/ui/primitives/input'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { useAgent } from '../model/agent'
import { useDrafts } from '../model/drafts'
import { removeVerb, threadRows, type ThreadRow } from '../model/thread-list'
import { setSettled, useThreadMarks } from '../model/thread-marks'
import {
  forkSession,
  openRow,
  renameSession,
  settleThread,
  useAgentSessions
} from '../model/threads'
import { ThreadListItem } from './ThreadListItem'

const err = (e: unknown): void => void toast.error(errorMessage(e))

/** One project's threads: the open ones, then the settled ones folded away. */
export function ThreadList({
  build,
  query = '',
  onOpened,
  onRemove
}: {
  build: string
  query?: string
  /** A conversation of `build` is now the active one. */
  onOpened: () => void
  /** Asks before it deletes, so it lives where the closing list cannot take the question along. */
  onRemove: (row: ThreadRow) => void
}): ReactElement {
  const list = useAgentSessions(build)
  const threads = useAgent((s) => s.threads)
  const active = useAgent((s) => s.active)
  const drafts = useDrafts((s) => s.byId)
  const marks = useThreadMarks()
  const [unfolded, setUnfolded] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ key: string; title: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const q = query.trim().toLowerCase()
  const rows = threadRows(build, list.data ?? [], { threads, drafts, ...marks })
  const hits = rows.filter(
    (r) => !q || r.title.toLowerCase().includes(q) || r.ref?.id.toLowerCase().includes(q)
  )
  const open = hits.filter((r) => !r.settled)
  const settled = hits.filter((r) => r.settled)
  const showSettled = unfolded || !!q

  const select = (row: ThreadRow): void => {
    if (opening) return
    setOpening(row.key)
    void openRow(row, build)
      .then((opened) => opened && onOpened(), err)
      .finally(() => setOpening(null))
  }
  const settle = (row: ThreadRow, endBackground = false): void =>
    void settleThread(row, endBackground).then(
      () =>
        toast.success('Thread settled', {
          action: { label: 'Undo', onClick: () => setSettled(row.key, false) }
        }),
      err
    )
  const rename = (ref: SessionRef, title: string): void => {
    if (saving || !title.trim()) return
    setSaving(true)
    void renameSession(ref, title.trim())
      .then(() => void list.refetch(), err)
      .finally(() => {
        setSaving(false)
        setRenaming(null)
      })
  }

  const item = (row: ThreadRow): ReactElement => {
    const { key, ref, status } = row
    if (ref && renaming?.key === key)
      return (
        <form
          key={key}
          className="px-1 py-0.5"
          onSubmit={(e) => {
            e.preventDefault()
            rename(ref, renaming.title)
          }}
        >
          <Input
            autoFocus
            aria-label="Thread title"
            value={renaming.title}
            onChange={(e) => setRenaming({ key, title: e.target.value })}
            onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
          />
          {saving && (
            <LoadingText role="status" className="px-2 pt-1 text-xs text-fg-secondary">
              Renaming…
            </LoadingText>
          )}
        </form>
      )
    const busy =
      status === 'approval' || status === 'input' || status === 'working' || status === 'waiting'
    const session = list.data?.find((s) => s.id === ref?.id && s.provider === ref.provider)
    const menu = ref ? (
      <>
        <DropdownMenuItem onSelect={() => setRenaming({ key, title: session?.title ?? row.title })}>
          <Pencil aria-hidden /> Rename
        </DropdownMenuItem>
        {CAPABILITIES[ref.provider].fork && (
          <DropdownMenuItem
            disabled={busy && status !== 'waiting'}
            onSelect={() =>
              void forkSession(ref, build).then(() => {
                void list.refetch()
                onOpened()
              }, err)
            }
          >
            <GitFork aria-hidden /> Fork
          </DropdownMenuItem>
        )}
        {status === 'waiting' && (
          <DropdownMenuItem onSelect={() => settle(row, true)}>
            <CheckCheck aria-hidden /> End background task and settle
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onRemove(row)}>
          <Trash2 aria-hidden /> {removeVerb(ref)}
        </DropdownMenuItem>
      </>
    ) : row.discardable ? (
      <DropdownMenuItem variant="destructive" onSelect={() => onRemove(row)}>
        <Trash2 aria-hidden /> {row.hasDraft ? 'Discard draft' : 'Discard thread'}
      </DropdownMenuItem>
    ) : undefined
    return (
      <ThreadListItem
        key={key}
        title={row.title}
        provider={row.provider}
        status={status}
        at={row.at}
        active={!!row.id && row.id === active}
        settled={row.settled}
        opening={opening === key}
        menu={menu}
        onSelect={() => select(row)}
        onSettle={ref && !row.settled && !busy ? () => settle(row) : undefined}
        onUnsettle={row.settled ? () => setSettled(key, false) : undefined}
      />
    )
  }

  return (
    <div className="flex flex-col">
      {list.error && (
        <InlineNotice tone="danger" className="px-2 py-1">
          {errorMessage(list.error)}
        </InlineNotice>
      )}
      {open.length > 0 && (
        <h4 className="px-2 pt-2 pb-1 text-xs font-medium text-fg-muted">
          Open <span className="tabular-nums">{open.length}</span>
        </h4>
      )}
      {open.map(item)}
      {list.isPending && <LoadingState label="Loading threads" rows={3} />}
      {settled.length > 0 && (
        <button
          type="button"
          aria-expanded={showSettled}
          onClick={() => setUnfolded(!unfolded)}
          className="mt-1 flex min-h-(--density-control-xs) items-center gap-1 rounded-md px-2 text-xs font-medium text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 transition-transform duration-(--dur-fast)',
              showSettled && 'rotate-90'
            )}
          />
          Settled <span className="tabular-nums">{settled.length}</span>
        </button>
      )}
      {showSettled && settled.map(item)}
      {!list.isPending && !hits.length && (
        <p className="px-2 py-2 text-sm text-fg-secondary">
          {q ? 'Nothing matches.' : 'No threads yet.'}
        </p>
      )}
    </div>
  )
}
