// A conversation's transcript: lib/transcript's items drawn with the chat parts, subagent steps nested, the open
// permission asks and plans last (right above the composer) and the working line. Long conversations virtualize
// top-level rows with variable measured heights, scroll anchoring on diff expansion or history prepend, and
// per-thread reading position. The Agent panel and the Variants lanes both use it; neither passes IPC in.
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode
} from 'react'
import type { Owner } from '../model/drafts'
import type { PlanResult } from './PlanCard'
import { ArrowDown, ArrowUp, Check, Circle, LoaderCircle } from 'lucide-react'
import type {
  HytalePatchline,
  PermissionAsk,
  Permit,
  ToolOutputChunk,
  ToolOutputExportRequest
} from '@shared/api'
import { isJobTool, jobSummary, type Item } from '@/features/agent-chat/model/transcript'
import { toolExportName } from '@/features/agent-chat/model/tool-output'
import { planRevisions, type PlanRevisionInfo } from '@/features/agent-chat/model/plans'
import {
  activityRows,
  endsWithReply,
  groupSteps,
  isCompaction,
  isStop,
  type ActivityRow
} from '@/features/agent-chat/model/activity-rows'
import {
  questionAnswers,
  toolKind,
  toolStatus,
  shownRenders,
  viewedImages,
  type Step,
  type Tool
} from '@/features/agent-chat/model/steps'
import type { Fold } from '@/features/agent-chat/model/useFold'
import type { TurnJobArtifact } from '@/features/agent-chat/model/turn-artifacts'
import { useTurnArtifactDiff, useTurnJobArtifacts } from '@/features/agent-chat/model/turn-diff'
import type { BuildVersion } from '@/entities/build/model/workspace'
import {
  captureAnchor,
  collectSelectedRowKeys,
  computePrependScrollTop,
  computeResizeScrollDelta,
  computeVirtualWindow,
  createTranscriptProjector,
  createVirtualMetricsCalculator,
  DEFAULT_VIEWPORT_HEIGHT,
  getReadingPosition,
  LOAD_OLDER_THRESHOLD_PX,
  NEAR_BOTTOM_PX,
  saveReadingPosition,
  SUBAGENT,
  type ReadingPosition,
  type ScrollAnchor
} from '@/features/agent-chat/model/virtual'
import { cn } from '@/shared/lib/utils'
import { Prose } from '@/shared/ui/code/Prose'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { Button } from '@/shared/ui/primitives/button'
import {
  StepGroup,
  ThinkingRow,
  ThoughtRow,
  TurnFold,
  ShownRenders,
  ViewedImages,
  WorkingLine
} from './ActivityRow'
import { CommandPreview, PermissionCard, PlanCard, QuestionCard, QuestionSummary } from './Cards'
import {
  AssistantMessage,
  MessageBubble,
  SystemNote,
  type Attachment,
  type MessageBubbleEditState
} from './Messages'
import type { ReplyPicturesProps } from './ReplyProse'
import { JobCard, SubagentRow, ToolCallRow, ToolResult } from './ToolCallRow'

const sum = (counts: Record<string, number>): number =>
  Object.values(counts).reduce((a, b) => a + b, 0)
const name = (tool: string): string => tool.replace(/^mcp__([^_]+)__/, '$1 · ')

// CodeMirror is only needed once an Edit or a Write is on screen: its code loads on demand
const loadDiffView = (): Promise<typeof import('@/shared/ui/code/DiffView')> =>
  import('@/shared/ui/code/DiffView')
const LazyDiffView = lazy(() => loadDiffView().then((m) => ({ default: m.DiffView })))
function DiffView(props: ComponentProps<typeof LazyDiffView>): ReactElement {
  return (
    <Suspense fallback={<LoadingState label="Loading changes" rows={3} />}>
      <LazyDiffView {...props} />
    </Suspense>
  )
}

