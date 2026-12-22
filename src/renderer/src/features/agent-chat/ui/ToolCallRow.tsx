import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  ArrowRight,
  Bot,
  Box,
  Check,
  ChevronRight,
  CircleX,
  ClipboardCheck,
  Columns2,
  Copy,
  Diff,
  Download,
  FilePen,
  FileText,
  Globe,
  ListTodo,
  LoaderCircle,
  MessageCircleQuestion,
  Plug,
  RotateCcw,
  Search,
  Terminal,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import type { ToolOutputChunk, ToolOutputExportRequest, ToolOutputRef } from '@shared/api'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/primitives/button'
import { cn } from '@/shared/lib/utils'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { formatElapsed } from '@/shared/ui/common/time'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { Tip } from '@/shared/ui/common/Tip'
import { toolLook, type ToolKind } from '../model/logic'
import type { JobCardDiffState } from '../model/turn-diff'
import {
  applyToolOutputChunk,
  createInitialToolOutputState,
  formatOutputBytes,
  formatOutputSummary,
  TOOL_OUTPUT_CHUNK_CHARS,
  type LazyToolOutputState
} from '../model/tool-output'

const ICON: Record<ToolKind, LucideIcon> = {
  edit: FilePen,
  read: FileText,
  search: Search,
  run: Terminal,
  web: Globe,
  todo: ListTodo,
  question: MessageCircleQuestion,
  agent: Bot,
  mcp: Plug,
  other: Wrench
}

export type ToolStatus = 'running' | 'done' | 'error'

/**
 * One tool call as a quiet row: icon, verb, gist, +/− line counts and its state. Clicking it opens what
 * it was given and what came back. Running shows a spinner, an error a red mark and "failed" for readers.
 */
export function ToolCallRow({
  name,
  input,
  status,
  defaultOpen = false,
  children
}: {
  /** The tool's name as the provider reports it: Edit, Bash, mcp__studio__status. */
  name: string
  input: Record<string, unknown>
  status: ToolStatus
  defaultOpen?: boolean
  /** The details: a diff, the input, the result. */
  children?: ReactNode
}): ReactElement {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  const t = toolLook(name, input)
  const Icon = ICON[t.kind]
  return (
    <div className="tool-row min-w-0">
      <button
        type="button"
        aria-expanded={children ? open : undefined}
        aria-controls={children ? id : undefined}
        disabled={!children}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'group flex min-h-(--density-row) w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-base text-fg-secondary transition-colors duration-(--dur-fast)',
          'enabled:hover:bg-surface-hover enabled:hover:text-fg focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-default',
          status === 'error' && 'text-danger-text enabled:hover:text-danger-text'
        )}
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">{t.verb}</span>
        <span className="min-w-0 truncate font-mono text-sm text-fg-muted">{t.gist}</span>
        <span className="flex-1" />
        {(t.added > 0 || t.removed > 0) && (
          <span className="shrink-0 font-mono text-xs tabular-nums">
            {t.added > 0 && (
              <span className="text-diff-added">
                +{t.added}
                <span className="sr-only"> lines added</span>
              </span>
            )}
            {t.added > 0 && t.removed > 0 && ' '}
            {t.removed > 0 && (
              <span className="text-diff-removed">
                −{t.removed}
                <span className="sr-only"> lines removed</span>
              </span>
            )}
          </span>
        )}
        {status === 'running' && (
          <LoaderCircle
            aria-label="running"
            className="size-3.5 shrink-0 text-state-running motion-safe:animate-spin"
          />
        )}
        {status === 'error' && <CircleX aria-label="failed" className="size-3.5 shrink-0" />}
        {children && (
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 opacity-0 transition duration-(--dur-base) group-hover:opacity-100 group-focus-visible:opacity-100',
              open && 'rotate-90 opacity-100'
            )}
          />
        )}
      </button>
      {children && open && (
        <div
          id={id}
          className="mt-1 ml-5 flex min-w-0 flex-col gap-2 rounded-2xl border border-border-subtle bg-surface-raised p-2"
        >
          {children}
        </div>
      )}
    </div>
  )
}

