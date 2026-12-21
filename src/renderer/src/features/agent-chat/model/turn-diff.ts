import { useEffect, useMemo, useState } from 'react'
import type { HytalePatchline } from '@shared/api'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { useOptionalVoxelDiff, type OptionalVoxelDiffMode } from '@/entities/build/model/diff'
import type { BuildVersion } from '@/entities/build/model/workspace'
import { errorMessage } from '@/shared/ui/feedback/errors'
import type { Item } from './transcript'
import {
  deriveTurnJobArtifacts,
  syncTurnArtifactVersions,
  useTurnArtifacts,
  type TurnJobArtifact
} from './turn-artifacts'

export type JobCardDiffState =
  | { status: 'ready'; added: number; removed: number; changed: number }
  | { status: 'loading' }
  | { status: 'idle'; onCompute: () => void }
  | { status: 'error'; message?: string; onRetry: () => void }
  | { status: 'unavailable'; reason: string }

/**
 * Derives per-tool turn artifact metadata for a transcript and keeps live mtime captures
 * synchronized with `build.versions`. Returns `null` when no live `versions` list is supplied.
 */
export function useTurnJobArtifacts(params: {
  scope?: string
  items: readonly Item[]
  versions?: readonly BuildVersion[]
  lane?: string
  otherLanes?: readonly string[]
  canRewind?: boolean
}): Map<string, TurnJobArtifact> | null {
  const { scope, items, versions, lane, otherLanes, canRewind = false } = params
  const scopeState = useTurnArtifacts((s) => (scope ? s.byScope[scope] : undefined))

  useEffect(() => {
    if (scope && versions?.length) syncTurnArtifactVersions(scope, versions)
  }, [scope, versions])

  return useMemo(() => {
    if (!versions) return null
    return deriveTurnJobArtifacts({
      items,
      versions,
      captured: scopeState?.tools,
      roundBaselinePath: scopeState?.roundBaseline?.path ?? null,
      lane,
      otherLanes,
      canRewind
    })
  }, [
    items,
    versions,
    scopeState?.tools,
    scopeState?.roundBaseline?.path,
    lane,
    otherLanes,
    canRewind
  ])
}

/**
 * Connects a derived turn artifact pair to the shared `entities/build/model/diff` query cache:
 * - auto-computes small pairs lazily in the background (concurrency-1 queue)
 * - shows cached counts immediately when already computed in Workspace Compare
 * - offers an on-demand trigger for large pairs (> AUTO_DIFF_BYTES)
 * - reports honest unavailable reasons for missing or overwritten artifacts
 */
export function useTurnArtifactDiff(
  artifact: TurnJobArtifact | undefined,
  targetPatchline: HytalePatchline | undefined,
  engine: boolean
): JobCardDiffState | undefined {
  const [requestedPairKey, setRequestedPairKey] = useState<string | null>(null)

  const pair = artifact?.diffPair ?? null
  const patchline = pair?.after.patchline ?? targetPatchline ?? DEFAULT_HYTALE_PATCHLINE
  const pairKey = pair
    ? `${pair.before.path}\0${pair.before.mtime}\0${pair.after.path}\0${pair.after.mtime}\0${patchline}`
    : null
  const requested = pairKey !== null && requestedPairKey === pairKey

  const mode: OptionalVoxelDiffMode = !pair
    ? 'off'
    : !engine
      ? 'cache-only'
      : requested
        ? 'demand'
        : artifact?.autoDiff
          ? 'background'
          : 'cache-only'

  const query = useOptionalVoxelDiff(pair?.before ?? null, pair?.after ?? null, patchline, mode)

  if (!artifact || !artifact.afterPath) return undefined

  if (!pair) {
    switch (artifact.diffReason) {
      case 'missing-after':
        return { status: 'unavailable', reason: 'File removed from out/' }
      case 'overwritten-after':
        return { status: 'unavailable', reason: 'Replaced by a newer run' }
      case 'overwritten-in-place':
        return { status: 'unavailable', reason: 'Overwrote file in place' }
      case 'missing-before':
        return {
          status: 'unavailable',
          reason: artifact.beforeName
            ? `Baseline ${artifact.beforeName} removed`
            : 'Baseline removed'
        }
      case 'overwritten-before':
        return {
          status: 'unavailable',
          reason: artifact.beforeName
            ? `Baseline ${artifact.beforeName} changed`
            : 'Baseline changed'
        }
      default:
        return undefined
    }
  }

  if (query.data) {
    return {
      status: 'ready',
      added: query.data.added,
      removed: query.data.removed,
      changed: query.data.changed
    }
  }

  if (!engine) return undefined

  if (query.isError) {
    return {
      status: 'error',
      message: errorMessage(query.error),
      onRetry: () => {
        if (pairKey) setRequestedPairKey(pairKey)
        void query.refetch()
      }
    }
  }

  if (query.isFetching || (mode === 'background' && !query.isFetched)) {
    return { status: 'loading' }
  }

  return {
    status: 'idle',
    onCompute: () => {
      if (pairKey) setRequestedPairKey(pairKey)
    }
  }
}