export interface TranscriptProps {
  owner?: Owner
  /** Stable per-thread or per-lane key for preserving reading position across switches. Defaults to `owner?.id`. */
  scrollKey?: string
  items: Item[]
  asks: PermissionAsk[]
  /** On a turn: the working line shows what it is doing and for how long. */
  working?: boolean
  /** The running turn is a /compact, so the working line says so. */
  compacting?: boolean
  /** When the running turn began; its first message's time by default. */
  startedAt?: number
  hasOlderHistory?: boolean
  loadingOlderHistory?: boolean
  onLoadOlderHistory?: () => void
  onPermit: (p: Permit) => PlanResult
  /** Offer "Allow and switch to Auto" on asks (Claude, the Agent panel, while not in Auto). */
  onSwitchToAuto?: () => void
  /** The mode an approved plan continues in. */
  planMode?: Permit['mode']
  /** Codex plan text: "Implement plan" (optional editedPlan if user edited before approving). */
  onImplementPlan?: (editedPlan?: string) => PlanResult
  /** Codex plan text: send revision comments or notes while staying in Plan mode. */
  onRevisePlan?: (feedback: string) => PlanResult
  /** On-demand lazy tool output reading, clipboard copy, and file export. */
  onLoadToolOutput?: (
    id: string,
    opts?: { offset?: number; limit?: number }
  ) => Promise<ToolOutputChunk>
  onCopyToolOutput?: (id: string) => Promise<void>
  onExportToolOutput?: (req: ToolOutputExportRequest) => Promise<string | null>
  /** Show / Sheet on a build.py job card: the path it wrote and whether it is the sheet. */
  onShowFile?: (path: string, sheet: boolean) => void
  /** Opens the renders the assistant showed together, at `path`. */
  onOpenRenders?: ReplyPicturesProps['onOpenRenders']
  onCompareFile?: (base: string, target: string) => void
  onReviewFile?: (path: string) => void
  /** Live versions of the owning build, enabling per-turn artifact links, status and voxel diffs. */
  versions?: readonly BuildVersion[]
  /** Target Hytale patchline for voxel diff bridge calls. */
  targetPatchline?: HytalePatchline
  /** Whether the local build engine is available for voxel diff computation. */
  engine?: boolean
  /** Live artifact capture scope (`thread:<id>` or `variant:<build>:<lane>`). */
  artifactScope?: string
  lane?: string
  otherLanes?: readonly string[]
  /** Lint problems in an @hyb lint event; every count by default, undefined hides the badge. */
  lintProblems?: (counts: Record<string, number>) => number | undefined
  /** Serves an attached image or a render; `version` tells a rewritten file from the cached one. */
  fileUrl?: (path: string, version?: number) => string
  /** Quick actions on user messages that have a persisted turn point. */
  onEditMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  onForkMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  onRewindMessage?: (item: Extract<Item, { kind: 'user' }>) => void
  /** Currently edited user message and its inline edit state. */
  editingMessage?: { id: string } & MessageBubbleEditState
  /** Disables Edit / Fork / Rewind actions while a turn or session operation runs. */
  messageActionsDisabled?: boolean
  /** Shown when there are no items or asks yet. */
  empty?: ReactNode
  /** Under the items: an error alert, say. */
  children?: ReactNode
  className?: string
}

const renderPlanDiff = (before: string, after: string): ReactElement => (
  <DiffView label="Plan revision diff" before={before} after={after} />
)

interface ScrollSnapshot {
  scrollTop: number
  topKey: string | null
  anchor: ScrollAnchor | null
  listOffsetTop: number
}