export interface ToolResultProps {
  text: string
  error?: boolean
  output?: ToolOutputRef
  onLoadOutput?: (
    id: string,
    opts?: { offset?: number; limit?: number }
  ) => Promise<ToolOutputChunk>
  onCopyOutput?: (id: string) => Promise<void>
  onExportOutput?: (req: ToolOutputExportRequest) => Promise<string | null>
  exportName?: string
}

/** A tool's raw output; large results fetch lazily on expansion and release memory on collapse. */
export function ToolResult({
  text,
  error = false,
  output,
  onLoadOutput,
  onCopyOutput,
  onExportOutput,
  exportName
}: ToolResultProps): ReactElement {
  if (output && onLoadOutput) {
    return (
      <LazyToolResult
        key={output.id}
        output={output}
        error={error}
        onLoadOutput={onLoadOutput}
        onCopyOutput={onCopyOutput}
        onExportOutput={onExportOutput}
        exportName={exportName}
      />
    )
  }
  const cut = text.length > 6000
  return (
    <pre
      className={cn(
        'max-h-60 overflow-auto rounded-md bg-surface-sunken p-2 font-mono text-sm break-words whitespace-pre-wrap text-fg-secondary select-text',
        error && 'text-danger-text'
      )}
    >
      {cut ? `${text.slice(0, 6000)}\n…` : text || '(no output)'}
    </pre>
  )
}

