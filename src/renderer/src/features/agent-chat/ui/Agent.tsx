// The Agent panel (G6.1 A, docked conversation) in the Assistant dock: one header row with the thread switcher, MCP,
// Brief and New thread, then the active thread's transcript with its asks above the composer.
// On phones Brief and New thread fold into a More menu in the header.
// Main runs each thread's query; this renders lib/agent's store with the kit's chat parts.
import { changeDraft, type Owner } from '../model/drafts'
import { useRef, useEffect, useState, type ReactElement } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Bot, FileText, MoreHorizontal, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/primitives/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Alert } from '@/shared/ui/feedback/Alert'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { IconAction } from '@/shared/ui/common/Tip'
import { ContextDialog, RewindDialog } from '@/features/agent-chat/ui/CommandDialogs'
import {
  chatCommandUnavailableReason,
  type ChatCommand
} from '@/features/agent-chat/model/commands'
import { errorMessage } from '@/shared/ui/feedback/errors'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import { Input } from '@/shared/ui/primitives/input'
import { Transcript as KitTranscript } from '@/features/agent-chat/ui/Transcript'
import {
  MessageBubble,
  SystemNote,
  type MessageBubbleEditState
} from '@/features/agent-chat/ui/Messages'
import { buildUrl } from '@/shared/lib/urls'
import { useAvailability } from '@/entities/availability/model/availability'
import { useBuild, useShow } from '@/entities/build/model/builds'
import { versionName, type BuildVersion } from '@/entities/build/model/workspace'
import { blank, useReview } from '@/entities/review/model/review'
import { openSheetViewer } from '@/features/render-studio/model/store'
import { threadArtifactScope } from '../model/turn-artifacts'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import {
  busy,
  copyToolOutput,
  exportToolOutput,
  follow,
  implementPlan,
  loadOlderHistory,
  newThread,
  readToolOutput,
  revisePlan,
  send,
  setMode,
  useAgent,
  useSiblingBusy,
  useThread
} from '@/features/agent-chat/model/agent'
import {
  editMessageTurn,
  forkThread,
  permitActive,
  renameThread,
  useRewind,
  useRewindPreview
} from '@/features/agent-chat/model/panel'
import { useSeen } from '@/features/agent-chat/model/threads'
import type { Item } from '@/features/agent-chat/model/transcript'
import {
  type AgentMode,
  type HytalePatchline,
  type PermissionAsk,
  type Permit,
  type SessionRef
} from '@shared/api'
import { CAPABILITIES, DEFAULT_LINTER_SETTINGS } from '@shared/constants'
import { hasEnabledLintRule, lintProblems } from '@/shared/lib/format'
import { useCurrentBuild } from '@/entities/build/model/current-build'
import { useSettings } from '@/entities/settings/model/settings'
import { useBriefDialog } from './BriefDialog'
import { AgentThreads } from './AgentThreads'
import { AgentComposer } from './AgentComposer'
import { ContextRing } from './Composer'
import { ThreadStarters } from './ThreadStarters'
import { McpButton } from './AgentMcp'

export function AgentPanel(): ReactElement {
  const route = useCurrentBuild()
  const navigate = useNavigate()
  useEffect(() => void (route && follow(route)), [route])
  const build = useThread((t) => t.build)

  if (!build)
    return (
      <EmptyState
        icon={Bot}
        size="panel"
        title="No build open"
        action={<Button onClick={() => void navigate({ to: '/' })}>Open a build</Button>}
      >
        Open a build to talk to the agent about it.
      </EmptyState>
    )
  return <BuildAgent build={build} />
}

