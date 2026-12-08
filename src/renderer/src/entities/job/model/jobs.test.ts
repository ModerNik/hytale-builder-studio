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

import { mergeJobsSnapshot } from './jobs'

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
})
