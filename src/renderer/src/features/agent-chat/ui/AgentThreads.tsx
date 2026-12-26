// The Agent panel's thread switcher: the live threads of every build (each its own agent, several at once) and the
// stored sessions of the active thread's build, with search, rename, fork and delete (archive for Codex).
import { hasUnsent, useDrafts } from '../model/drafts'
import { useState, type ReactElement } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, GitFork, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/primitives/button'
import { Input } from '@/shared/ui/primitives/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { LoadingText, Spinner } from '@/shared/ui/primitives/spinner'
import { ThreadListItem } from '@/features/agent-chat/ui/ThreadListItem'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { StatusDot } from '@/shared/ui/status/StatusDot'
import { IconAction } from '@/shared/ui/common/Tip'
import { cn } from '@/shared/lib/utils'
import { useBuilds } from '@/entities/build/model/builds'
import {
  activate,
  busy,
  closeThread,
  newThread,
  openSession,
  sessionRef,
  useAgent,
  useSiblingBusy,
  useThread,
  type Thread
} from '@/features/agent-chat/model/agent'
import {
  forkSession,
  removeSession,
  renameSession,
  useAgentSessions
} from '@/features/agent-chat/model/threads'
import type { AgentSession } from '@shared/api'
import { CAPABILITIES } from '@shared/constants'
import { PROVIDER_TEXT } from '../model/providers'
import { ProviderIcon } from './ProviderIcon'

/** The session's stored title, else the thread's first message. */
const label = (t: Thread, sessions: AgentSession[] = []): string =>
  sessions.find((s) => s.id === sessionRef(t)?.id)?.title ||
  t.title ||
  t.items.find((i) => i.kind === 'user')?.text.slice(0, 60) ||
  'New thread'
const verbOf = (s: AgentSession | null): 'Delete' | 'Archive' =>
  s && CAPABILITIES[s.provider].sessionRemove === 'archive' ? 'Archive' : 'Delete'
const err = (e: unknown): void => void toast.error(errorMessage(e))

