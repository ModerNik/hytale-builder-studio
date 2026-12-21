import type {
  AgentState,
  BuildSummary,
  Job,
  PermissionAsk,
  RuntimeAction,
  RuntimeState
} from '@shared/api'
import { DRAFT_STAGES, stageProgress } from '@/shared/ui/status/stages'
import type { JobState } from '@/shared/ui/status/state'
import type { Draft } from '@/entities/review/model/review'
import type { RuntimeActivityState } from '@/entities/availability/model/runtime'
import type { Section } from '@/entities/availability/model/setupIssues'
import type { RenderExportItem } from '@/features/render-studio/model/exports'
import type { Item } from '@/features/agent-chat/model/transcript'

const JOB_PART_LABEL: Record<Job['spec']['part'], string> = {
  proto: 'Draft generation',
  check: 'Build check',
  full: 'Full build',
  dump: 'Layer export'
}

const RUNTIME_LABELS: Record<RuntimeAction, string> = {
  engine: 'Build engine',
  browser: 'Preview browser',
  git: 'Git',
  rollback: 'Restore previous runtime'
}

export type ActivityKind =
  'approval' | 'job' | 'agent' | 'variant' | 'render' | 'review' | 'runtime'

export type ActivityStatus = Exclude<JobState, 'idle'>

export type ActivityFilter = 'all' | 'active' | 'issues'

export type ActivityTarget =
  | { kind: 'workspace'; build: string; openActivity?: boolean }
  | { kind: 'chat'; build: string | null; threadId: string }
  | { kind: 'variants'; build: string; lane?: string }
  | { kind: 'review'; build: string }
  | { kind: 'render'; build: string; versionPath?: string | null; outputPath?: string }
  | { kind: 'settings'; section: Section }

export interface ActivityProgress {
  /** 0..1 when determinate; omitted for indeterminate running states. */
  fraction?: number
  label?: string
}

export interface ActivityItem {
  id: string
  kind: ActivityKind
  status: ActivityStatus
  title: string
  subtitle?: string
  build: string | null
  buildLabel?: string
  startedAt?: number
  endedAt?: number
  progress?: ActivityProgress
  error?: string
  approvalCount?: number
  canCancel: boolean
  cancelLabel?: string
  canRetry?: boolean
  actionLabel?: string
  target: ActivityTarget
  dismissible: boolean
  meta?: {
    jobId?: number
    jobPart?: Job['spec']['part']
    threadId?: string
    lane?: string
    exportId?: string
    requestId?: string
    runtimeAction?: RuntimeAction
  }
}

export interface ActivitySummary {
  items: ActivityItem[]
  runningCount: number
  approvalCount: number
  failedCount: number
  recentCount: number
  hasDismissible: boolean
}

export interface ThreadActivitySource {
  id: string
  build: string
  title: string | null
  sending?: boolean
  runStartedAt?: number
  runEndedAt?: number
  lastOutcome?: 'done' | 'failed' | 'canceled'
  items: readonly Item[]
  asks: readonly PermissionAsk[]
  state: AgentState
}

export interface LaneActivitySource {
  items: readonly Item[]
  asks: readonly PermissionAsk[]
  state: AgentState | null
  startedAt?: number
  endedAt?: number
  lastOutcome?: 'done' | 'failed' | 'canceled'
}

export interface ActivitySourcesInput {
  jobs: readonly Job[]
  threads: Record<string, ThreadActivitySource>
  variants: {
    build: string | null
    lanes: Record<string, LaneActivitySource>
    round?: { part: string; brief: string; tries?: Record<string, string> }
  }
  renderExports: readonly RenderExportItem[]
  reviews: Record<string, Pick<Draft, 'requestId' | 'requestedAt' | 'question'>>
  runtime: RuntimeActivityState
  builds: readonly Pick<BuildSummary, 'name' | 'displayName'>[]
  currentBuild: string | null
  dismissed?: Readonly<Record<string, true>>
}

const MAX_RECENT_JOBS = 12