function measureListOffsetTop(box: HTMLElement | null, list: HTMLElement | null): number {
  if (!box || !list) return 0
  return Math.max(
    0,
    list.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
  )
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function Transcript(props: TranscriptProps): ReactElement {
  const positionKey = props.scrollKey ?? props.owner?.id
  return <TranscriptBody key={positionKey ?? 'default'} positionKey={positionKey} {...props} />
}

function TranscriptBody(props: TranscriptProps & { positionKey?: string }): ReactElement {
  const {
    positionKey,
    items,
    asks,
    working = false,
    compacting,
    startedAt,
    hasOlderHistory = false,
    loadingOlderHistory = false,
    onLoadOlderHistory,
    editingMessage,
    empty,
    children,
    className
  } = props

  const [initialPos] = useState<ReadingPosition | undefined>(() =>
    positionKey ? getReadingPosition(positionKey) : undefined
  )
  const [heights, setHeights] = useState<Map<string, number>>(() => new Map(initialPos?.heights))
  const [viewportHeight, setViewportHeight] = useState(0)
  const [scrolledUp, setScrolledUp] = useState(() => (initialPos ? !initialPos.stick : false))
  const [scrollSnapshot, setScrollSnapshot] = useState<ScrollSnapshot>(() => ({
    scrollTop: initialPos?.scrollTop ?? 0,
    topKey: null,
    anchor: initialPos?.anchorKey
      ? { key: initialPos.anchorKey, offset: initialPos.anchorOffset }
      : null,
    listOffsetTop: 0
  }))
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<readonly string[]>([])

  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(initialPos ? initialPos.stick : true)
  const anchorRef = useRef<ScrollAnchor | null>(
    initialPos?.anchorKey ? { key: initialPos.anchorKey, offset: initialPos.anchorOffset } : null
  )
  const restoredRef = useRef(false)
  const prevTopKeyRef = useRef<string | null>(null)
  const lastScrollTopRef = useRef(initialPos?.scrollTop ?? 0)
  const scrollingToBottomRef = useRef(false)
  const heightsRef = useRef<Map<string, number>>(heights)
  const rowObserverRef = useRef<ResizeObserver | null>(null)
  const rowElementsRef = useRef<Map<string, HTMLDivElement>>(new Map())

  const [project] = useState(createTranscriptProjector)
  const [computeMetrics] = useState(createVirtualMetricsCalculator)
  const activePlanAsk = asks.find((a) => a.tool === 'ExitPlanMode')
  const plans = useMemo(() => planRevisions(items, activePlanAsk), [items, activePlanAsk])
  const openAskIds = useMemo(() => new Set(asks.map((a) => a.id)), [asks])
  const projected = useMemo(() => project(items, openAskIds), [project, items, openAskIds])
  const artifacts = useTurnJobArtifacts({
    scope: props.artifactScope,
    items,
    versions: props.versions,
    lane: props.lane,
    otherLanes: props.otherLanes,
    canRewind: !!props.onRewindMessage
  })
  // kept here, not in the rows: a row scrolled out of the virtual window unmounts
  const [open, setOpen] = useState<ReadonlySet<string>>(initialPos?.open ?? new Set())
  const asking = asks.length > 0
  const view = useMemo(
    () => activityRows(projected.rows, { working, compacting, asking, startedAt, open }),
    [projected.rows, working, compacting, asking, startedAt, open]
  )
  const metrics = useMemo(
    () => computeMetrics(view.rows, heights),
    [computeMetrics, view.rows, heights]
  )

  const editingId = editingMessage?.id
  const activeCodexPlanId = plans.activeCodexPlanId
  const pinnedKeys = useMemo(() => {
    const pinned = new Set<string>()
    if (focusedKey) pinned.add(focusedKey)
    if (editingId) pinned.add(editingId)
    if (activeCodexPlanId) pinned.add(activeCodexPlanId)
    for (const k of selectedKeys) pinned.add(k)
    return pinned
  }, [focusedKey, editingId, activeCodexPlanId, selectedKeys])

  const effectiveViewport = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT
  const firstRowKey = view.rows[0]?.key ?? null
  const prependedTarget =
    scrolledUp &&
    scrollSnapshot.anchor &&
    firstRowKey !== null &&
    scrollSnapshot.topKey !== null &&
    firstRowKey !== scrollSnapshot.topKey
      ? computePrependScrollTop(
          scrollSnapshot.anchor,
          metrics,
          view.indexByKey,
          scrollSnapshot.listOffsetTop
        )
      : null

  const effectiveScrollTop = !scrolledUp
    ? Math.max(0, metrics.totalHeight - effectiveViewport)
    : (prependedTarget ?? scrollSnapshot.scrollTop)

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow({
        rows: view.rows,
        metrics,
        scrollTop: effectiveScrollTop,
        viewportHeight: effectiveViewport,
        pinnedKeys,
        indexByKey: view.indexByKey
      }),
    [view.rows, view.indexByKey, metrics, effectiveScrollTop, effectiveViewport, pinnedKeys]
  )

  // Keep latest rows/metrics mirrored in refs for ResizeObserver and unmount cleanup.
  const viewRef = useRef(view)
  const metricsRef = useRef(metrics)
  const positionKeyRef = useRef(positionKey)
  const openRef = useRef(open)
  useLayoutEffect(() => {
    viewRef.current = view
    metricsRef.current = metrics
    heightsRef.current = heights
    positionKeyRef.current = positionKey
    openRef.current = open
  }, [view, metrics, heights, positionKey, open])

  // Restore saved reading position on mount, anchor scroll on history prepend, or follow bottom.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return
    const listOffsetTop = measureListOffsetTop(box, listRef.current)

    if (!restoredRef.current) {
      restoredRef.current = true
      prevTopKeyRef.current = firstRowKey
      if (stickRef.current) {
        box.scrollTop = box.scrollHeight
        lastScrollTopRef.current = box.scrollTop
      } else if (initialPos) {
        const restored =
          computePrependScrollTop(anchorRef.current, metrics, view.indexByKey, listOffsetTop) ??
          initialPos.scrollTop
        box.scrollTop = restored
        lastScrollTopRef.current = box.scrollTop
      }
      return
    }

    const prevTopKey = prevTopKeyRef.current
    prevTopKeyRef.current = firstRowKey
    const shiftedIndex =
      prevTopKey !== null && firstRowKey !== null && prevTopKey !== firstRowKey
        ? view.indexByKey.get(prevTopKey)
        : undefined

    if (stickRef.current) {
      box.scrollTop = box.scrollHeight
      lastScrollTopRef.current = box.scrollTop
      return
    }

    if (shiftedIndex !== undefined && shiftedIndex > 0) {
      const anchor = anchorRef.current ?? {
        key: prevTopKey!,
        offset: listOffsetTop - box.scrollTop
      }
      const nextScrollTop = computePrependScrollTop(anchor, metrics, view.indexByKey, listOffsetTop)
      if (nextScrollTop !== null) {
        box.scrollTop = nextScrollTop
        lastScrollTopRef.current = box.scrollTop
      }
    }
  }, [firstRowKey, view.rows.length, view.indexByKey, metrics, asks, working, children, initialPos])

  // Observe scroll viewport height, content height (rows, asks, alerts), and mounted virtual rows.
  useEffect(() => {
    const box = boxRef.current
    if (!box || typeof ResizeObserver === 'undefined') return

    // nothing is left below, and a list that only got shorter sends no scroll event
    // (a panel hidden behind another one measures 0)
    const stickAtEnd = (el: HTMLElement): void => {
      if (!el.clientHeight || stickRef.current) return
      if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) return
      stickRef.current = true
      setScrolledUp(false)
    }
    const syncViewport = (): void => {
      stickAtEnd(box)
      const next = Math.round(box.clientHeight)
      if (next > 0) setViewportHeight((prev) => (prev === next ? prev : next))
      if (stickRef.current) {
        box.scrollTop = box.scrollHeight
        lastScrollTopRef.current = box.scrollTop
      }
    }
    syncViewport()

    const chromeObserver = new ResizeObserver(() => {
      syncViewport()
    })
    chromeObserver.observe(box)
    if (contentRef.current) chromeObserver.observe(contentRef.current)

    const rowObserver = new ResizeObserver((entries) => {
      const curBox = boxRef.current
      if (!curBox) return
      const curView = viewRef.current
      const curMetrics = metricsRef.current
      const curHeights = heightsRef.current
      const listOffsetTop = measureListOffsetTop(curBox, listRef.current)
      let nextHeights: Map<string, number> | null = null
      let scrollAdjust = 0

      for (const entry of entries) {
        const el = entry.target as HTMLElement
        const key = el.dataset.rowKey
        if (!key) continue
        const measured = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        if (measured <= 0) continue
        const prev = curHeights.get(key)
        const idx = curView.indexByKey.get(key)
        const oldHeight = prev ?? (idx !== undefined ? curView.rows[idx].estimate : measured)

        if (prev === undefined || Math.abs(measured - prev) >= 0.5) {
          if (idx !== undefined) {
            const rowTop = listOffsetTop + curMetrics.offsets[idx]
            const delta = computeResizeScrollDelta({
              rowTop,
              oldHeight,
              newHeight: measured,
              scrollTop: curBox.scrollTop,
              stick: stickRef.current
            })
            if (delta) scrollAdjust += delta
          }
          if (!nextHeights) nextHeights = new Map(curHeights)
          nextHeights.set(key, measured)
        }
      }

      if (stickRef.current) {
        curBox.scrollTop = curBox.scrollHeight
        lastScrollTopRef.current = curBox.scrollTop
      } else if (scrollAdjust !== 0) {
        const adjusted = Math.max(0, curBox.scrollTop + scrollAdjust)
        curBox.scrollTop = adjusted
        lastScrollTopRef.current = adjusted
      }

      stickAtEnd(curBox)
      if (nextHeights) {
        heightsRef.current = nextHeights
        setHeights(nextHeights)
      }
    })
    rowObserverRef.current = rowObserver
    for (const el of rowElementsRef.current.values()) rowObserver.observe(el)

    return () => {
      chromeObserver.disconnect()
      rowObserver.disconnect()
      rowObserverRef.current = null
    }
  }, [])

  // Preserve rows intersecting active DOM text selection while virtualized.
  useEffect(() => {
    if (!virtualWindow.virtualized || typeof document === 'undefined') return
    const onSelectionChange = (): void => {
      const next = collectSelectedRowKeys(boxRef.current)
      setSelectedKeys((prev) => (sameKeys(prev, next) ? prev : next))
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [virtualWindow.virtualized])

  // Save reading position on unmount so switching threads/lanes restores where the user left off.
  useEffect(() => {
    return () => {
      const key = positionKeyRef.current
      if (!key) return
      saveReadingPosition(key, {
        stick: stickRef.current,
        scrollTop: lastScrollTopRef.current,
        anchorKey: stickRef.current ? null : (anchorRef.current?.key ?? null),
        anchorOffset: stickRef.current ? 0 : (anchorRef.current?.offset ?? 0),
        heights: heightsRef.current,
        open: openRef.current
      })
    }
  }, [])

  // fetched when a turn starts, so a permission ask's diff is at its full height when the effect above
  // scrolls to it
  useEffect(() => {
    if (working) void loadDiffView()
  }, [working])

  const registerRow = useCallback((key: string, el: HTMLDivElement | null) => {
    const map = rowElementsRef.current
    const prev = map.get(key)
    if (prev && prev !== el) {
      rowObserverRef.current?.unobserve(prev)
      map.delete(key)
    }
    if (el) {
      el.dataset.rowKey = key
      map.set(key, el)
      rowObserverRef.current?.observe(el)
    }
  }, [])

  const scrollToBottom = (): void => {
    const el = boxRef.current
    if (!el) return
    stickRef.current = true
    scrollingToBottomRef.current = true
    anchorRef.current = null
    setScrolledUp(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  /** Follows the end of the conversation, or stays at the current place in it. */
  const setFollowing = (el: HTMLDivElement, stick: boolean): void => {
    const curTop = el.scrollTop
    stickRef.current = stick
    setScrolledUp(!stick)

    const listOffsetTop = measureListOffsetTop(el, listRef.current)
    const anchor = stick ? null : captureAnchor(view.rows, metrics, curTop, listOffsetTop)
    anchorRef.current = anchor

    setScrollSnapshot({
      scrollTop: curTop,
      topKey: firstRowKey,
      anchor,
      listOffsetTop
    })

    if (positionKey) {
      saveReadingPosition(positionKey, {
        stick,
        scrollTop: curTop,
        anchorKey: anchor?.key ?? null,
        anchorOffset: anchor?.offset ?? 0,
        heights: heightsRef.current,
        open
      })
    }
  }

  const toggle = (key: string, active: boolean): void => {
    const box = boxRef.current
    // what opens in a finished turn is there to be read: the end must not pull it out of view
    if (box && !active && !open.has(key)) {
      scrollingToBottomRef.current = false
      setFollowing(box, false)
    }
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const handleScroll = (el: HTMLDivElement): void => {
    // a panel hidden right after a scroll measures 0, which would read as the bottom
    if (!el.clientHeight) return
    const curTop = el.scrollTop
    const scrollingUp = curTop < lastScrollTopRef.current - 2
    lastScrollTopRef.current = curTop
    const nearBottom = el.scrollHeight - curTop - el.clientHeight < NEAR_BOTTOM_PX

    if (scrollingToBottomRef.current) {
      if (nearBottom) {
        scrollingToBottomRef.current = false
      } else if (scrollingUp) {
        scrollingToBottomRef.current = false
      } else {
        return
      }
    }

    setFollowing(el, nearBottom)

    if (
      !nearBottom &&
      curTop < LOAD_OLDER_THRESHOLD_PX &&
      hasOlderHistory &&
      !loadingOlderHistory &&
      onLoadOlderHistory
    ) {
      onLoadOlderHistory()
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== boxRef.current) return
    const el = boxRef.current
    if (!el) return
    if (e.key === 'Home') {
      e.preventDefault()
      stickRef.current = false
      scrollingToBottomRef.current = false
      setScrolledUp(true)
      el.scrollTop = 0
      if (hasOlderHistory && !loadingOlderHistory && onLoadOlderHistory) onLoadOlderHistory()
    } else if (e.key === 'End') {
      e.preventDefault()
      stickRef.current = true
      scrollingToBottomRef.current = false
      anchorRef.current = null
      setScrolledUp(false)
      el.scrollTop = el.scrollHeight
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const step = Math.max(120, Math.round(el.clientHeight * 0.85))
      const next = e.key === 'PageUp' ? Math.max(0, el.scrollTop - step) : el.scrollTop + step
      el.scrollTop = next
    }
  }

  const renderCtx: RenderContext = {
    ...props,
    childrenByParent: projected.childrenByParent,
    planById: plans.byId,
    activeCodexPlanId: plans.activeCodexPlanId,
    openAskIds,
    artifacts,
    open,
    toggle
  }

  const hasPendingAsks = asking
  const jumpLabel = asks.some((a) => a.kind === 'question')
    ? 'Questions for you'
    : hasPendingAsks
      ? asks.length === 1
        ? 'Approval needed'
        : `${asks.length} approvals needed`
      : 'Latest messages'

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col overflow-hidden', className)}>
      <div
        ref={boxRef}
        role="log"
        aria-label="Conversation"
        tabIndex={0}
        onScroll={(e) => handleScroll(e.currentTarget)}
        onKeyDown={handleKeyDown}
        className="focus-ring min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        <div
          ref={contentRef}
          className="mx-auto flex min-h-full max-w-[68ch] min-w-0 flex-col gap-3 px-3.5 pt-4 pb-3 wrap-anywhere"
        >
          {(hasOlderHistory || loadingOlderHistory) && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loadingOlderHistory || !onLoadOlderHistory}
                onClick={onLoadOlderHistory}
                className="h-(--density-control-sm) gap-1.5 text-xs text-fg-secondary"
              >
                {loadingOlderHistory ? (
                  <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />
                ) : (
                  <ArrowUp aria-hidden className="size-3.5" />
                )}
                {loadingOlderHistory ? 'Loading earlier messages…' : 'Load earlier messages'}
              </Button>
            </div>
          )}
          {!items.length && !asks.length && !working && empty}
          {virtualWindow.segments.length > 0 && (
            <div ref={listRef} className="flex min-w-0 flex-col">
              {virtualWindow.segments.map((seg) => (
                <div
                  key={seg.row.key}
                  ref={(el) => registerRow(seg.row.key, el)}
                  data-row-key={seg.row.key}
                  data-row-index={seg.index}
                  style={seg.spacerBefore > 0 ? { marginTop: seg.spacerBefore } : undefined}
                  onFocus={() => setFocusedKey(seg.row.key)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setFocusedKey((prev) => (prev === seg.row.key ? null : prev))
                    }
                  }}
                  className="min-w-0"
                >
                  <Row row={seg.row} active={seg.index >= view.activeFrom} ctx={renderCtx} />
                </div>
              ))}
              {virtualWindow.spacerAfter > 0 && (
                <div
                  aria-hidden
                  className="shrink-0"
                  style={{ height: virtualWindow.spacerAfter }}
                />
              )}
            </div>
          )}
          <div className="flex min-w-0 flex-col gap-3 empty:hidden">
            {asks.map((a) => (
              <Ask
                key={a.id}
                ask={a}
                planMeta={a.tool === 'ExitPlanMode' ? plans.activeAsk : undefined}
                {...props}
              />
            ))}
            {children}
          </div>
        </div>
      </div>
      {scrolledUp && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label={`Scroll to ${jumpLabel.toLowerCase()}`}
          className={cn(
            'focus-ring absolute bottom-3 left-1/2 z-sticky inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border bg-surface-overlay px-3 py-1 text-xs font-medium shadow-md transition-colors duration-fast ease-standard can-hover:bg-surface-hover',
            hasPendingAsks
              ? 'border-warning-subtle-border text-warning-text'
              : 'border-border-default text-fg-secondary can-hover:text-fg'
          )}
        >
          {(working || hasPendingAsks) && <span aria-hidden className="working-dot" />}
          <ArrowDown aria-hidden className="size-3.5" />
          {jumpLabel}
        </button>
      )}
    </div>
  )
}