function BuildAgent({ build }: { build: string }): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  useSeen(root)
  const brief = useBriefDialog(build)
  const running = useThread((t) => busy(t.state))
  const [panel, setPanel] = useState<
    'threads' | 'mcp' | 'context' | 'rename' | 'rewind' | 'model' | null
  >(null)
  const [rewindPoint, setRewindPoint] = useState<string | undefined>(undefined)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [title, setTitle] = useState('')
  const [renaming, setRenaming] = useState(false)
  const id = useThread((t) => t.id)
  const session = useThread((t) => t.session)
  const state = useThread((t) => t.state)
  const savedTitle = useThread((t) => t.title)
  const from = useThread((t) => t.from)
  const ref = from ?? (session ? { provider: state.provider, id: session } : null)
  // the stored conversation can still belong to the provider picked before
  const stored = ref ? CAPABILITIES[ref.provider] : state.capabilities
  const close = (): void => {
    setPanel(null)
    setRewindPoint(undefined)
  }
  const rename = async (name: string): Promise<void> => {
    if (!name.trim() || renaming) return
    setRenaming(true)
    // promise chains, not try/finally: React Compiler skips components with a finally block
    await renameThread(ref, id, build, name.trim())
      .then(close, (e) => void toast.error(errorMessage(e)))
      .finally(() => setRenaming(false))
  }
  const command = (name: ChatCommand, args: string): void => {
    const unavailable = chatCommandUnavailableReason(
      name,
      name === 'rewind' || name === 'fork' ? stored : state.capabilities
    )
    if (unavailable) {
      toast.info(unavailable)
      return
    }
    if (args && name !== 'rename' && !(name === 'compact' && state.capabilities.compactArgs)) {
      toast.info(`/${name} runs without arguments.`)
      return
    }
    switch (name) {
      case 'clear':
        newThread(build)
        break
      case 'mcp':
        setPanel('mcp')
        break
      case 'resume':
        setPanel('threads')
        break
      case 'context':
        setPanel('context')
        break
      case 'model':
        setPanel('model')
        break
      case 'rename':
        if (args) void rename(args)
        else {
          setTitle(savedTitle ?? '')
          setPanel('rename')
        }
        break
      case 'compact':
      case 'rewind':
      case 'fork':
        if (!ref) {
          toast.info('Send a message to start a conversation first.')
          return
        }
        if (busy(state)) {
          toast.info('Wait for the current turn to finish.')
          return
        }
        if (name === 'compact' && from) {
          toast.info('Send a message first: this model has nothing to compact yet.')
          return
        }
        if (name === 'compact') void send(args ? `/compact ${args}` : '/compact', { command: true })
        if (name === 'rewind') {
          setRewindPoint(undefined)
          setPanel('rewind')
        }
        if (name === 'fork') void forkThread(ref, build)
        break
    }
  }
  return (
    <div ref={root} className="flex h-full min-w-0 flex-col overflow-hidden">
      <div className="flex h-[calc(var(--density-control)+0.75rem+1px)] shrink-0 items-center gap-0.5 border-b border-border-subtle px-2">
        <AgentThreads
          open={panel === 'threads'}
          setOpen={(open) => setPanel(open ? 'threads' : null)}
        />
        <span className="flex-1" />
        <McpButton open={panel === 'mcp'} setOpen={(open) => setPanel(open ? 'mcp' : null)} />
        <span className="flex items-center gap-0.5 max-sm:hidden">
          <IconAction
            label="Brief"
            tip="Brief: write DESIGN.md §1 and start a new thread with it"
            icon={FileText}
            disabled={running}
            onClick={() => brief.openBrief()}
          />
          <IconAction label="New thread" icon={Plus} onClick={() => void newThread(build)} />
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="More: Brief, New thread" size="icon-sm" className="sm:hidden">
              <MoreHorizontal aria-hidden />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={running} onSelect={() => void brief.openBrief()}>
              <FileText aria-hidden /> Brief
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void newThread(build)}>
              <Plus aria-hidden /> New thread
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {brief.dialog}
      {/* sibling keys must differ: both remount on a thread switch, and a shared key trips React's duplicate-key check */}
      <ActiveTranscript
        key={`transcript:${id}`}
        build={build}
        onBrief={() => void brief.openBrief()}
        onStarter={(text) => {
          changeDraft(
            { id, build, state: ref ?? state, session: ref?.id ?? null },
            { text, selection: [text.length, text.length, 'none'] }
          )
          inputRef.current?.focus()
        }}
        onRewind={(point) => {
          setRewindPoint(point)
          setPanel('rewind')
        }}
      />
      <AgentComposer
        key={`composer:${id}`}
        onCommand={command}
        inputRef={inputRef}
        modelOpen={panel === 'model'}
        setModelOpen={(open) => setPanel(open ? 'model' : null)}
        meter={<ContextRing context={state.context} onClick={() => setPanel('context')} />}
      />
      {panel === 'context' && (
        <ContextDialog
          context={state.context}
          onCompact={ref && state.capabilities.compact ? () => command('compact', '') : undefined}
          compactDisabled={running}
          onClose={close}
        />
      )}
      {panel === 'rewind' && ref && (
        <ActiveRewind
          key={`${ref.id}:${rewindPoint ?? ''}`}
          refId={ref}
          build={build}
          initialPoint={rewindPoint}
          onClose={close}
        />
      )}
      {panel === 'rename' && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !renaming) close()
          }}
        >
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>Rename conversation</DialogTitle>
              <DialogDescription>
                Give this conversation a name you can find in history.
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault()
                void rename(title)
              }}
            >
              <Input
                aria-label="Conversation name"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
                disabled={renaming}
              />
              <DialogFooter>
                <Button type="submit" disabled={!title.trim()} loading={renaming}>
                  Rename
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

