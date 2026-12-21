import { describe, expect, it, vi } from 'vitest'
import type { Job } from '@shared/api'

vi.mock('@/shared/api/studio', () => ({
  queryClient: { invalidateQueries: vi.fn() },
  studio: {
    jobs: {
      list: async () => [],
      onUpdate: () => () => {},
      cancel: async () => {}
    }
  }
}))

import { mergeJobsSnapshot, useJobs } from './jobs'

function makeJob(id: number, overrides: Partial<Job> = {}): Job {
  return {
    id,
    spec: { build: 'tower', part: 'proto' },
    state: 'running',
    code: null,
    started: id * 1000,
    log: [],
    events: [],
    ...overrides
  }
}

describe('mergeJobsSnapshot', () => {
  it('preserves live jobs and fresher terminal states when initial jobs.list() resolves late', () => {
    const snapshot = [
      makeJob(1, { state: 'done', code: 0 }),
      makeJob(2, { state: 'running', log: ['line 1'] })
    ]
    const live = [
      makeJob(3, { state: 'running', log: ['brand new'] }),
      makeJob(2, { state: 'done', code: 0, log: ['line 1', 'line 2'] })
    ]
    const merged = mergeJobsSnapshot(live, snapshot)
    expect(merged.map((j) => j.id)).toEqual([3, 2, 1])
    expect(merged.find((j) => j.id === 2)?.state).toBe('done')
    expect(merged.find((j) => j.id === 2)?.log).toEqual(['line 1', 'line 2'])
    expect(merged.find((j) => j.id === 3)?.log).toEqual(['brand new'])
  })

  it('ignores stale log and duplicate end updates after a job finishes', () => {
    const { apply } = useJobs.getState()
    apply({ id: 500, kind: 'start', job: makeJob(500, { log: ['start'] }) })
    apply({ id: 500, kind: 'end', state: 'canceled', code: null })
    apply({ id: 500, kind: 'log', lines: ['stale late output'] })
    apply({ id: 500, kind: 'end', state: 'failed', code: 1 })
    const after = useJobs.getState().jobs.find((j) => j.id === 500)!
    expect(after.state).toBe('canceled')
    expect(after.log).toEqual(['start'])
  })
})
