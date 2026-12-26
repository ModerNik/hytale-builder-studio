import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { BuildSummary } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { useBuilds } from '@/entities/build/model/builds'
import { cancelJob } from '@/entities/job/model/jobs'
import { runJob, useRunOptions } from '@/entities/job/model/run'
import { cancelReview } from '@/entities/review/model/review'
import { cancelRuntime, installRuntime } from '@/entities/availability/model/runtime'
import { activate, interruptThread, useAgentPrefs } from '@/features/agent-chat/model/agent'
import { stopVariantLane } from '@/features/agent-chat/model/variants'
import { cancelRenderExport } from '@/features/render-studio/model/exports'
import { openRenderStudio } from '@/features/render-studio/model/store'
import type { ActivityItem } from './activity'
import { useActivityCenter } from './store'

const EMPTY_BUILDS: readonly Pick<BuildSummary, 'name' | 'displayName'>[] = []

export interface ActivityActions {
  onNavigate: (item: ActivityItem) => void
  onCancel: (item: ActivityItem) => void
  onRetry: (item: ActivityItem) => void
  onDismiss: (item: ActivityItem) => void
  onClearFinished: (items: readonly ActivityItem[]) => void
}

export function useActivityActions(
  currentBuild: string | null,
  chatEnabled = true
): ActivityActions {
  const navigate = useNavigate()
  const setOpen = useActivityCenter((s) => s.setOpen)
  const dismiss = useActivityCenter((s) => s.dismiss)
  const dismissMany = useActivityCenter((s) => s.dismissMany)
  const requestActivityDock = useActivityCenter((s) => s.requestActivityDock)
  const builds = useBuilds().data ?? EMPTY_BUILDS

  const onNavigate = (item: ActivityItem): void => {
    const t = item.target
    setOpen(false)
    switch (t.kind) {
      case 'workspace':
        if (t.openActivity) requestActivityDock(t.build)
        void navigate({ to: '/build/$name', params: { name: t.build } })
        return
      case 'chat': {
        activate(t.threadId)
        const targetBuild = t.build ?? currentBuild ?? builds[0]?.name
        if (targetBuild && (targetBuild !== currentBuild || !chatEnabled)) {
          void navigate({ to: '/build/$name', params: { name: targetBuild } })
        }
        useAgentPrefs.setState({ open: true })
        return
      }
      case 'variants':
        void navigate({ to: '/build/$name/variants', params: { name: t.build } })
        return
      case 'review':
        void navigate({ to: '/build/$name/review', params: { name: t.build } })
        return
      case 'render':
        if (t.outputPath) {
          void studio.render.reveal(t.outputPath).catch((e) => toast.error(String(e)))
        } else {
          openRenderStudio({ build: t.build, versionPath: t.versionPath ?? undefined })
        }
        return
      case 'settings':
        void navigate({ to: '/settings', search: { section: t.section } })
        return
    }
  }

  const onCancel = (item: ActivityItem): void => {
    if (!item.canCancel) return
    const meta = item.meta
    if (item.kind === 'job' && meta?.jobId !== undefined) {
      cancelJob(meta.jobId)
      return
    }
    if ((item.kind === 'agent' || item.kind === 'approval') && meta?.threadId) {
      void interruptThread(meta.threadId)
      return
    }
    if ((item.kind === 'variant' || item.kind === 'approval') && item.build && meta?.lane) {
      void stopVariantLane(item.build, meta.lane)
      return
    }
    if (item.kind === 'render' && meta?.exportId) {
      cancelRenderExport(meta.exportId)
      return
    }
    if (item.kind === 'review' && item.build && meta?.requestId) {
      void cancelReview(item.build, meta.requestId).catch((e) => toast.error(String(e)))
      return
    }
    if (item.kind === 'runtime') {
      cancelRuntime()
    }
  }

  const onRetry = (item: ActivityItem): void => {
    const meta = item.meta
    if (
      item.kind === 'job' &&
      item.build &&
      (meta?.jobPart === 'proto' || meta?.jobPart === 'check')
    ) {
      const opts = useRunOptions.getState().byBuild[item.build] ?? {}
      void runJob(item.build, meta.jobPart, opts)
      return
    }
    if (item.kind === 'runtime' && meta?.runtimeAction) {
      void installRuntime(meta.runtimeAction)
      return
    }
    if (item.kind === 'render' && item.build) {
      setOpen(false)
      openRenderStudio({
        build: item.build,
        versionPath:
          item.target.kind === 'render' ? (item.target.versionPath ?? undefined) : undefined
      })
    }
  }

  const onDismiss = (item: ActivityItem): void => {
    if (item.dismissible) dismiss(item.id)
  }

  const onClearFinished = (items: readonly ActivityItem[]): void => {
    dismissMany(items.filter((i) => i.dismissible).map((i) => i.id))
  }

  return { onNavigate, onCancel, onRetry, onDismiss, onClearFinished }
}
