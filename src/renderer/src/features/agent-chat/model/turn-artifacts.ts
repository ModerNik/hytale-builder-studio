import { create } from 'zustand'
import type { BuildSummary } from '@shared/api'
import { queryClient } from '@/shared/api/studio'
import { comparisonBaseline, isAutoDiffEligible } from '@/entities/build/model/diff'
import type { BuildVersion } from '@/entities/build/model/workspace'
import { isBuildRun, jobSummary, type Item } from './transcript'

const artifactVersionName = (path: string): string =>
  path
    .split('/')
    .pop()!
    .replace(/\.(?:prefab\.json|lpf)$/i, '')

export interface ArtifactSnapshot {
  path: string
  mtime: number
  size: number
}

export interface CapturedToolArtifact {
  toolId: string
  build: string
  lane?: string
  before: ArtifactSnapshot | null
  afterPath: string
  afterMtime: number | null
  recordedAt: number
}

export interface ScopeArtifactState {
  roundBaseline: ArtifactSnapshot | null
  pendingBefore: ArtifactSnapshot | null
  lastAfter: ArtifactSnapshot | null
  tools: Record<string, CapturedToolArtifact>
}

export type ArtifactDiffReason =
  | 'ready'
  | 'missing-after'
  | 'overwritten-after'
  | 'overwritten-in-place'
  | 'missing-before'
  | 'overwritten-before'
  | 'initial'

export interface TurnJobArtifact {
  toolId: string
  turnIndex: number
  userItem: Extract<Item, { kind: 'user' }> | null
  rewindPoint: string | null
  afterPath: string | null
  afterName: string | null
  afterVersion: BuildVersion | null
  afterStatus: 'current' | 'overwritten' | 'missing' | 'none'
  beforePath: string | null
  beforeName: string | null
  beforeVersion: BuildVersion | null
  beforeStatus: 'current' | 'overwritten' | 'missing' | 'in-place' | 'none'
  diffPair: { before: BuildVersion; after: BuildVersion } | null
  diffReason: ArtifactDiffReason
  autoDiff: boolean
  comparePair: { base: string; target: string } | null
  canView3d: boolean
  canReview: boolean
}

const EMPTY_SCOPE: ScopeArtifactState = {
  roundBaseline: null,
  pendingBefore: null,
  lastAfter: null,
  tools: {}
}

export const threadArtifactScope = (threadId: string): string => `thread:${threadId}`
export const variantArtifactScope = (build: string, lane: string): string =>
  `variant:${build}:${lane}`

export function normalizeArtifactPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

function toSnapshot(v: BuildVersion): ArtifactSnapshot {
  return { path: v.path, mtime: v.mtime, size: v.size }
}

function matchesLane(path: string, lane: string): boolean {
  return artifactVersionName(path).endsWith(`_${lane}`)
}

function isSiblingLanePath(path: string, lane?: string, otherLanes?: readonly string[]): boolean {
  if (!otherLanes?.length) return false
  return otherLanes.some((other) => other !== lane && matchesLane(path, other))
}

function cachedBuildVersions(build: string): readonly BuildVersion[] {
  const builds = queryClient.getQueryData<BuildSummary[]>(['builds'])
  return builds?.find((b) => b.name === build)?.versions ?? []
}

function pickTurnBaseline(
  versions: readonly BuildVersion[],
  opts?: { lane?: string; otherLanes?: readonly string[]; roundBaseline?: ArtifactSnapshot | null }
): ArtifactSnapshot | null {
  if (opts?.lane) {
    const own = versions.find((v) => matchesLane(v.path, opts.lane!))
    if (own) return toSnapshot(own)
    if (opts.roundBaseline) return opts.roundBaseline
    const nonSibling = versions.find((v) => !isSiblingLanePath(v.path, opts.lane, opts.otherLanes))
    return nonSibling ? toSnapshot(nonSibling) : null
  }
  return versions[0] ? toSnapshot(versions[0]) : null
}

export const useTurnArtifacts = create<{
  byScope: Record<string, ScopeArtifactState>
}>(() => ({
  byScope: {}
}))