const isAgentBusy = (s: AgentState | null | undefined): boolean =>
  !!s && (s.status === 'running' || s.status === 'starting')

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function runtimeProgress(state: RuntimeState): ActivityProgress | undefined {
  if (!state.busy) return undefined
  const stage = state.stage ? state.stage.charAt(0).toUpperCase() + state.stage.slice(1) : 'Working'
  if (state.total && state.total > 0 && state.received !== undefined) {
    const fraction = Math.max(0, Math.min(1, state.received / state.total))
    return {
      fraction,
      label: `${stage} · ${formatBytes(state.received)} / ${formatBytes(state.total)}`
    }
  }
  return { label: `${stage}…` }
}

function threadLabel(thread: ThreadActivitySource): string {
  if (thread.title?.trim()) return thread.title.trim()
  for (const item of thread.items) {
    if (item.kind === 'user' && item.text.trim()) {
      const firstLine = item.text.trim().split(/\r?\n/)[0] ?? ''
      return firstLine.length > 48 ? `${firstLine.slice(0, 47)}…` : firstLine
    }
  }
  return 'Agent session'
}

function runningToolSubtitle(items: readonly Item[], starting: boolean): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'tool' && item.result === undefined) {
      return `Running ${item.name}…`
    }
  }
  return starting ? 'Starting session…' : 'Working…'
}

function askSubtitle(asks: readonly PermissionAsk[]): string {
  if (asks.length === 1) {
    const first = asks[0]
    if (first.kind === 'plan') return 'Plan ready for review'
    if (first.kind === 'question') return first.title || 'Question waiting for your answer'
    return first.title || `Approve ${first.tool}`
  }
  return `${asks.length} approvals waiting`
}

function jobFailureSummary(job: Job): string {
  for (let i = job.log.length - 1; i >= 0; i--) {
    const line = job.log[i]?.trim()
    if (!line) continue
    if (/error|exception|failed|traceback|cannot|missing/i.test(line)) {
      return line.length > 140 ? `${line.slice(0, 139)}…` : line
    }
  }
  for (let i = job.log.length - 1; i >= 0; i--) {
    const line = job.log[i]?.trim()
    if (line) return line.length > 140 ? `${line.slice(0, 139)}…` : line
  }
  if (job.code !== undefined && job.code !== null && job.code !== 0) {
    return `Exited with code ${job.code}. Open activity log for details.`
  }
  return 'Open activity log in the build to see what happened.'
}

function statusRank(status: ActivityStatus): number {
  switch (status) {
    case 'awaiting-approval':
      return 0
    case 'running':
      return 1
    case 'queued':
      return 2
    case 'failed':
      return 3
    case 'canceled':
      return 4
    case 'done':
      return 5
  }
}

export function isActiveStatus(status: ActivityStatus): boolean {
  return status === 'running' || status === 'queued' || status === 'awaiting-approval'
}

export function isIssueStatus(status: ActivityStatus): boolean {
  return status === 'awaiting-approval' || status === 'failed'
}

export function filterActivities(
  items: readonly ActivityItem[],
  filter: ActivityFilter
): ActivityItem[] {
  if (filter === 'active') return items.filter((item) => isActiveStatus(item.status))
  if (filter === 'issues') return items.filter((item) => isIssueStatus(item.status))
  return [...items]
}

/**
 * Pure aggregator over all seven activity owning stores:
 * build jobs, agent sessions, variant lanes, render exports, approvals, reviews, and runtime setup.
 */
