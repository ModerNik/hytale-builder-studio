import { useEffect, useState } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { BridgeMethods, HytalePatchline } from '@shared/api'
import { studio } from '@/shared/api/studio'

export interface ComparedVersion {
  path: string
  mtime: number
  size?: number
  patchline?: HytalePatchline
}

export type VoxelDiffResult = BridgeMethods['diff']['result']

export interface VoxelDiffCounts {
  added: number
  removed: number
  changed: number
}

/** Pairs where both files are at most this size compute diffs automatically in the background. */
export const AUTO_DIFF_BYTES = 256 * 1024

export function comparisonBaseline<T extends ComparedVersion>(
  versions: readonly T[],
  version: T | null,
  selected: string | null
): T | null {
  if (!version) return null
  const others = versions
    .filter((item) => item.path !== version.path)
    .sort((a, b) => b.mtime - a.mtime)
  return (
    others.find((item) => item.path === selected) ??
    others.find((item) => item.mtime < version.mtime) ??
    others[0] ??
    null
  )
}

export function isAutoDiffEligible(a: ComparedVersion, b: ComparedVersion): boolean {
  return (a.size ?? 0) <= AUTO_DIFF_BYTES && (b.size ?? 0) <= AUTO_DIFF_BYTES
}

export function voxelDiffQueryKey(
  a: Pick<ComparedVersion, 'path' | 'mtime'>,
  b: Pick<ComparedVersion, 'path' | 'mtime'>,
  patchline: HytalePatchline
): readonly ['diff', string, number, string, number, HytalePatchline] {
  return ['diff', a.path, a.mtime, b.path, b.mtime, patchline] as const
}

export function voxelDiffQueryOptions(
  a: Pick<ComparedVersion, 'path' | 'mtime'>,
  b: Pick<ComparedVersion, 'path' | 'mtime'>,
  patchline: HytalePatchline
): {
  queryKey: readonly ['diff', string, number, string, number, HytalePatchline]
  queryFn: () => Promise<VoxelDiffResult>
  staleTime: number
} {
  return {
    queryKey: voxelDiffQueryKey(a, b, patchline),
    queryFn: () =>
      studio.bridge.call('diff', { a: a.path, b: b.path, tint: true }, undefined, patchline),
    staleTime: Infinity
  }
}

export function useVoxelDiff(
  a: ComparedVersion,
  b: ComparedVersion,
  patchline: HytalePatchline,
  enabled: boolean
): UseQueryResult<VoxelDiffResult> {
  return useQuery({
    ...voxelDiffQueryOptions(a, b, patchline),
    enabled
  })
}

/**
 * Concurrency-bounded FIFO scheduler for background voxel diffs so scrolling or hydrating
 * a transcript never floods the single Python bridge process.
 */
export class BackgroundDiffQueue {
  private active = new Set<string>()
  private waiters: { id: string; grant: () => void }[] = []

  constructor(private readonly maxConcurrent = 1) {}

  acquire(id: string, grant: () => void): () => void {
    if (this.active.has(id)) {
      grant()
      return () => this.release(id)
    }
    if (this.active.size < this.maxConcurrent) {
      this.active.add(id)
      grant()
      return () => this.release(id)
    }
    const entry = { id, grant }
    this.waiters.push(entry)
    return () => {
      const idx = this.waiters.indexOf(entry)
      if (idx >= 0) this.waiters.splice(idx, 1)
      this.release(id)
    }
  }

  release(id: string): void {
    if (!this.active.delete(id)) return
    while (this.active.size < this.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift()!
      if (this.active.has(next.id)) continue
      this.active.add(next.id)
      next.grant()
    }
  }

  get activeCount(): number {
    return this.active.size
  }

  get queuedCount(): number {
    return this.waiters.length
  }

  reset(): void {
    this.active.clear()
    this.waiters.length = 0
  }
}

export const backgroundDiffQueue = new BackgroundDiffQueue(1)

function scheduleIdle(fn: () => void): () => void {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(fn, { timeout: 600 })
    return () => window.cancelIdleCallback?.(id)
  }
  const timer = setTimeout(fn, 80)
  return () => clearTimeout(timer)
}

export type OptionalVoxelDiffMode = 'off' | 'cache-only' | 'background' | 'demand'

const DUMMY_VERSION: ComparedVersion = { path: '', mtime: 0 }

/**
 * Reuses the shared `useVoxelDiff` query cache for turn cards:
 * - `'off'`: disabled
 * - `'cache-only'`: reads already-cached diff counts without triggering the bridge
 * - `'background'`: schedules a concurrency-1 idle slot when not yet cached
 * - `'demand'`: runs immediately (user explicitly requested the diff or retried)
 */
export function useOptionalVoxelDiff(
  a: ComparedVersion | null,
  b: ComparedVersion | null,
  patchline: HytalePatchline,
  mode: OptionalVoxelDiffMode
): UseQueryResult<VoxelDiffResult> {
  const valid = a !== null && b !== null
  const pairId = valid ? `${a.path}\0${a.mtime}\0${b.path}\0${b.mtime}\0${patchline}` : null
  const [grantedPair, setGrantedPair] = useState<string | null>(null)

  const query = useQuery({
    ...voxelDiffQueryOptions(a ?? DUMMY_VERSION, b ?? DUMMY_VERSION, patchline),
    enabled:
      valid &&
      (mode === 'demand' || (mode === 'background' && pairId !== null && grantedPair === pairId)),
    retry: false
  })

  const needsSlot =
    valid && mode === 'background' && pairId !== null && query.data === undefined && !query.isError

  useEffect(() => {
    if (!needsSlot || !pairId) return
    let releaseQueue: (() => void) | null = null
    let cancelled = false
    const cancelIdle = scheduleIdle(() => {
      if (cancelled) return
      releaseQueue = backgroundDiffQueue.acquire(pairId, () => {
        if (!cancelled) setGrantedPair(pairId)
      })
    })
    return () => {
      cancelled = true
      cancelIdle()
      releaseQueue?.()
      setGrantedPair((prev) => (prev === pairId ? null : prev))
    }
  }, [needsSlot, pairId])

  return query
}