export function beginTurnArtifacts(
  scope: string,
  build: string,
  opts?: { lane?: string; otherLanes?: readonly string[]; versions?: readonly BuildVersion[] }
): void {
  const versions = opts?.versions ?? cachedBuildVersions(build)
  useTurnArtifacts.setState((s) => {
    const prev = s.byScope[scope] ?? EMPTY_SCOPE
    const baseline = pickTurnBaseline(versions, {
      lane: opts?.lane,
      otherLanes: opts?.otherLanes,
      roundBaseline: prev.roundBaseline
    })
    return {
      byScope: {
        ...s.byScope,
        [scope]: {
          ...prev,
          pendingBefore: baseline,
          lastAfter: null
        }
      }
    }
  })
}

export function beginVariantRoundArtifacts(
  build: string,
  lanes: readonly string[],
  versions?: readonly BuildVersion[]
): void {
  const list = versions ?? cachedBuildVersions(build)
  const shared = list.find((v) => !lanes.some((l) => matchesLane(v.path, l))) ?? null
  const roundBaseline = shared ? toSnapshot(shared) : null
  useTurnArtifacts.setState((s) => {
    const next = { ...s.byScope }
    for (const lane of lanes) {
      next[variantArtifactScope(build, lane)] = {
        roundBaseline,
        pendingBefore: roundBaseline,
        lastAfter: null,
        tools: {}
      }
    }
    return { byScope: next }
  })
}

export function recordBuildToolResult(
  scope: string,
  build: string,
  toolId: string,
  wrotePath: string,
  opts?: {
    lane?: string
    otherLanes?: readonly string[]
    versions?: readonly BuildVersion[]
    now?: number
  }
): void {
  const afterPath = normalizeArtifactPath(wrotePath)
  const versions = opts?.versions ?? cachedBuildVersions(build)
  const now = opts?.now ?? Date.now()

  useTurnArtifacts.setState((s) => {
    const prev = s.byScope[scope] ?? EMPTY_SCOPE
    const existing = prev.tools[toolId]
    if (existing && existing.afterPath === afterPath) return s

    const before =
      prev.lastAfter ??
      prev.pendingBefore ??
      pickTurnBaseline(
        versions.filter((v) => v.path !== afterPath),
        { lane: opts?.lane, otherLanes: opts?.otherLanes, roundBaseline: prev.roundBaseline }
      )

    const diskAfter = versions.find((v) => v.path === afterPath)
    const afterMtime =
      diskAfter && (before?.path !== afterPath || diskAfter.mtime > before.mtime)
        ? diskAfter.mtime
        : null

    const record: CapturedToolArtifact = {
      toolId,
      build,
      ...(opts?.lane ? { lane: opts.lane } : {}),
      before,
      afterPath,
      afterMtime,
      recordedAt: now
    }

    return {
      byScope: {
        ...s.byScope,
        [scope]: {
          ...prev,
          lastAfter: {
            path: afterPath,
            mtime: afterMtime ?? now,
            size: diskAfter?.size ?? 0
          },
          tools: {
            ...prev.tools,
            [toolId]: record
          }
        }
      }
    }
  })
}

/**
 * Binds `afterMtime` once Chokidar delivers the freshly written version's metadata,
 * enabling subsequent external or in-place overwrites to be detected accurately.
 */
export function syncTurnArtifactVersions(scope: string, versions: readonly BuildVersion[]): void {
  const state = useTurnArtifacts.getState().byScope[scope]
  if (!state) return
  let changed = false
  let nextTools: Record<string, CapturedToolArtifact> | null = null
  let nextLastAfter = state.lastAfter

  for (const [toolId, rec] of Object.entries(state.tools)) {
    if (rec.afterMtime !== null) continue
    const disk = versions.find((v) => v.path === rec.afterPath)
    if (!disk) continue
    const isFresh =
      rec.before?.path === rec.afterPath
        ? disk.mtime > rec.before.mtime
        : disk.mtime >= rec.recordedAt - 5000
    if (!isFresh) continue
    if (!nextTools) nextTools = { ...state.tools }
    nextTools[toolId] = { ...rec, afterMtime: disk.mtime }
    if (nextLastAfter?.path === rec.afterPath) {
      nextLastAfter = toSnapshot(disk)
    }
    changed = true
  }

  if (!changed || !nextTools) return
  useTurnArtifacts.setState((s) => {
    const cur = s.byScope[scope]
    if (!cur) return s
    return {
      byScope: {
        ...s.byScope,
        [scope]: {
          ...cur,
          lastAfter: nextLastAfter,
          tools: nextTools
        }
      }
    }
  })
}