type RenderContext = TranscriptProps & {
  childrenByParent: ReadonlyMap<string, readonly Item[]>
  planById: Map<string, PlanRevisionInfo>
  activeCodexPlanId: string | null
  openAskIds: Set<string>
  artifacts: Map<string, TurnJobArtifact> | null
  open: ReadonlySet<string>
  toggle: (key: string, active: boolean) => void
}

/** A row's own fold. Streamed texts share a `live:` id, so the time tells one from the next. */
const foldOf = (ctx: RenderContext, item: Item, active: boolean): Fold => {
  const key = item.id.startsWith('live:') ? `${item.id}@${item.timestamp}` : item.id
  return { open: ctx.open.has(key), onToggle: () => ctx.toggle(key, active) }
}

/** `active`: the row belongs to the running turn, so a call without a result still runs. */
type RowProps = { active: boolean; ctx: RenderContext }

function Row({ row, active, ctx }: RowProps & { row: ActivityRow }): ReactElement | null {
  switch (row.type) {
    case 'working':
      return <WorkingLine since={row.since} compacting={ctx.compacting} />
    case 'thinking':
      return <ThinkingRow label={row.label} />
    case 'fold':
      return (
        <TurnFold label={row.label} open={row.open} onToggle={() => ctx.toggle(row.key, active)} />
      )
    case 'steps':
      return <Steps steps={row.steps} id={row.key} live={row.live} active={active} ctx={ctx} />
    case 'item':
      return <RowItem item={row.item} footer={row.footer} active={active} ctx={ctx} />
  }
}

