// The job stream from the main process as a zustand store.
import { create } from 'zustand'
import { type Job, type JobUpdate, type McbEvent } from '@shared/api'
import { MAX_JOB_LOG, MAX_JOBS } from '@shared/constants'
import { studio } from '@/shared/api/studio'

interface JobStore {
  jobs: Job[] // newest first
  // running jobs' output, kept out of `jobs` so a log batch doesn't re-render every job list
  logs: Record<number, string[]>
  apply(u: JobUpdate): void
}

export const useJobs = create<JobStore>((set) => ({
  jobs: [],
  logs: {},
  apply: (u) =>
    set(({ jobs, logs }) => {
      if (u.kind === 'start')
        return { jobs: [u.job, ...jobs.filter((j) => j.id !== u.id)].slice(0, MAX_JOBS) }
      const existing = jobs.find((j) => j.id === u.id)
      // Ignore stale log, stage, or duplicate end events for a job that already finished.
      if (existing && existing.state !== 'running') return { jobs, logs }
      if (u.kind === 'log') {
        const log = logs[u.id] ?? existing?.log ?? []
        return { logs: { ...logs, [u.id]: [...log, ...u.lines].slice(-MAX_JOB_LOG) } }
      }
      const { [u.id]: log, ...rest } = logs
      return {
        logs: u.kind === 'end' ? rest : logs,
        jobs: jobs.map((j) => {
          if (j.id !== u.id) return j
          if (u.kind === 'event')
            return {
              ...j,
              events: [...j.events, u.event],
              stage: u.event.event === 'stage' ? u.event.name : j.stage
            }
          return { ...j, log: log ?? j.log, state: u.state, code: u.code, ended: Date.now() }
        })
      }
    })
}))

/** Merge an initial jobs.list() snapshot with any live updates that arrived while list() was in flight. */
export function mergeJobsSnapshot(current: Job[], snapshot: Job[]): Job[] {
  const byId = new Map<number, Job>()
  for (const j of snapshot) byId.set(j.id, j)
  for (const j of current) {
    const snap = byId.get(j.id)
    if (!snap) {
      byId.set(j.id, j)
    } else {
      const liveFresher =
        (j.state !== 'running' && snap.state === 'running') ||
        j.events.length > snap.events.length ||
        j.log.length > snap.log.length
      byId.set(j.id, liveFresher ? j : snap)
    }
  }
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, MAX_JOBS)
}

void studio.jobs
  .list()
  .then((snapshot) => useJobs.setState((s) => ({ jobs: mergeJobsSnapshot(s.jobs, snapshot) })))
studio.jobs.onUpdate((u) => {
  useJobs.getState().apply(u)
})

/** The newest job of a build, and what its events say. */
export function lastOf(job: Job | undefined): {
  [K in 'wrote' | 'sheet' | 'lint' | 'blocks' | 'done' | 'bill']:
    Extract<McbEvent, { event: K }> | undefined
} {
  const ev = <E extends Job['events'][number]['event']>(
    name: E
  ): Extract<McbEvent, { event: E }> | undefined =>
    job?.events.findLast((e) => e.event === name) as
      Extract<Job['events'][number], { event: E }> | undefined
  return {
    wrote: ev('wrote'),
    sheet: ev('sheet'),
    lint: ev('lint'),
    blocks: ev('blocks'),
    done: ev('done'),
    bill: ev('bill')
  }
}

/** What a job's part is called in status lines and toasts. */
export const PART_LABEL: Record<Job['spec']['part'], string> = {
  proto: 'Draft generation',
  check: 'Build check',
  full: 'Full build',
  dump: 'Layer export'
}

export const cancelJob = (id: number): void => void studio.jobs.cancel(id)