export function collectActivities(input: ActivitySourcesInput): ActivitySummary {
  const dismissed = input.dismissed ?? {}
  const buildNames = new Map<string, string>()
  for (const b of input.builds) buildNames.set(b.name, b.displayName || b.name)
  const labelFor = (build: string | null): string | undefined =>
    build ? (buildNames.get(build) ?? build) : undefined

  const items: ActivityItem[] = []
  let approvalCount = 0

  // 1. Build jobs
  let recentJobsKept = 0
  for (const job of input.jobs) {
    const running = job.state === 'running'
    const failed = job.state === 'failed'
    if (!running && !failed) {
      if (recentJobsKept >= MAX_RECENT_JOBS) continue
      recentJobsKept += 1
    }
    const id = `job:${job.id}`
    const dismissible = !running
    if (dismissible && dismissed[id]) continue

    const staged = job.spec.part === 'proto' || job.spec.part === 'full'
    const prog = staged ? stageProgress(DRAFT_STAGES, job.stage, job.state) : null
    const progress: ActivityProgress | undefined = running
      ? prog
        ? {
            fraction: prog.index >= 0 ? (prog.index + 0.5) / prog.total : undefined,
            label: prog.index >= 0 ? `${prog.label} · ${prog.index + 1}/${prog.total}` : prog.label
          }
        : { label: job.stage ? `${job.stage}…` : 'Running…' }
      : undefined

    items.push({
      id,
      kind: 'job',
      status: job.state,
      title: JOB_PART_LABEL[job.spec.part],
      subtitle:
        job.state === 'running'
          ? progress?.label
          : job.state === 'canceled'
            ? 'Stopped'
            : job.state === 'done'
              ? 'Complete'
              : undefined,
      build: job.spec.build,
      buildLabel: labelFor(job.spec.build),
      startedAt: job.started,
      endedAt: job.ended,
      progress,
      error: failed ? jobFailureSummary(job) : undefined,
      canCancel: running,
      cancelLabel: 'Stop',
      canRetry: failed && (job.spec.part === 'proto' || job.spec.part === 'check'),
      actionLabel: failed || running ? 'View log' : 'Open build',
      target: {
        kind: 'workspace',
        build: job.spec.build,
        openActivity: failed || running
      },
      dismissible,
      meta: { jobId: job.id, jobPart: job.spec.part }
    })
  }

  // 2. Agent sessions & thread approvals
  for (const thread of Object.values(input.threads)) {
    const asks = thread.asks
    const live = isAgentBusy(thread.state) || !!thread.sending
    const build = thread.build || null
    const title = threadLabel(thread)

    if (asks.length > 0) {
      approvalCount += asks.length
      items.push({
        id: `agent:${thread.id}`,
        kind: 'approval',
        status: 'awaiting-approval',
        title,
        subtitle: askSubtitle(asks),
        build,
        buildLabel: labelFor(build),
        startedAt: thread.runStartedAt,
        approvalCount: asks.length,
        canCancel: isAgentBusy(thread.state),
        cancelLabel: 'Stop',
        actionLabel: 'Review',
        target: { kind: 'chat', build, threadId: thread.id },
        dismissible: false,
        meta: { threadId: thread.id }
      })
      continue
    }

    if (live) {
      const starting =
        thread.state.status === 'starting' || (!isAgentBusy(thread.state) && !!thread.sending)
      items.push({
        id: `agent:${thread.id}`,
        kind: 'agent',
        status: starting ? 'queued' : 'running',
        title,
        subtitle: runningToolSubtitle(thread.items, starting),
        build,
        buildLabel: labelFor(build),
        startedAt: thread.runStartedAt,
        progress: { label: runningToolSubtitle(thread.items, starting) },
        canCancel: isAgentBusy(thread.state),
        cancelLabel: 'Stop',
        actionLabel: 'Open chat',
        target: { kind: 'chat', build, threadId: thread.id },
        dismissible: false,
        meta: { threadId: thread.id }
      })
      continue
    }

    const failed = !!thread.state.error || thread.lastOutcome === 'failed'
    if (failed || thread.lastOutcome) {
      const id = `agent:${thread.id}:${thread.runEndedAt ?? 'err'}`
      if (dismissed[id]) continue
      const status: ActivityStatus = failed
        ? 'failed'
        : thread.lastOutcome === 'canceled'
          ? 'canceled'
          : 'done'
      items.push({
        id,
        kind: 'agent',
        status,
        title,
        subtitle:
          status === 'canceled' ? 'Stopped' : status === 'done' ? 'Turn complete' : undefined,
        build,
        buildLabel: labelFor(build),
        startedAt: thread.runStartedAt,
        endedAt: thread.runEndedAt,
        error: failed ? thread.state.error || 'Agent turn failed' : undefined,
        canCancel: false,
        actionLabel: 'Open chat',
        target: { kind: 'chat', build, threadId: thread.id },
        dismissible: true,
        meta: { threadId: thread.id }
      })
    }
  }

  // 3. Variant lanes & lane approvals
  if (input.variants.build) {
    const vBuild = input.variants.build
    const partLabel = input.variants.round?.part ? ` · ${input.variants.round.part}` : ''
    for (const [lane, laneData] of Object.entries(input.variants.lanes)) {
      const asks = laneData.asks
      const live = isAgentBusy(laneData.state)
      const title = `Variant ${lane}${partLabel}`
      const direction = input.variants.round?.tries?.[lane]?.trim()

      if (asks.length > 0) {
        approvalCount += asks.length
        items.push({
          id: `variant:${vBuild}:${lane}`,
          kind: 'approval',
          status: 'awaiting-approval',
          title,
          subtitle: askSubtitle(asks),
          build: vBuild,
          buildLabel: labelFor(vBuild),
          startedAt: laneData.startedAt,
          approvalCount: asks.length,
          canCancel: live,
          cancelLabel: 'Stop',
          actionLabel: 'Review',
          target: { kind: 'variants', build: vBuild, lane },
          dismissible: false,
          meta: { lane }
        })
        continue
      }

      if (live) {
        const starting = laneData.state?.status === 'starting'
        items.push({
          id: `variant:${vBuild}:${lane}`,
          kind: 'variant',
          status: starting ? 'queued' : 'running',
          title,
          subtitle: direction || runningToolSubtitle(laneData.items, starting),
          build: vBuild,
          buildLabel: labelFor(vBuild),
          startedAt: laneData.startedAt,
          progress: { label: runningToolSubtitle(laneData.items, starting) },
          canCancel: true,
          cancelLabel: 'Stop',
          actionLabel: 'Open variants',
          target: { kind: 'variants', build: vBuild, lane },
          dismissible: false,
          meta: { lane }
        })
        continue
      }

      const failed = !!laneData.state?.error || laneData.lastOutcome === 'failed'
      if (failed || laneData.endedAt || laneData.lastOutcome) {
        const id = `variant:${vBuild}:${lane}:${laneData.endedAt ?? 'err'}`
        if (dismissed[id]) continue
        const status: ActivityStatus = failed
          ? 'failed'
          : laneData.lastOutcome === 'canceled'
            ? 'canceled'
            : 'done'
        items.push({
          id,
          kind: 'variant',
          status,
          title,
          subtitle:
            status === 'canceled'
              ? 'Stopped'
              : status === 'done'
                ? direction || 'Variant ready'
                : undefined,
          build: vBuild,
          buildLabel: labelFor(vBuild),
          startedAt: laneData.startedAt,
          endedAt: laneData.endedAt,
          error: failed ? laneData.state?.error || 'Variant lane failed' : undefined,
          canCancel: false,
          actionLabel: 'Open variants',
          target: { kind: 'variants', build: vBuild, lane },
          dismissible: true,
          meta: { lane }
        })
      }
    }
  }

  // 4. Render exports
  for (const exp of input.renderExports) {
    const id = `render:${exp.id}`
    const running = exp.state === 'running'
    const dismissible = !running
    if (dismissible && dismissed[id]) continue

    const progress: ActivityProgress | undefined = running
      ? {
          fraction: exp.total > 1 ? Math.max(0, Math.min(1, exp.completed / exp.total)) : undefined,
          label: exp.stage
        }
      : undefined

    items.push({
      id,
      kind: 'render',
      status: exp.state,
      title: exp.label,
      subtitle: exp.state === 'failed' ? undefined : exp.stage,
      build: exp.build,
      buildLabel: labelFor(exp.build),
      startedAt: exp.startedAt,
      endedAt: exp.endedAt,
      progress,
      error: exp.state === 'failed' ? exp.error || 'Render export failed' : undefined,
      canCancel: running && exp.cancelable,
      cancelLabel: 'Cancel',
      canRetry: exp.state === 'failed',
      actionLabel: exp.outputPath ? 'Show in folder' : 'Render Studio',
      target: {
        kind: 'render',
        build: exp.build,
        versionPath: exp.versionPath,
        outputPath: exp.outputPath
      },
      dismissible,
      meta: { exportId: exp.id }
    })
  }

  // 5. Pending reviews (count toward approvals as well)
  for (const [build, draft] of Object.entries(input.reviews)) {
    if (!draft.requestId) continue
    approvalCount += 1
    items.push({
      id: `review:${build}:${draft.requestId}`,
      kind: 'review',
      status: 'awaiting-approval',
      title: 'Review requested',
      subtitle: draft.question || 'The agent is waiting for your review',
      build,
      buildLabel: labelFor(build),
      startedAt: draft.requestedAt,
      approvalCount: 1,
      canCancel: true,
      cancelLabel: 'Decline',
      actionLabel: 'Open review',
      target: { kind: 'review', build },
      dismissible: false,
      meta: { requestId: draft.requestId }
    })
  }

  // 6. Runtime setup
  if (input.runtime.status !== 'idle' && input.runtime.runId > 0) {
    const id = `runtime:${input.runtime.runId}`
    const running = input.runtime.status === 'running'
    const dismissible = !running
    if (!dismissible || !dismissed[id]) {
      const action = input.runtime.action
      const title = action
        ? action === 'rollback'
          ? RUNTIME_LABELS.rollback
          : `Install ${RUNTIME_LABELS[action].toLowerCase()}`
        : 'Build tools setup'
      const progress = running ? runtimeProgress(input.runtime.state) : undefined
      items.push({
        id,
        kind: 'runtime',
        status: input.runtime.status,
        title,
        subtitle:
          input.runtime.status === 'running'
            ? progress?.label
            : input.runtime.status === 'done'
              ? 'Installed and ready'
              : input.runtime.status === 'canceled'
                ? 'Installation canceled'
                : undefined,
        build: null,
        startedAt: input.runtime.startedAt ?? undefined,
        endedAt: input.runtime.endedAt ?? undefined,
        progress,
        error:
          input.runtime.status === 'failed'
            ? input.runtime.error || 'Runtime setup failed'
            : undefined,
        canCancel: running,
        cancelLabel: 'Cancel',
        canRetry: input.runtime.status === 'failed' && !!action,
        actionLabel: 'Tool settings',
        target: { kind: 'settings', section: 'tools' },
        dismissible,
        meta: { runtimeAction: action ?? undefined }
      })
    }
  }

  // Sort: priority tier (Needs you -> Running -> Queued -> Failed -> Canceled -> Done),
  // then current build first for active items, then newest timestamp first.
  items.sort((a, b) => {
    const rankDiff = statusRank(a.status) - statusRank(b.status)
    if (rankDiff !== 0) return rankDiff
    if (isActiveStatus(a.status) && input.currentBuild) {
      const aCur = a.build === input.currentBuild ? 0 : 1
      const bCur = b.build === input.currentBuild ? 0 : 1
      if (aCur !== bCur) return aCur - bCur
    }
    const aTime = a.endedAt ?? a.startedAt ?? 0
    const bTime = b.endedAt ?? b.startedAt ?? 0
    if (bTime !== aTime) return bTime - aTime
    return a.id.localeCompare(b.id)
  })

  let runningCount = 0
  let failedCount = 0
  let recentCount = 0
  let hasDismissible = false
  for (const item of items) {
    if (item.status === 'running' || item.status === 'queued') runningCount += 1
    else if (item.status === 'failed') failedCount += 1
    else if (item.status === 'done' || item.status === 'canceled') recentCount += 1
    if (item.dismissible) hasDismissible = true
  }

  return {
    items,
    runningCount,
    approvalCount,
    failedCount,
    recentCount,
    hasDismissible
  }
}