function Images({ steps, ctx }: { steps: readonly Step[]; ctx: RenderContext }): ReactNode {
  const { fileUrl } = ctx
  if (!fileUrl) return null
  return <ViewedImages images={viewedImages(steps).map((path) => ({ path, url: fileUrl(path) }))} />
}

function Steps({
  steps,
  id,
  live = false,
  active,
  ctx
}: RowProps & { steps: readonly Step[]; id: string; live?: boolean }): ReactElement {
  return (
    <StepGroup
      steps={steps}
      live={live}
      open={ctx.open.has(id)}
      onToggle={() => ctx.toggle(id, active)}
      images={<Images steps={steps} ctx={ctx} />}
    >
      {steps.map((step) => (
        <StepItem key={step.id} step={step} active={active} ctx={ctx} />
      ))}
    </StepGroup>
  )
}

function StepItem({ step, active, ctx }: RowProps & { step: Step }): ReactElement {
  if (step.kind === 'tool') return <ToolItem t={step} active={active} ctx={ctx} />
  return (
    <ThoughtRow
      text={step.text}
      live={step.live}
      timestamp={step.timestamp}
      fold={foldOf(ctx, step, active)}
    >
      <Prose variant="chat" streaming={step.live}>
        {step.text}
      </Prose>
    </ThoughtRow>
  )
}

