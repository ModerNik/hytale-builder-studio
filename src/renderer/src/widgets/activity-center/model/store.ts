import { useMemo } from 'react'
import { create } from 'zustand'
import type { BuildSummary } from '@shared/api'
import { useBuilds } from '@/entities/build/model/builds'
import { useJobs } from '@/entities/job/model/jobs'
import { useReview } from '@/entities/review/model/review'
import { useRuntime } from '@/entities/availability/model/runtime'
import { useAgent } from '@/features/agent-chat/model/agent'
import { useVariants } from '@/features/agent-chat/model/variants'
import { useRenderExports } from '@/features/render-studio/model/exports'
import { collectActivities, type ActivitySummary } from './activity'

interface ActivityCenterStore {
  open: boolean
  dismissed: Record<string, true>
  pendingDock: { build: string; panel: 'activity' } | null
  setOpen: (open: boolean) => void
  toggleOpen: () => void
  dismiss: (id: string) => void
  dismissMany: (ids: readonly string[]) => void
  requestActivityDock: (build: string) => void
  clearPendingDock: () => void
}

export const useActivityCenter = create<ActivityCenterStore>((set) => ({
  open: false,
  dismissed: {},
  pendingDock: null,
  setOpen: (open) => set({ open }),
  toggleOpen: () => set((s) => ({ open: !s.open })),
  dismiss: (id) => set((s) => ({ dismissed: { ...s.dismissed, [id]: true } })),
  dismissMany: (ids) =>
    set((s) => {
      if (!ids.length) return s
      const next = { ...s.dismissed }
      for (const id of ids) next[id] = true
      return { dismissed: next }
    }),
  requestActivityDock: (build) => set({ pendingDock: { build, panel: 'activity' } }),
  clearPendingDock: () => set({ pendingDock: null })
}))

const EMPTY_BUILDS: readonly Pick<BuildSummary, 'name' | 'displayName'>[] = []

/** Lightweight live counts for the TitleBar trigger without mounting the full Activity Center UI. */
export function useActivityCounts(currentBuild: string | null): {
  runningCount: number
  approvalCount: number
  failedCount: number
  totalActive: number
} {
  const summary = useActivitySummary(currentBuild)
  return {
    runningCount: summary.runningCount,
    approvalCount: summary.approvalCount,
    failedCount: summary.failedCount,
    totalActive: summary.runningCount + summary.approvalCount
  }
}

export function useActivitySummary(currentBuild: string | null): ActivitySummary {
  const jobs = useJobs((s) => s.jobs)
  const threads = useAgent((s) => s.threads)
  const variantBuild = useVariants((s) => s.build)
  const variantLanes = useVariants((s) => s.lanes)
  const variantRound = useVariants((s) => s.round)
  const renderExports = useRenderExports((s) => s.exports)
  const reviews = useReview((s) => s.drafts)
  const runtime = useRuntime()
  const builds = useBuilds().data
  const dismissed = useActivityCenter((s) => s.dismissed)

  return useMemo(
    () =>
      collectActivities({
        jobs,
        threads,
        variants: { build: variantBuild, lanes: variantLanes, round: variantRound },
        renderExports,
        reviews,
        runtime,
        builds: builds ?? EMPTY_BUILDS,
        currentBuild,
        dismissed
      }),
    [
      jobs,
      threads,
      variantBuild,
      variantLanes,
      variantRound,
      renderExports,
      reviews,
      runtime,
      builds,
      currentBuild,
      dismissed
    ]
  )
}