export function clearTurnArtifacts(scope: string): void {
  useTurnArtifacts.setState((s) => {
    if (!(scope in s.byScope)) return s
    const next = { ...s.byScope }
    delete next[scope]
    return { byScope: next }
  })
}

const MTIME_EPSILON_MS = 1

function mtimeChanged(captured: number | null, current: number): boolean {
  return captured !== null && Math.abs(current - captured) > MTIME_EPSILON_MS
}

export function isJobTool(item: Extract<Item, { kind: 'tool' }>): boolean {
  return isBuildRun(item.input) || (item.events !== undefined && item.events.length > 0)
}

/**
 * Associates each build-run tool call in a transcript with its enclosing turn, eligible rewind point,
 * stable before/after artifacts, diff eligibility, and compare/review targets.
 */
export function deriveTurnJobArtifacts(params: {
  items: readonly Item[]
  versions: readonly BuildVersion[]
  captured?: Readonly<Record<string, CapturedToolArtifact>>
  roundBaselinePath?: string | null
  lane?: string
  otherLanes?: readonly string[]
  canRewind?: boolean
}): Map<string, TurnJobArtifact> {
  const {
    items,
    versions,
    captured,
    roundBaselinePath = null,
    lane,
    otherLanes,
    canRewind = false
  } = params

  const result = new Map<string, TurnJobArtifact>()
  const versionsByPath = new Map<string, BuildVersion>()
  for (const v of versions) versionsByPath.set(normalizeArtifactPath(v.path), v)

  const eligibleVersions = otherLanes?.length
    ? versions.filter((v) => !isSiblingLanePath(v.path, lane, otherLanes))
    : versions

  // Pass 1: find the last tool that wrote each normalized path so earlier writes to the same path
  // are recognized as superseded even in restored history without live mtime snapshots.
  const lastWriteToolByPath = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'tool' || !isJobTool(item)) continue
    const wrote = jobSummary(item.events ?? []).wrote
    if (!wrote) continue
    lastWriteToolByPath.set(normalizeArtifactPath(wrote.path), item.id)
  }

  // Pass 2: walk turns in chronological order, associating each build run with its before/after pair.
  let turnIndex = -1
  let currentUser: Extract<Item, { kind: 'user' }> | null = null
  let prevWrotePath: string | null = null

  for (const item of items) {
    if (item.kind === 'user') {
      if (item.steer) continue
      turnIndex++
      currentUser = item
      continue
    }
    if (item.kind !== 'tool' || !isJobTool(item)) continue

    const summary = jobSummary(item.events ?? [])
    const rewindPoint = canRewind && currentUser?.point ? currentUser.point : null

    if (!summary.wrote) {
      result.set(item.id, {
        toolId: item.id,
        turnIndex,
        userItem: currentUser,
        rewindPoint,
        afterPath: null,
        afterName: null,
        afterVersion: null,
        afterStatus: 'none',
        beforePath: null,
        beforeName: null,
        beforeVersion: null,
        beforeStatus: 'none',
        diffPair: null,
        diffReason: 'initial',
        autoDiff: false,
        comparePair: null,
        canView3d: false,
        canReview: false
      })
      continue
    }

    const afterPath = normalizeArtifactPath(summary.wrote.path)
    const afterName = artifactVersionName(afterPath)
    const afterVersion = versionsByPath.get(afterPath) ?? null
    const cap = captured?.[item.id]

    const supersededInTranscript = lastWriteToolByPath.get(afterPath) !== item.id
    const changedOnDisk =
      afterVersion !== null && cap !== undefined && mtimeChanged(cap.afterMtime, afterVersion.mtime)

    const afterStatus: TurnJobArtifact['afterStatus'] = !afterVersion
      ? 'missing'
      : supersededInTranscript || changedOnDisk
        ? 'overwritten'
        : 'current'

    let beforePath: string | null = null
    let beforeVersion: BuildVersion | null = null
    let inPlaceOverwrite = false
    let capturedBeforeMtime: number | null = null

    if (cap?.before) {
      if (normalizeArtifactPath(cap.before.path) === afterPath) {
        inPlaceOverwrite = true
        beforePath = afterPath
      } else {
        beforePath = normalizeArtifactPath(cap.before.path)
        beforeVersion = versionsByPath.get(beforePath) ?? null
        capturedBeforeMtime = cap.before.mtime
      }
    } else if (prevWrotePath !== null) {
      if (prevWrotePath === afterPath) {
        inPlaceOverwrite = true
        beforePath = afterPath
      } else {
        beforePath = prevWrotePath
        beforeVersion = versionsByPath.get(beforePath) ?? null
      }
    } else if (roundBaselinePath && normalizeArtifactPath(roundBaselinePath) !== afterPath) {
      beforePath = normalizeArtifactPath(roundBaselinePath)
      beforeVersion = versionsByPath.get(beforePath) ?? null
    } else if (afterVersion) {
      const older = eligibleVersions
        .filter((v) => normalizeArtifactPath(v.path) !== afterPath && v.mtime < afterVersion.mtime)
        .sort((a, b) => b.mtime - a.mtime)[0]
      if (older) {
        beforePath = normalizeArtifactPath(older.path)
        beforeVersion = older
      }
    }

    const beforeChangedOnDisk =
      beforeVersion !== null &&
      capturedBeforeMtime !== null &&
      mtimeChanged(capturedBeforeMtime, beforeVersion.mtime)

    const beforeStatus: TurnJobArtifact['beforeStatus'] = inPlaceOverwrite
      ? 'in-place'
      : !beforePath
        ? 'none'
        : !beforeVersion
          ? 'missing'
          : beforeChangedOnDisk
            ? 'overwritten'
            : 'current'

    let diffPair: TurnJobArtifact['diffPair'] = null
    let diffReason: ArtifactDiffReason

    if (afterStatus === 'missing') {
      diffReason = 'missing-after'
    } else if (afterStatus === 'overwritten') {
      diffReason = 'overwritten-after'
    } else if (beforeStatus === 'in-place') {
      diffReason = 'overwritten-in-place'
    } else if (beforeStatus === 'missing') {
      diffReason = 'missing-before'
    } else if (beforeStatus === 'overwritten') {
      diffReason = 'overwritten-before'
    } else if (beforeVersion && afterVersion && beforeVersion.path !== afterVersion.path) {
      diffPair = { before: beforeVersion, after: afterVersion }
      diffReason = 'ready'
    } else {
      diffReason = 'initial'
    }

    const fallbackCompareBase =
      afterVersion && !diffPair
        ? (roundBaselinePath &&
            normalizeArtifactPath(roundBaselinePath) !== afterPath &&
            versionsByPath.get(normalizeArtifactPath(roundBaselinePath))) ||
          comparisonBaseline(eligibleVersions, afterVersion, null)
        : null

    const comparePair = diffPair
      ? { base: diffPair.before.path, target: diffPair.after.path }
      : afterVersion && fallbackCompareBase && fallbackCompareBase.path !== afterVersion.path
        ? { base: fallbackCompareBase.path, target: afterVersion.path }
        : null

    result.set(item.id, {
      toolId: item.id,
      turnIndex,
      userItem: currentUser,
      rewindPoint,
      afterPath,
      afterName,
      afterVersion,
      afterStatus,
      beforePath,
      beforeName: beforePath ? artifactVersionName(beforePath) : null,
      beforeVersion,
      beforeStatus,
      diffPair,
      diffReason,
      autoDiff: diffPair ? isAutoDiffEligible(diffPair.before, diffPair.after) : false,
      comparePair,
      canView3d: afterVersion !== null,
      canReview: afterVersion !== null
    })

    prevWrotePath = afterPath
  }

  return result
}