function NestedItems({ parentId, active, ctx }: RowProps & { parentId: string }): ReactNode {
  return groupSteps(ctx.childrenByParent.get(parentId) ?? []).map((g) =>
    Array.isArray(g) ? (
      <Steps key={g[0].id} id={`steps:${g[0].id}`} steps={g} active={active} ctx={ctx} />
    ) : (
      <RowItem key={g.id} item={g} active={active} ctx={ctx} />
    )
  )
}

function RowItem({
  item: i,
  footer = false,
  active,
  ctx
}: RowProps & { item: Item; footer?: boolean }): ReactElement | null {
  const {
    fileUrl,
    onImplementPlan,
    onRevisePlan,
    onEditMessage,
    onForkMessage,
    onRewindMessage,
    editingMessage,
    messageActionsDisabled,
    working,
    planById,
    activeCodexPlanId,
    openAskIds
  } = ctx

  if (i.kind === 'user')
    return (
      <MessageBubble
        timestamp={i.timestamp}
        steer={i.steer}
        attachments={i.attachments?.map((path): Attachment => ({ path, url: fileUrl?.(path) }))}
        onEdit={i.point && onEditMessage ? () => onEditMessage(i) : undefined}
        onFork={i.point && onForkMessage ? () => onForkMessage(i) : undefined}
        onRewind={i.point && onRewindMessage ? () => onRewindMessage(i) : undefined}
        actionsDisabled={messageActionsDisabled ?? working}
        editing={editingMessage?.id === i.id ? editingMessage : undefined}
      >
        {i.text}
      </MessageBubble>
    )
  if (isStop(i)) return <SystemNote kind="stopped">You stopped this response</SystemNote>
  if (isCompaction(i)) return <SystemNote kind="compacted">Context compacted</SystemNote>
  if (i.kind === 'note') return <SystemNote kind={i.error ? 'error' : 'info'}>{i.text}</SystemNote>
  if (i.kind === 'text' && i.plan && !i.live) {
    const meta = planById.get(i.id)
    const ready = i.id === activeCodexPlanId && !working && !!onImplementPlan
    return (
      <PlanCard
        owner={ctx.owner}
        planId={i.id}
        plan={i.text}
        revision={meta?.revision}
        previousPlan={meta?.previousPlan}
        renderDiff={renderPlanDiff}
        approveLabel="Implement plan"
        onApprove={ready ? onImplementPlan : undefined}
        onRevise={ready ? onRevisePlan : undefined}
      />
    )
  }
  if (i.kind === 'text' && !i.thought)
    return (
      <AssistantMessage
        streaming={i.live}
        timestamp={i.timestamp}
        footer={footer}
        fileUrl={fileUrl && ((path) => fileUrl(path, i.timestamp))}
        onOpenRenders={ctx.onOpenRenders}
      >
        {i.text}
      </AssistantMessage>
    )
  if (i.kind === 'tool' && (i.name === 'ExitPlanMode' || i.name === 'AskUserQuestion'))
    if (openAskIds.has(i.id)) return null
  const renders = shownRenders(i)
  if (renders.length && fileUrl)
    return (
      <ShownRenders
        images={renders.map((path) => ({ path, url: fileUrl(path, i.timestamp) }))}
        onOpen={(path) => ctx.onOpenRenders?.(renders, path)}
      />
    )
  return (
    <>
      <StepItem step={i} active={active} ctx={ctx} />
      <Images steps={[i]} ctx={ctx} />
    </>
  )
}

