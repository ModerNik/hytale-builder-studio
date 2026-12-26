// The chat header's thread switcher: this project's threads in a popover, every project's in a dialog.
import { useState, type ReactElement } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, Layers, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/primitives/button'
import { Input } from '@/shared/ui/primitives/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { buildDisplayName, useBuilds } from '@/entities/build/model/builds'
import {
  newThread,
  threadKey,
  useAgent,
  useSiblingBusy,
  useThread
} from '@/features/agent-chat/model/agent'
import { keepOpenOnRename, removeRow, useAgentSessions } from '@/features/agent-chat/model/threads'
import { removeVerb, threadStatus, threadTitle, type ThreadRow } from '../model/thread-list'
import { useThreadMarks } from '../model/thread-marks'
import { AllThreadsDialog } from './AllThreadsDialog'
import { ThreadList } from './ThreadList'
import { NeedsYouBadge, ThreadStatusIcon } from './ThreadStatus'

export function AgentThreads({
  open,
  setOpen
}: {
  open: boolean
  setOpen(open: boolean): void
}): ReactElement {
  const navigate = useNavigate()
  const active = useThread((t) => t)
  const unread = useThreadMarks((s) => s.unread[threadKey(active)])
  const sibling = useSiblingBusy()
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
  const [removing, setRemoving] = useState<{ row: ThreadRow; build: string } | null>(null)
  const builds = useBuilds().data
  const build = active.build
  const buildLabel = buildDisplayName(builds, build)
  const title = threadTitle(active, useAgentSessions(build).data)
  const status = threadStatus(active, unread)
  const asking = useAgent(
    (s) =>
      Object.values(s.threads).filter(
        (t) => t.asks.length > 0 && t.build === build && t.id !== s.active
      ).length
  )
  const askingElsewhere = useAgent(
    (s) => Object.values(s.threads).filter((t) => t.asks.length > 0 && t.build !== build).length
  )

  const go = (to: string): void => {
    setAll(false)
    if (to !== build) void navigate({ to: '/build/$name', params: { name: to } })
  }
  const verb = removeVerb(removing?.row.ref ?? null)

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          if (!o) setQuery('')
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Threads: ${title}`}
            className="h-(--density-control-sm) min-w-0 shrink gap-1.5 px-2 font-medium"
          >
            {status && <ThreadStatusIcon status={status} />}
            <span className="truncate">{title}</span>
            <NeedsYouBadge count={asking} />
            <ChevronDown aria-hidden className="size-3.5 text-fg-muted" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          onEscapeKeyDown={keepOpenOnRename}
          className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-1 p-2"
        >
          <Input
            autoFocus
            leading={<Search aria-hidden />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search threads in ${buildLabel}…`}
            aria-label={`Search threads in ${buildLabel}`}
          />
          {sibling && (
            <InlineNotice tone="warning" className="px-2 py-1">
              Another thread is working on {buildLabel} too; their edits can collide.
            </InlineNotice>
          )}
          <div className="max-h-[min(26rem,60vh)] overflow-y-auto">
            <ThreadList
              build={build}
              query={query}
              onOpened={() => setOpen(false)}
              onRemove={(row) => setRemoving({ row, build })}
            />
          </div>
          <div className="flex justify-between gap-1 border-t border-border-default pt-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                newThread(build)
                setOpen(false)
              }}
            >
              <Plus aria-hidden /> New thread
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false)
                setAll(true)
              }}
            >
              <Layers aria-hidden /> All projects
              <NeedsYouBadge count={askingElsewhere} />
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {all && (
        <AllThreadsDialog
          current={build}
          onGo={go}
          onRemove={(row, build) => setRemoving({ row, build })}
          onClose={() => setAll(false)}
        />
      )}
      <ConfirmDestructive
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`${verb} ${removing?.row.title || 'this thread'}?`}
        action={verb}
        onConfirm={() =>
          removing
            ? removeRow(removing.row, removing.build).catch(
                (e) => void toast.error(errorMessage(e))
              )
            : undefined
        }
      >
        <p>
          {verb === 'Discard'
            ? 'Unsent text, attached context and plan feedback will be lost. Uploaded files stay on disk.'
            : `${
                verb === 'Delete'
                  ? 'Its transcript is deleted for good.'
                  : 'The thread is archived and leaves this list.'
              } Its draft is discarded. The build’s files stay as they are.`}
        </p>
      </ConfirmDestructive>
    </>
  )
}
