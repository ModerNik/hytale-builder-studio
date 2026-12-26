// The build list as a query that follows the workspace watcher, and what the agent asked to show.
import { useEffect } from 'react'
import { useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { create } from 'zustand'
import type { BuildChange, BuildsChangedEvent, BuildSummary } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'

export function compareBuildSummaries(a: BuildSummary, b: BuildSummary): number {
  return b.mtime - a.mtime || a.name.localeCompare(b.name)
}

/** Applies a delta batch to a cached sorted build list, returning the same array reference if nothing changed. */
export function applyBuildsDelta(
  prev: readonly BuildSummary[],
  changes: readonly BuildChange[]
): BuildSummary[] {
  let next: BuildSummary[] | null = null
  for (const change of changes) {
    if (change.summary === undefined) continue
    const list = next ?? [...prev]
    const idx = list.findIndex((b) => b.name === change.build)
    if (change.summary === null) {
      if (idx === -1) continue
      list.splice(idx, 1)
      next = list
    } else if (idx === -1) {
      list.push(change.summary)
      next = list
    } else {
      list[idx] = change.summary
      next = list
    }
  }
  if (!next) return prev as BuildSummary[]
  next.sort(compareBuildSummaries)
  return next
}

/** Updates cached build summaries in place and invalidates only the affected per-build queries; falls back to full reconciliation when needed. */
export function applyBuildsChanged(qc: QueryClient, event?: BuildsChangedEvent): void {
  if (!event || event.kind === 'full') {
    void qc.invalidateQueries({ queryKey: ['builds'] })
    void qc.invalidateQueries({ queryKey: ['design'] })
    void qc.invalidateQueries({ queryKey: ['rounds'] })
    void qc.invalidateQueries({ queryKey: ['refs'] })
    void qc.invalidateQueries({ queryKey: ['outSize'] })
    void qc.invalidateQueries({ queryKey: ['site_meta'] })
    return
  }

  const hasSummaryChange = event.changes.some((c) => c.summary !== undefined)
  if (hasSummaryChange) {
    const cached = qc.getQueryData<BuildSummary[]>(['builds'])
    if (cached) {
      const updated = applyBuildsDelta(cached, event.changes)
      if (updated !== cached) {
        qc.setQueryData<BuildSummary[]>(['builds'], updated)
      }
      if (qc.isFetching({ queryKey: ['builds'] }) > 0) {
        void qc.invalidateQueries({ queryKey: ['builds'] })
      }
    } else if (
      qc.isFetching({ queryKey: ['builds'] }) > 0 ||
      qc.getQueryState(['builds'])?.status === 'error'
    ) {
      void qc.invalidateQueries({ queryKey: ['builds'] })
    }
  }

  for (const change of event.changes) {
    const areas = new Set(change.areas)
    if (areas.has('design')) {
      void qc.invalidateQueries({ queryKey: ['design', change.build] })
    }
    if (areas.has('review')) {
      void qc.invalidateQueries({ queryKey: ['rounds', change.build] })
    }
    if (areas.has('refs')) {
      void qc.invalidateQueries({ queryKey: ['refs', change.build] })
    }
    if (areas.has('out')) {
      void qc.invalidateQueries({ queryKey: ['outSize', change.build] })
    }
    if (areas.has('site')) {
      void qc.invalidateQueries({ queryKey: ['site_meta', change.build] })
    }
  }
}

studio?.builds?.onChanged?.((event) => applyBuildsChanged(queryClient, event))

export const buildsQuery = { queryKey: ['builds'], queryFn: () => studio.builds.list() }
export const useBuilds = (): UseQueryResult<BuildSummary[]> => useQuery(buildsQuery)

/** At boot: loads the list alongside settings, not after them (the gallery's first frame waits for both).
 *  `setupUnfinished`: setup picks the workspace, so a list fetched before then is dropped. */
export function usePrefetchBuilds(setupUnfinished: boolean): void {
  useEffect(() => void queryClient.prefetchQuery(buildsQuery), [])
  useEffect(() => {
    if (setupUnfinished) queryClient.removeQueries({ queryKey: buildsQuery.queryKey })
  }, [setupUnfinished])
}
export const useBuild = (
  name: string
): Omit<UseQueryResult<BuildSummary[]>, 'data'> & { data: BuildSummary | undefined } => {
  const q = useBuilds()
  return { ...q, data: q.data?.find((b) => b.name === name) }
}

export const buildDisplayName = (
  builds: readonly Pick<BuildSummary, 'name' | 'displayName'>[] | undefined,
  id: string
): string => builds?.find((b) => b.name === id)?.displayName || id

export type ShowCompareRequest = {
  base: string
  target: string
  mode?: 'changes' | 'side-by-side'
}

export type ShowRequest = {
  path: string | null
  compare?: ShowCompareRequest | null
  t: number
}

const EMPTY_SHOW: ShowRequest = { path: null, compare: null, t: 0 }

/** A one-shot request to open a version (MCP show) or a comparison in the workspace. */
export const useShow = create<ShowRequest>(() => EMPTY_SHOW)

/** Returns what a pending show request asks `build` to open, or null if empty or for another build. */
export function matchShow(
  shown: ShowRequest,
  build: string
):
  | { path: string }
  | { compare: { base: string; target: string; mode: 'changes' | 'side-by-side' } }
  | null {
  const prefix = `builds/${build}/out/`
  if (shown.compare?.base.startsWith(prefix) && shown.compare.target.startsWith(prefix)) {
    return {
      compare: {
        base: shown.compare.base,
        target: shown.compare.target,
        mode: shown.compare.mode ?? 'changes'
      }
    }
  }
  if (shown.path?.startsWith(prefix)) return { path: shown.path }
  return null
}

/** Clears `shown` once the workspace has consumed it, leaving newer requests untouched. */
export function clearShow(shown: ShowRequest): void {
  if (useShow.getState() === shown) useShow.setState(EMPTY_SHOW)
}

/** Requests the Workspace screen to open directly in Compare mode for a pair of versions. */
export function requestShowCompare(
  base: string,
  target: string,
  mode: 'changes' | 'side-by-side'
): void {
  useShow.setState({ path: null, compare: { base, target, mode }, t: Date.now() })
}