/** An Edit's or Write's change as a diff; null for any other tool. */
function change(tool: string, input: Record<string, unknown>): ReactElement | null {
  const label =
    String(input.file_path ?? '')
      .split(/[\\/]/)
      .pop() || tool
  if (tool === 'Edit')
    return (
      <DiffView
        label={label}
        before={String(input.old_string ?? '')}
        after={String(input.new_string ?? '')}
      />
    )
  if (tool === 'Write')
    return <DiffView label={label} before="" after={String(input.content ?? '')} />
  return null
}

function JobToolItem({
  t,
  active,
  artifact,
  targetPatchline,
  engine = false,
  onShowFile,
  onCompareFile,
  onReviewFile,
  onRewindMessage,
  messageActionsDisabled,
  working,
  lintProblems = sum,
  fold,
  result
}: TranscriptProps & {
  t: Tool
  active: boolean
  artifact?: TurnJobArtifact
  fold: Fold
  result: ReactNode
}): ReactElement {
  const s = jobSummary(t.events ?? [])
  const diff = useTurnArtifactDiff(artifact, targetPatchline, engine)
  const rewindAction =
    artifact?.rewindPoint && artifact.userItem && onRewindMessage
      ? () => onRewindMessage(artifact.userItem!)
      : undefined
  const rewindDisabled = messageActionsDisabled ?? working

  if (artifact && artifact.afterPath && artifact.afterName && artifact.afterStatus !== 'none') {
    const afterPath = artifact.afterPath
    const beforePath = artifact.beforePath
    return (
      <JobCard
        command={String(t.input.command ?? '')}
        status={toolStatus(t, active)}
        seconds={s.done?.seconds}
        stoppedAt={s.stage?.name}
        lintProblems={s.lint && lintProblems(s.lint.counts)}
        artifact={{
          afterName: artifact.afterName,
          afterStatus: artifact.afterStatus,
          beforeName: artifact.beforeName ?? undefined,
          beforeStatus: artifact.beforeStatus === 'none' ? undefined : artifact.beforeStatus,
          onOpenAfter:
            artifact.canView3d && onShowFile ? () => onShowFile(afterPath, false) : undefined,
          onOpenBefore:
            artifact.beforeVersion && beforePath && onShowFile
              ? () => onShowFile(beforePath, false)
              : undefined
        }}
        diff={diff}
        onShow={artifact.canView3d && onShowFile ? () => onShowFile(afterPath, false) : undefined}
        onCompare={
          artifact.comparePair && onCompareFile
            ? () => onCompareFile(artifact.comparePair!.base, artifact.comparePair!.target)
            : undefined
        }
        onReview={artifact.canReview && onReviewFile ? () => onReviewFile(afterPath) : undefined}
        onSheet={s.sheet && onShowFile ? () => onShowFile(s.sheet!.path, true) : undefined}
        onRewind={rewindAction}
        rewindDisabled={rewindDisabled}
        fold={fold}
      >
        {result}
      </JobCard>
    )
  }

  return (
    <JobCard
      command={String(t.input.command ?? '')}
      status={toolStatus(t, active)}
      seconds={s.done?.seconds}
      stoppedAt={s.stage?.name}
      lintProblems={s.lint && lintProblems(s.lint.counts)}
      wrote={s.wrote?.path}
      onShow={s.wrote && onShowFile ? () => onShowFile(s.wrote!.path, false) : undefined}
      onSheet={s.sheet && onShowFile ? () => onShowFile(s.sheet!.path, true) : undefined}
      onRewind={rewindAction}
      rewindDisabled={rewindDisabled}
      fold={fold}
    >
      {result}
    </JobCard>
  )
}