function ActiveRewind({
  refId,
  build,
  initialPoint,
  onClose
}: {
  refId: SessionRef
  build: string
  initialPoint?: string
  onClose(): void
}): ReactElement {
  const { point, setPoint, running, error, setError, points, preview, rewind } = useRewind(
    refId,
    build,
    onClose,
    initialPoint
  )
  return (
    <RewindDialog
      points={points.data?.toReversed() ?? []}
      point={point}
      onPoint={(id) => {
        setPoint(id)
        setError(undefined)
      }}
      preview={
        preview.error
          ? { files: [], unavailable: errorMessage(preview.error) }
          : preview.isFetching
            ? undefined
            : preview.data
      }
      loading={points.isPending}
      error={error ?? (points.error ? errorMessage(points.error) : undefined)}
      running={running}
      onClose={onClose}
      onRewind={(files) => void rewind(files)}
    />
  )
}

// an approved plan is implemented in Auto, which every provider offers
const workMode = (): AgentMode => 'auto'

/** The active thread's transcript, bound to the store. */
function ActiveTranscript({
  build,
  onBrief,
  onStarter,
  onRewind
}: {
  build: string
  onBrief(): void
  onStarter(text: string): void
  onRewind(point: string): void
}): ReactElement {
  const id = useThread((t) => t.id)
  const buildData = useBuild(build).data
  const displayName = buildData?.displayName || build
  const settings = useSettings().data
  const targetPatchline = buildData?.patchline ?? settings?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const engine = !!useAvailability().data?.features.engine.ok
  const session = useThread((t) => t.session)
  const items = useThread((t) => t.items)
  const steers = useThread((t) => t.steers)
  const asks = useThread((t) => t.asks)
  const hasOlderHistory = useThread((t) => !!t.hasOlderHistory)
  const loadingOlderHistory = useThread((t) => !!t.loadingOlderHistory)
  const state = useThread((t) => t.state)
  const mode = useThread((t) => t.mode)
  const sibling = useSiblingBusy()
  const loading = useAgent((s) => s.loading)
  const working = busy(state)
  const compacting = useThread((t) => !!t.compacting)
  const startedAt = useThread((t) => t.runStartedAt)
  const from = useThread((t) => t.from)
  const ref = from ?? (session ? { provider: state.provider, id: session } : null)
  // the stored conversation can still belong to the provider picked before
  const stored = ref ? CAPABILITIES[ref.provider] : state.capabilities
  const [editTarget, setEditTarget] = useState<{
    threadId: string
    itemCount: number
    id: string
    point: string
    attachments?: string[]
  } | null>(null)
  const [editSubmitting, setEditSubmitting] = useState(false)
  const [editError, setEditError] = useState<string>()
  const [forking, setForking] = useState(false)

  const activeEdit =
    editTarget && editTarget.threadId === id && editTarget.itemCount === items.length && !working
      ? editTarget
      : null
  const editPreview = useRewindPreview(activeEdit ? ref : null, build, activeEdit?.point ?? null)
  const previewValue = editPreview.error
    ? { files: [], unavailable: errorMessage(editPreview.error) }
    : editPreview.isFetching
      ? undefined
      : editPreview.data

  const submitEdit = async (text: string, undoFiles: boolean): Promise<void> => {
    if (!activeEdit || !ref || editSubmitting) return
    const files = undoFiles && previewValue && !previewValue.unavailable ? previewValue.files : null
    setEditSubmitting(true)
    setEditError(undefined)
    await editMessageTurn(ref, build, activeEdit.point, text, files, activeEdit.attachments)
      .then(
        () => setEditTarget(null),
        (e) => {
          setEditError(errorMessage(e))
          void editPreview.refetch()
        }
      )
      .finally(() => setEditSubmitting(false))
  }

  const handleFork = async (item: Extract<Item, { kind: 'user' }>): Promise<void> => {
    if (!ref || !item.point || forking || working || editSubmitting) return
    setEditTarget(null)
    setEditError(undefined)
    setForking(true)
    await forkThread(ref, build, item.point).finally(() => setForking(false))
  }

  const last = items.findLast((i) => i.kind === 'user' && !i.steer)
  return (
    <Transcript
      owner={{ id, build, state: ref ?? state, session: ref?.id ?? null }}
      artifactScope={threadArtifactScope(id)}
      versions={buildData?.versions}
      targetPatchline={targetPatchline}
      engine={engine}
      items={items}
      asks={asks}
      working={working}
      compacting={compacting}
      startedAt={startedAt}
      hasOlderHistory={hasOlderHistory}
      loadingOlderHistory={loadingOlderHistory}
      onLoadOlderHistory={hasOlderHistory ? () => void loadOlderHistory(id) : undefined}
      onSwitchToAuto={
        state.capabilities.liveModeSwitch &&
        state.capabilities.modes.includes('auto') &&
        mode !== 'auto'
          ? () => void setMode('auto')
          : undefined
      }
      onImplementPlan={state.capabilities.planRevision ? implementPlan : undefined}
      onRevisePlan={state.capabilities.planRevision ? revisePlan : undefined}
      onEditMessage={
        ref && stored.editPrompt
          ? (item) => {
              if (!item.point) return
              setEditError(undefined)
              setEditTarget({
                threadId: id,
                itemCount: items.length,
                id: item.id,
                point: item.point,
                attachments: item.attachments
              })
            }
          : undefined
      }
      onForkMessage={ref && stored.fork ? (item) => void handleFork(item) : undefined}
      onRewindMessage={
        ref && stored.rewind
          ? (item) => {
              if (!item.point) return
              setEditTarget(null)
              setEditError(undefined)
              onRewind(item.point)
            }
          : undefined
      }
      editingMessage={
        activeEdit
          ? {
              id: activeEdit.id,
              preview: previewValue,
              submitting: editSubmitting,
              error: editError,
              onSubmit: (text, undoFiles) => void submitEdit(text, undoFiles),
              onCancel: () => {
                setEditTarget(null)
                setEditError(undefined)
              }
            }
          : undefined
      }
      messageActionsDisabled={working || forking || editSubmitting}
      empty={
        loading ? (
          <LoadingState label="Loading the conversation" layout="transcript" rows={5} />
        ) : (
          <ThreadStarters
            name={displayName}
            disabled={working}
            onBrief={onBrief}
            onStarter={onStarter}
          />
        )
      }
    >
      {steers?.map((s) => (
        <MessageBubble
          key={s.id}
          steer="waiting"
          timestamp={s.timestamp}
          attachments={s.attachments?.map((path) => ({ path, url: buildUrl(path) }))}
        >
          {s.text}
        </MessageBubble>
      ))}
      {sibling && (
        <SystemNote>
          Another thread is working on {displayName} too; their edits can collide.
        </SystemNote>
      )}
      {state.error && (
        <Alert
          tone="danger"
          title="The agent stopped"
          action={
            last?.kind === 'user' && !working ? (
              <Button size="sm" variant="outline" onClick={() => send(last.text)}>
                Retry message
              </Button>
            ) : undefined
          }
        >
          <span className="font-mono text-sm break-words whitespace-pre-wrap">{state.error}</span>
        </Alert>
      )}
    </Transcript>
  )
}