function LazyToolResult({
  output,
  error,
  onLoadOutput,
  onCopyOutput,
  onExportOutput,
  exportName
}: {
  output: ToolOutputRef
  error: boolean
  onLoadOutput: (id: string, opts?: { offset?: number; limit?: number }) => Promise<ToolOutputChunk>
  onCopyOutput?: (id: string) => Promise<void>
  onExportOutput?: (req: ToolOutputExportRequest) => Promise<string | null>
  exportName?: string
}): ReactElement {
  const [state, setState] = useState<LazyToolOutputState>(() =>
    createInitialToolOutputState(output)
  )
  const [reloadNonce, setReloadNonce] = useState(0)
  const [copied, setCopied] = useState(false)
  const [exporting, setExporting] = useState(false)
  const cancelledRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    cancelledRef.current = false
    void onLoadOutput(output.id, { offset: 0, limit: TOOL_OUTPUT_CHUNK_CHARS }).then(
      (chunk) => {
        if (cancelledRef.current) return
        setState((prev) => applyToolOutputChunk(prev, chunk))
      },
      (e) => {
        if (cancelledRef.current) return
        setState({
          status: 'error',
          text: '',
          hasMore: false,
          error: errorMessage(e)
        })
      }
    )
    return () => {
      cancelledRef.current = true
      clearTimeout(copyTimerRef.current)
    }
  }, [output.id, onLoadOutput, reloadNonce])

  const loadMore = (): void => {
    if (!state.hasMore || state.status === 'loading' || state.status === 'loading-more') return
    const nextOffset = state.text.length
    setState((prev) => ({ ...prev, status: 'loading-more', error: null }))
    void onLoadOutput(output.id, { offset: nextOffset, limit: TOOL_OUTPUT_CHUNK_CHARS }).then(
      (chunk) => {
        if (cancelledRef.current) return
        setState((prev) => applyToolOutputChunk(prev, chunk))
      },
      (e) => {
        if (cancelledRef.current) return
        setState((prev) => ({ ...prev, status: 'error', error: errorMessage(e) }))
      }
    )
  }

  const handleCopy = (): void => {
    const task = onCopyOutput ? onCopyOutput(output.id) : navigator.clipboard.writeText(state.text)
    void task.then(
      () => {
        if (cancelledRef.current) return
        setCopied(true)
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
      },
      (e) => void toast.error(errorMessage(e))
    )
  }

  const handleExport = (): void => {
    if (!onExportOutput || exporting) return
    setExporting(true)
    void onExportOutput({ id: output.id, defaultName: exportName })
      .then(
        (saved) => {
          if (saved && !cancelledRef.current) toast.success(`Saved ${saved.split(/[\\/]/).pop()}`)
        },
        (e) => void toast.error(errorMessage(e))
      )
      .finally(() => {
        if (!cancelledRef.current) setExporting(false)
      })
  }

  const remainingChars = Math.max(0, output.chars - state.text.length)

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
        <span className="font-mono tabular-nums">
          {formatOutputSummary(output.bytes, output.lines)}
        </span>
        {state.status === 'loaded' && state.hasMore && (
          <span className="font-mono tabular-nums">
            · showing {formatOutputBytes(state.text.length)}
          </span>
        )}
        <span className="flex-1" />
        {(onCopyOutput || state.text.length > 0) && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={handleCopy}
            className="h-6 gap-1 px-1.5 text-xs text-fg-secondary"
          >
            {copied ? (
              <Check aria-hidden className="size-3 text-success-text" />
            ) : (
              <Copy aria-hidden className="size-3" />
            )}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        )}
        {onExportOutput && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={exporting}
            onClick={handleExport}
            className="h-6 gap-1 px-1.5 text-xs text-fg-secondary"
          >
            <Download aria-hidden className="size-3" />
            {exporting ? 'Exporting…' : 'Export'}
          </Button>
        )}
      </div>
      {state.status === 'loading' ? (
        <div className="flex items-center gap-1.5 rounded-md bg-surface-sunken px-2 py-2 text-xs text-fg-muted">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />
          Loading full output…
        </div>
      ) : state.status === 'error' && !state.text ? (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-sunken px-2 py-2 text-xs text-danger-text">
          <span className="min-w-0 wrap-anywhere">
            {state.error ?? 'Could not load tool output.'}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setState(createInitialToolOutputState(output))
              setReloadNonce((n) => n + 1)
            }}
            className="h-6 shrink-0 gap-1 px-1.5 text-xs"
          >
            <RotateCcw aria-hidden className="size-3" />
            Retry
          </Button>
        </div>
      ) : (
        <>
          <pre
            className={cn(
              'max-h-60 overflow-auto rounded-md bg-surface-sunken p-2 font-mono text-sm break-words whitespace-pre-wrap text-fg-secondary select-text',
              error && 'text-danger-text'
            )}
          >
            {state.text || '(no output)'}
          </pre>
          {state.error && <p className="text-xs text-danger-text">{state.error}</p>}
          {state.hasMore && (
            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={state.status === 'loading-more'}
                onClick={loadMore}
                className="h-(--density-control-sm) gap-1.5 text-xs"
              >
                {state.status === 'loading-more' && (
                  <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />
                )}
                {state.status === 'loading-more'
                  ? 'Loading more…'
                  : `Load more (${formatOutputBytes(remainingChars)} remaining)`}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export interface JobCardArtifact {
  afterName: string
  afterStatus: 'current' | 'overwritten' | 'missing'
  beforeName?: string
  beforeStatus?: 'current' | 'overwritten' | 'missing' | 'in-place'
  onOpenAfter?: () => void
  onOpenBefore?: () => void
}

function VersionLink({
  name,
  muted,
  strike,
  onClick
}: {
  name: string
  muted?: boolean
  strike?: boolean
  onClick?: () => void
}): ReactElement {
  if (!onClick) {
    return (
      <span
        className={cn(
          'max-w-36 truncate font-mono text-xs',
          muted ? 'text-fg-muted' : 'text-fg-secondary',
          strike && 'line-through'
        )}
      >
        {name}
      </span>
    )
  }
  return (
    <Tip label={`Open ${name} in 3D view`}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          'focus-ring max-w-36 cursor-pointer truncate rounded-sm font-mono text-xs underline-offset-2 can-hover:underline',
          muted ? 'text-fg-muted can-hover:text-fg-secondary' : 'text-primary-text'
        )}
      >
        {name}
      </button>
    </Tip>
  )
}

function JobDiffSummary({ diff }: { diff: JobCardDiffState }): ReactElement {
  if (diff.status === 'ready') {
    const total = diff.added + diff.removed + diff.changed
    if (total === 0) {
      return <span className="font-mono text-xs text-fg-muted tabular-nums">0 block changes</span>
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
        {diff.added > 0 && (
          <span className="text-diff-added">
            +{diff.added.toLocaleString()}
            <span className="sr-only"> blocks added</span>
          </span>
        )}
        {diff.removed > 0 && (
          <span className="text-diff-removed">
            −{diff.removed.toLocaleString()}
            <span className="sr-only"> blocks removed</span>
          </span>
        )}
        {diff.changed > 0 && (
          <span className="text-diff-changed">
            ~{diff.changed.toLocaleString()}
            <span className="sr-only"> blocks changed</span>
          </span>
        )}
      </span>
    )
  }
  if (diff.status === 'loading') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
        <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />
        Diffing…
      </span>
    )
  }
  if (diff.status === 'idle') {
    return (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={diff.onCompute}
        className="h-6 gap-1 px-1.5 text-xs text-fg-secondary"
      >
        <Diff aria-hidden className="size-3" />
        Block diff
      </Button>
    )
  }
  if (diff.status === 'error') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-danger-text">
        <span>Diff failed</span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={diff.onRetry}
          className="h-6 gap-1 px-1.5 text-xs"
        >
          <RotateCcw aria-hidden className="size-3" />
          Retry
        </Button>
      </span>
    )
  }
  return <span className="text-xs text-fg-muted">{diff.reason}</span>
}