function ToolItem({ t, active, ctx }: RowProps & { t: Tool }): ReactElement {
  const status = toolStatus(t, active)
  const fold = foldOf(ctx, t, active)
  const row = { name: t.name, input: t.input, status, timestamp: t.timestamp, fold }
  const result = t.result !== undefined && (
    <ToolResult
      text={t.result}
      error={t.error}
      output={t.output}
      onLoadOutput={ctx.onLoadToolOutput}
      onCopyOutput={ctx.onCopyToolOutput}
      onExportOutput={ctx.onExportToolOutput}
      exportName={toolExportName(t.name, t.input)}
    />
  )
  if (isJobTool(t))
    return (
      <JobToolItem
        {...ctx}
        t={t}
        active={active}
        artifact={ctx.artifacts?.get(t.id)}
        fold={fold}
        result={result}
      />
    )
  if (SUBAGENT.has(t.name))
    return (
      <SubagentRow
        type={String(t.input.subagent_type ?? 'Subagent')}
        description={String(t.input.description ?? '')}
        status={status}
        timestamp={t.timestamp}
        fold={fold}
      >
        <NestedItems parentId={t.id} active={active} ctx={ctx} />
        {(t.error || !endsWithReply(ctx.childrenByParent.get(t.id) ?? [])) && result}
      </SubagentRow>
    )
  if (t.name === 'ExitPlanMode' && typeof t.input.plan === 'string' && t.input.plan) {
    const meta = ctx.planById.get(t.id)
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <PlanCard
          owner={ctx.owner}
          planId={t.id}
          plan={t.input.plan}
          revision={meta?.revision}
          previousPlan={meta?.previousPlan}
          renderDiff={renderPlanDiff}
        />
        {t.error && result}
      </div>
    )
  }
  if (toolKind(t.name) === 'question' && (!t.error || t.name === 'AskUserQuestion')) {
    const answers = questionAnswers(t)
    if (answers.length) return <QuestionSummary answers={answers} />
  }
  if (t.name === 'TodoWrite' && Array.isArray(t.input.todos))
    return (
      <ToolCallRow {...row}>
        <TaskList todos={t.input.todos} />
      </ToolCallRow>
    )
  if (toolKind(t.name) === 'command')
    return (
      <ToolCallRow {...row}>
        <CommandPreview>{String(t.input.command ?? '')}</CommandPreview>
        {result}
      </ToolCallRow>
    )
  return (
    <ToolCallRow {...row}>
      {change(t.name, t.input) ?? <ToolResult text={JSON.stringify(t.input, null, 2)} />}
      {result}
    </ToolCallRow>
  )
}

const TASK_ICON: Record<string, typeof Check> = { completed: Check, in_progress: LoaderCircle }

function TaskList({ todos }: { todos: readonly unknown[] }): ReactElement {
  const tasks = todos.filter(
    (t): t is { content: string; status?: string } =>
      !!t && typeof t === 'object' && typeof (t as { content?: unknown }).content === 'string'
  )
  return (
    <ul className="flex flex-col gap-1 text-sm text-fg-secondary">
      {tasks.map(({ content, status = 'pending' }, n) => {
        const Icon = TASK_ICON[status] ?? Circle
        return (
          <li key={n} className="flex items-start gap-1.5 wrap-anywhere">
            <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />
            <span className={cn(status === 'completed' && 'text-fg-muted')}>{content}</span>
            <span className="sr-only">{status.replace('_', ' ')}</span>
          </li>
        )
      })}
    </ul>
  )
}

function Ask({
  ask,
  planMeta,
  owner,
  onPermit,
  onSwitchToAuto,
  planMode
}: TranscriptProps & { ask: PermissionAsk; planMeta?: PlanRevisionInfo }): ReactElement {
  const permit = (
    decision: Permit['decision'],
    extra?: Omit<Permit, 'id' | 'decision'>
  ): PlanResult => onPermit({ id: ask.id, decision, ...extra })
  if (ask.kind === 'question' || (ask.questions && ask.questions.length > 0))
    return (
      <QuestionCard
        draftKey={ask.id}
        questions={ask.questions ?? []}
        onSubmit={(answers, annotations) => permit('allow', { answers, annotations })}
        onSkip={() => permit('deny')}
      />
    )
  if (ask.tool === 'ExitPlanMode')
    return (
      <PlanCard
        owner={owner}
        planId={ask.id}
        plan={String(ask.input.plan ?? '')}
        revision={planMeta?.revision}
        previousPlan={planMeta?.previousPlan}
        renderDiff={renderPlanDiff}
        onApprove={(editedPlan) => permit('allow', { mode: planMode, editedPlan })}
        onRevise={(feedback) => permit('deny', { feedback })}
        onKeepPlanning={() => permit('deny')}
      />
    )
  return (
    <PermissionCard
      tool={name(ask.tool)}
      title={ask.title ?? undefined}
      subagent={!!ask.agent}
      rule={ask.rule ?? undefined}
      guard={ask.guard ?? undefined}
      canSwitchToAuto={!!onSwitchToAuto}
      onDecide={(d) => {
        if (d === 'allow-auto') {
          permit('allow')
          onSwitchToAuto?.()
        } else permit(d)
      }}
    >
      {change(ask.tool, ask.input) ?? (
        <CommandPreview>
          {ask.tool === 'Bash'
            ? String(ask.input.command ?? '')
            : JSON.stringify(ask.input, null, 2)}
        </CommandPreview>
      )}
    </PermissionCard>
  )
}