const reveal = (path: string): void => useShow.setState({ path, compare: null, t: Date.now() })

const revealCompare = (base: string, target: string): void =>
  useShow.setState({
    path: null,
    compare: { base, target, mode: 'changes' },
    t: Date.now()
  })

/**
 * The kit transcript with the app's defaults: Allow and Deny go to the Agent panel's own thread unless
 * `onPermit` is given (Variants passes a lane's), Show opens the file in its build's workspace.
 */
export function Transcript({
  owner,
  artifactScope,
  versions,
  targetPatchline,
  engine,
  items,
  asks,
  working = false,
  compacting,
  startedAt,
  hasOlderHistory = false,
  loadingOlderHistory = false,
  onLoadOlderHistory,
  onPermit,
  onSwitchToAuto,
  onImplementPlan,
  onRevisePlan,
  onEditMessage,
  onForkMessage,
  onRewindMessage,
  editingMessage,
  messageActionsDisabled,
  empty,
  children
}: {
  owner?: Owner
  artifactScope?: string
  versions?: readonly BuildVersion[]
  targetPatchline?: HytalePatchline
  engine?: boolean
  items: Item[]
  asks: PermissionAsk[]
  working?: boolean
  compacting?: boolean
  startedAt?: number
  hasOlderHistory?: boolean
  loadingOlderHistory?: boolean
  onLoadOlderHistory?: () => void
  onPermit?: (p: Permit) => void | Promise<boolean>
  onSwitchToAuto?: () => void
  onImplementPlan?: (editedPlan?: string) => void | Promise<boolean>
  onRevisePlan?: (feedback: string) => void | Promise<boolean>
  onEditMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  onForkMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  onRewindMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  editingMessage?: { id: string } & MessageBubbleEditState
  messageActionsDisabled?: boolean
  empty?: React.ReactNode
  children?: React.ReactNode
}): ReactElement {
  const navigate = useNavigate()
  const linter = useSettings().data?.linter ?? DEFAULT_LINTER_SETTINGS
  const countLint = (counts: Record<string, number>): number | undefined =>
    linter.enabled && hasEnabledLintRule(linter.rules)
      ? lintProblems(counts, linter.rules)
      : undefined
  return (
    <KitTranscript
      owner={owner}
      artifactScope={artifactScope}
      versions={versions}
      targetPatchline={targetPatchline}
      engine={engine}
      items={items}
      asks={asks}
      working={working}
      compacting={compacting}
      startedAt={startedAt}
      hasOlderHistory={hasOlderHistory}
      loadingOlderHistory={loadingOlderHistory}
      onLoadOlderHistory={onLoadOlderHistory}
      onPermit={(p) => (onPermit ? onPermit(p) : permitActive(p))}
      onSwitchToAuto={onSwitchToAuto}
      planMode={workMode()}
      onImplementPlan={onImplementPlan}
      onRevisePlan={onRevisePlan}
      onLoadToolOutput={readToolOutput}
      onCopyToolOutput={copyToolOutput}
      onExportToolOutput={exportToolOutput}
      onEditMessage={onEditMessage}
      onForkMessage={onForkMessage}
      onRewindMessage={onRewindMessage}
      editingMessage={editingMessage}
      messageActionsDisabled={messageActionsDisabled}
      onShowFile={(path, sheet) => {
        const build = /^builds\/(.+?)\/out\//.exec(path)?.[1]
        if (!build) return
        if (sheet) {
          openSheetViewer({ build, path, mtime: Date.now() })
          return
        }
        reveal(path)
        void navigate({ to: '/build/$name', params: { name: build } })
      }}
      onOpenRenders={(group, path, labels) => {
        const build = /^builds\/(.+?)\/out\//.exec(path)?.[1]
        if (build) openSheetViewer({ build, path, group, labels, mtime: Date.now() })
      }}
      onCompareFile={(base, target) => {
        const build = /^builds\/(.+?)\/out\//.exec(target)?.[1]
        if (!build) return
        revealCompare(base, target)
        void navigate({ to: '/build/$name', params: { name: build } })
      }}
      onReviewFile={(path) => {
        const build = /^builds\/(.+?)\/out\//.exec(path)?.[1]
        if (!build) return
        useReview
          .getState()
          .set(build, { ...blank([path]), question: `Review ${versionName(path)}` })
        void navigate({ to: '/build/$name/review', params: { name: build } })
      }}
      lintProblems={countLint}
      fileUrl={buildUrl}
      empty={empty}
    >
      {children}
    </KitTranscript>
  )
}
