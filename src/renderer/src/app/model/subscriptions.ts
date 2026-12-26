// The app-wide listeners: review requests, show / show_sheet, the MCP status report, update, job and runtime toasts.
import { useCallback, useEffect } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { BuildSummary, ReviewRequest } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { useShow } from '@/entities/build/model/builds'
import { PART_LABEL, useJobs } from '@/entities/job/model/jobs'
import { useReview } from '@/entities/review/model/review'
import { RUNTIME_ACTION_LABEL, useRuntime } from '@/entities/availability/model/runtime'
import { openSheetViewer } from '@/features/render-studio/model/store'
import { activityNotifier } from '@/widgets/activity-center/model/notifications'
import { useActivityCenter } from '@/widgets/activity-center/model/store'
import { BUILD_ROUTE } from './screens'

const buildLabel = (id: string): string =>
  queryClient.getQueryData<BuildSummary[]>(['builds'])?.find((b) => b.name === id)?.displayName ||
  id

/** Mounted once by the Shell: `pathname` is the current route, `current` the open build's name. */
export function useAppSubscriptions(pathname: string, current: string | null): void {
  const navigate = useNavigate()
  const router = useRouter()
  // several builds run at once: one in the background must not take the screen from the one in use
  const onOtherBuild = useCallback(
    (build: string): boolean => {
      const open = BUILD_ROUTE.exec(router.state.location.pathname)?.[1]
      return !!open && decodeURIComponent(open) !== build
    },
    [router]
  )

  // the agent asked for a review (MCP request_review): open it, also for requests made before a reload
  useEffect(() => {
    let active = true
    const show = (r: ReviewRequest): void => {
      if (!active) return
      if (r.id && !activityNotifier.markReviewRequested(r.id)) return
      useReview.getState().open(r)
      const open = (): void =>
        void navigate({ to: '/build/$name/review', params: { name: r.build } })
      const elsewhere = onOtherBuild(r.build)
      if (!elsewhere) open()
      toast(`The agent asks for a review of ${buildLabel(r.build)}`, {
        ...(r.id ? { id: `review:${r.id}` } : {}),
        description: r.question,
        ...(elsewhere && { action: { label: 'Review', onClick: open } })
      })
    }
    const stopRequest = studio.review.onRequest(show)
    const stopClosed = studio.review.onClosed((id) => {
      activityNotifier.forgetReview(id)
      for (const [build, draft] of Object.entries(useReview.getState().drafts))
        if (draft.requestId === id) useReview.getState().set(build, { requestId: null })
    })
    void studio.review.pending().then((rs) => {
      if (!active) return
      rs.forEach(show)
    })
    return () => {
      active = false
      stopRequest()
      stopClosed()
    }
  }, [navigate, onOtherBuild])

  // the agent asked to show a file (MCP show) or a sheet (show_sheet): the workspace picks it up from useShow
  useEffect(() => {
    const present = (build: string, what: string, open: () => void): void => {
      if (!onOtherBuild(build)) return open()
      toast(`${buildLabel(build)}: ${what} ready`, {
        id: `show:${build}:${what}`,
        action: { label: 'Show', onClick: open }
      })
    }
    const offShow = studio.app.onShow(({ path, build }) =>
      present(build, 'new version', () => {
        useShow.setState({ path, sheet: null, t: Date.now() })
        void navigate({ to: '/build/$name', params: { name: build } })
      })
    )
    const offSheet = studio.app.onSheet(({ path, build }) =>
      present(build, 'render sheet', () => openSheetViewer({ build, path, mtime: Date.now() }))
    )
    return () => {
      offShow()
      offSheet()
    }
  }, [navigate, onOtherBuild])

  // MCP status(): the workspace and review screens report their own state, every other screen just its route
  useEffect(() => {
    if (!/^\/build\/[^/]+(\/review)?$/.test(pathname))
      studio.app.report({
        build: current,
        version: null,
        tab: pathname,
        pick: null,
        parts: [],
        review: null
      })
  }, [pathname, current])

  // a new version finished downloading in the background (main/updater.ts)
  useEffect(
    () =>
      studio.updater.onState((s) => {
        if (s.s === 'ready')
          toast(`Hytale Builder Studio ${s.version} is ready`, {
            id: 'update',
            duration: Infinity,
            action: { label: 'Restart to update', onClick: () => void studio.updater.install() }
          })
      }),
    []
  )

  // toast job ends (deduplicated across stale/duplicate end events)
  useEffect(() => {
    activityNotifier.seedTerminalJobs(
      useJobs
        .getState()
        .jobs.filter((j) => j.state !== 'running')
        .map((j) => j.id)
    )
    return studio.jobs.onUpdate((u) => {
      if (u.kind !== 'end') return
      if (!activityNotifier.markJobTerminal(u.id, u.state)) return
      const job = useJobs.getState().jobs.find((j) => j.id === u.id)
      const what = job
        ? `${PART_LABEL[job.spec.part]}: ${buildLabel(job.spec.build)}`
        : 'Build activity'
      if (u.state === 'done') toast.success(`${what} complete`, { id: `job:${u.id}` })
      else if (u.state === 'failed')
        toast.error(`${what} failed`, {
          id: `job:${u.id}`,
          description:
            'Open activity details in the build or Activity center to see what happened.',
          action: {
            label: 'Activity',
            onClick: () => useActivityCenter.getState().setOpen(true)
          }
        })
    })
  }, [])

  // Notify once when a runtime setup run completes or fails, regardless of which surface started it.
  useEffect(
    () =>
      useRuntime.subscribe((s) => {
        if (s.status !== 'done' && s.status !== 'failed') return
        if (!activityNotifier.markRuntimeTerminal(s.runId, s.status)) return
        const name = s.action ? RUNTIME_ACTION_LABEL[s.action] : 'Build tools'
        if (s.status === 'done') {
          toast.success(`${name} installed`, { id: `runtime:${s.runId}` })
        } else {
          toast.error(`${name} wasn’t installed`, {
            id: `runtime:${s.runId}`,
            description: s.error ?? 'Open Background activity or Tool settings to retry.',
            action: {
              label: 'Activity',
              onClick: () => useActivityCenter.getState().setOpen(true)
            }
          })
        }
      }),
    []
  )
}