export function AgentThreads({
  open,
  setOpen
}: {
  open: boolean
  setOpen(open: boolean): void
}): ReactElement {
  const [closing, setClosing] = useState<string | null>(null)
  const drafts = useDrafts((s) => (open ? s.byId : null))
  const active = useThread((t) => t)
  const threads = Object.values(useAgent((s) => s.threads))
  const sibling = useSiblingBusy()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<{ s: AgentSession; title: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<AgentSession | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const builds = useBuilds().data ?? []
  const labelOf = (id: string): string => builds.find((b) => b.name === id)?.displayName || id
  const build = active.build
  const buildLabel = labelOf(build)
  const activeSession = sessionRef(active)?.id
  const list = useAgentSessions(build)
  const refresh = (): void => void list.refetch()
  const running = threads.filter((t) => busy(t.state)).length
  const q = query.trim().toLowerCase()
  const hit = (...s: string[]): boolean => !q || s.some((x) => x.toLowerCase().includes(q))
  const shownThreads = threads.filter((t) =>
    hit(label(t, list.data), drafts?.[t.id]?.text ?? '', labelOf(t.build), t.build)
  )
  const shownSessions = (list.data ?? []).filter((s) => hit(s.title, s.id))

  const show = (t: Thread): void => {
    activate(t.id)
    setOpen(false)
    if (t.build !== build) void navigate({ to: '/build/$name', params: { name: t.build } })
  }
  const remove = async (s: AgentSession): Promise<void> => {
    await removeSession(s, threads, build)
    refresh()
  }

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          setRenaming(null)
          if (!o) setQuery('')
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Threads and sessions: ${label(active, list.data)}`}
            className="h-(--density-control-sm) min-w-0 shrink gap-1.5 px-2 font-medium"
          >
            {active.asks.length > 0 ? (
              <StatusDot state="awaiting-approval" label="" />
            ) : busy(active.state) ? (
              <StatusDot state="running" label="" />
            ) : active.state.status !== 'off' ? (
              <StatusDot state="done" label="" />
            ) : null}
            <span className="truncate">{label(active, list.data)}</span>
            {running > 0 && (
              <span className="shrink-0 font-mono text-xs text-state-running tabular-nums">
                {running} running
              </span>
            )}
            <ChevronDown aria-hidden className="size-3.5 text-fg-muted" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-1 p-1"
        >
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-muted"
            />
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search threads and sessions…"
              aria-label="Search threads and sessions"
              className="pl-8"
            />
          </div>
          {sibling && (
            <InlineNotice tone="warning" className="px-2 py-1">
              Another thread is working on {buildLabel} too; their edits can collide.
            </InlineNotice>
          )}
          <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
            <Heading>Threads</Heading>
            {shownThreads.map((t) => (
              <ThreadListItem
                key={t.id}
                title={
                  drafts?.[t.id]
                    ? 'Draft · ' + (drafts[t.id].text.trim().slice(0, 60) || label(t, list.data))
                    : label(t, list.data)
                }
                build={labelOf(t.build)}
                provider={t.state.provider}
                state={busy(t.state) ? 'busy' : t.state.status === 'off' ? 'off' : 'live'}
                awaiting={t.asks.length > 0}
                active={t.id === active.id}
                onSelect={() => show(t)}
                onClose={() => (hasUnsent(t.id) ? setClosing(t.id) : closeThread(t.id).catch(err))}
              />
            ))}
            {build && (
              <>
                <Heading>Sessions of {buildLabel}</Heading>
                {list.error && (
                  <InlineNotice tone="danger" className="px-2 py-1">
                    {String(list.error)}
                  </InlineNotice>
                )}
                {list.isPending && <LoadingState label="Loading sessions" rows={3} />}
                {list.data?.length === 0 && (
                  <p className="px-2 py-1 text-sm text-fg-secondary">No sessions yet.</p>
                )}
                {shownSessions.map((s) =>
                  renaming?.s.id === s.id ? (
                    <form
                      key={s.id}
                      className="px-1 py-0.5"
                      onSubmit={(e) => {
                        e.preventDefault()
                        if (saving) return
                        setSaving(true)
                        void renameSession(s, renaming.title)
                          .then(refresh, err)
                          .finally(() => {
                            setSaving(false)
                            setRenaming(null)
                          })
                      }}
                    >
                      <Input
                        autoFocus
                        aria-label="Session title"
                        value={renaming.title}
                        onChange={(e) => setRenaming({ s, title: e.target.value })}
                        onKeyDown={(e) =>
                          e.key === 'Escape' && (e.stopPropagation(), setRenaming(null))
                        }
                      />
                      {saving && (
                        <LoadingText role="status" className="px-2 pt-1 text-xs text-fg-secondary">
                          Renaming…
                        </LoadingText>
                      )}
                    </form>
                  ) : (
                    <div
                      key={s.id}
                      className={cn(
                        'group flex min-h-(--density-row) min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-surface-hover',
                        s.id === activeSession && 'bg-surface-active hover:bg-surface-active'
                      )}
                    >
                      <button
                        type="button"
                        aria-current={s.id === activeSession ? 'true' : undefined}
                        aria-busy={opening === s.id || undefined}
                        onClick={() => {
                          if (opening) return
                          setOpening(s.id)
                          void openSession({ provider: s.provider, id: s.id })
                            .then(() => setOpen(false), err)
                            .finally(() => setOpening(null))
                        }}
                        className="flex min-h-(--density-row) min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left focus-visible:outline-2 focus-visible:outline-focus"
                      >
                        {opening === s.id ? (
                          <Spinner label="Opening" className="size-3.5" />
                        ) : (
                          <ProviderIcon provider={s.provider} className="size-3.5" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-fg-secondary">
                          {s.title || s.id.slice(0, 8)}
                          <span className="sr-only">, {PROVIDER_TEXT[s.provider].name}</span>
                        </span>
                        <time
                          dateTime={new Date(s.modified).toISOString()}
                          className="shrink-0 font-mono text-xs text-fg-muted tabular-nums"
                        >
                          {new Date(s.modified).toLocaleDateString()}
                        </time>
                      </button>
                      <span className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                        <IconAction
                          size="xs"
                          label={`Rename ${s.title || 'session'}`}
                          tip="Rename"
                          icon={Pencil}
                          onClick={() => setRenaming({ s, title: s.title })}
                        />
                        {CAPABILITIES[s.provider].fork && (
                          <IconAction
                            size="xs"
                            label={`Fork ${s.title || 'session'}`}
                            tip="Fork: a copy to try another direction"
                            icon={GitFork}
                            onClick={() =>
                              forkSession(s, build).then(() => {
                                refresh()
                                setOpen(false)
                              }, err)
                            }
                          />
                        )}
                        <IconAction
                          size="xs"
                          label={`${verbOf(s)} ${s.title || 'session'}`}
                          tip={verbOf(s)}
                          icon={Trash2}
                          onClick={() => setRemoving(s)}
                        />
                      </span>
                    </div>
                  )
                )}
              </>
            )}
            {q && !shownThreads.length && !shownSessions.length && (
              <p className="px-2 py-1 text-sm text-fg-secondary">Nothing matches.</p>
            )}
          </div>
          <div className="border-t border-border-subtle pt-1">
            <Button
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              disabled={!build}
              onClick={() => (newThread(build), setOpen(false))}
            >
              <Plus aria-hidden /> New thread
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <ConfirmDestructive
        open={!!closing}
        onOpenChange={(o) => !o && setClosing(null)}
        title="Close thread and discard draft?"
        action="Discard and close"
        onConfirm={() => (closing ? closeThread(closing).catch(err) : undefined)}
      >
        <p>
          Unsent text, attached context and plan feedback will be lost. Uploaded files stay on disk.
        </p>
      </ConfirmDestructive>
      <ConfirmDestructive
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`${verbOf(removing)} ${removing?.title || 'this session'}?`}
        action={verbOf(removing)}
        onConfirm={() => remove(removing!).catch(err)}
      >
        <p>
          {verbOf(removing) === 'Delete'
            ? 'Its transcript is deleted for good.'
            : 'The thread is archived and leaves this list.'}{' '}
          Its draft is discarded. The build&apos;s files stay as they are.
        </p>
      </ConfirmDestructive>
    </>
  )
}

function Heading({ children }: { children: React.ReactNode }): ReactElement {
  return <h4 className="px-2 pt-2 pb-1 text-xs font-medium text-fg-muted">{children}</h4>
}