/**
 * A `build.py` run the assistant made: its tool row, result line (seconds or stopped stage),
 * lint, optional version transition with block diff counts, and 3D / Compare / Review / Sheet / Rewind actions.
 */
export function JobCard({
  command,
  status,
  seconds,
  stoppedAt,
  lintProblems,
  wrote,
  artifact,
  diff,
  onShow,
  onCompare,
  onReview,
  onSheet,
  onRewind,
  rewindDisabled = false,
  children
}: {
  command: string
  status: ToolStatus
  seconds?: number
  /** The stage label it stopped at, when it did not finish. */
  stoppedAt?: string
  lintProblems?: number
  /** The prefab file it wrote. */
  wrote?: string
  artifact?: JobCardArtifact
  diff?: JobCardDiffState
  onShow?: () => void
  onCompare?: () => void
  onReview?: () => void
  onSheet?: () => void
  onRewind?: () => void
  rewindDisabled?: boolean
  children?: ReactNode
}): ReactElement {
  const hasRichArtifact = !!artifact
  const hasActions = !!(onShow || onCompare || onReview || onSheet || onRewind)
  const showBeforeArrow =
    !!artifact?.beforeName &&
    artifact.beforeStatus !== 'in-place' &&
    artifact.beforeName !== artifact.afterName

  return (
    <div
      aria-busy={status === 'running' || undefined}
      className="min-w-0 rounded-2xl border border-primary-subtle-border bg-primary-subtle/40 p-1.5"
    >
      <ToolCallRow name="Bash" input={{ command }} status={status}>
        {children}
      </ToolCallRow>
      <div className="flex flex-wrap items-center gap-2 px-1.5 pt-1 pb-0.5 text-base">
        <span className="font-mono text-fg-secondary tabular-nums">
          {status === 'running'
            ? 'running…'
            : seconds !== undefined
              ? formatElapsed(seconds)
              : stoppedAt
                ? `stopped at ${stoppedAt}`
                : 'no stage events'}
        </span>
        {lintProblems !== undefined &&
          (lintProblems ? (
            <StatusBadge tone="warning">
              lint {lintProblems} problem{lintProblems === 1 ? '' : 's'}
            </StatusBadge>
          ) : (
            <StatusBadge tone="success">lint 0</StatusBadge>
          ))}
        {!hasRichArtifact && (
          <>
            <span className="flex-1" />
            {wrote && onShow && (
              <Button
                size="xs"
                variant="outline"
                className="h-(--density-control-sm) max-w-full min-w-0"
                onClick={onShow}
              >
                <span className="truncate">Show {wrote.split('/').pop()}</span>
              </Button>
            )}
            {onSheet && (
              <Button
                size="xs"
                variant="outline"
                className="h-(--density-control-sm)"
                onClick={onSheet}
              >
                Sheet
              </Button>
            )}
            {onRewind && (
              <Button
                size="xs"
                variant="ghost"
                disabled={rewindDisabled}
                className="h-(--density-control-sm) gap-1"
                onClick={onRewind}
              >
                <RotateCcw aria-hidden className="size-3" />
                Rewind
              </Button>
            )}
          </>
        )}
      </div>
      {hasRichArtifact && (
        <div className="mt-1 flex flex-col gap-1.5 border-t border-border-subtle/60 px-1.5 pt-1.5 pb-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <div className="flex min-w-0 items-center gap-1">
              {showBeforeArrow && (
                <>
                  <VersionLink
                    name={artifact.beforeName!}
                    muted={artifact.beforeStatus !== 'current'}
                    strike={artifact.beforeStatus === 'missing'}
                    onClick={artifact.onOpenBefore}
                  />
                  <ArrowRight aria-hidden className="size-3 shrink-0 text-fg-muted" />
                </>
              )}
              <VersionLink
                name={artifact.afterName}
                muted={artifact.afterStatus !== 'current'}
                strike={artifact.afterStatus === 'missing'}
                onClick={artifact.onOpenAfter}
              />
              {artifact.afterStatus === 'overwritten' && (
                <StatusBadge tone="neutral">overwritten</StatusBadge>
              )}
              {artifact.afterStatus === 'missing' && (
                <StatusBadge tone="warning">missing</StatusBadge>
              )}
            </div>
            <span className="flex-1" />
            {diff && <JobDiffSummary diff={diff} />}
          </div>
          {hasActions && (
            <div className="flex flex-wrap items-center gap-1.5">
              {onShow && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-(--density-control-sm) gap-1"
                  onClick={onShow}
                >
                  <Box aria-hidden className="size-3" />
                  3D view
                </Button>
              )}
              {onCompare && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-(--density-control-sm) gap-1"
                  onClick={onCompare}
                >
                  <Columns2 aria-hidden className="size-3" />
                  Compare
                </Button>
              )}
              {onReview && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-(--density-control-sm) gap-1"
                  onClick={onReview}
                >
                  <ClipboardCheck aria-hidden className="size-3" />
                  Review
                </Button>
              )}
              {onSheet && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-(--density-control-sm)"
                  onClick={onSheet}
                >
                  Sheet
                </Button>
              )}
              {onRewind && (
                <>
                  <span className="flex-1" />
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={rewindDisabled}
                    className="h-(--density-control-sm) gap-1 text-fg-secondary"
                    onClick={onRewind}
                  >
                    <RotateCcw aria-hidden className="size-3" />
                    Rewind
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** A subagent call: its row stays open and its own steps nest inside on a rail. */
export function SubagentCard({
  type,
  description,
  status,
  children,
  result
}: {
  type: string
  description: string
  status: ToolStatus
  /** The subagent's own transcript items. */
  children: ReactNode
  result?: ReactNode
}): ReactElement {
  return (
    <ToolCallRow
      name="Task"
      input={{ subagent_type: type, description }}
      status={status}
      defaultOpen
    >
      <div className="flex min-w-0 flex-col gap-1 border-l border-primary-subtle-border pl-2">
        {children}
      </div>
      {result}
    </ToolCallRow>
  )
}
