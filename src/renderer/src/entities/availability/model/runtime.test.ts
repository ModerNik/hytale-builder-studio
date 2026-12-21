import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const api: object = new Proxy(() => Promise.resolve({ busy: false, stage: 'idle' }), {
    get: () => api
  })
  Object.assign(globalThis, { window: { studio: api, location: {} } })
})

const { INITIAL_RUNTIME_ACTIVITY, reduceRuntimeState } = await import('./runtime')

describe('reduceRuntimeState', () => {
  it('tracks start, byte progress, and completion cleanly across a run', () => {
    const s1 = reduceRuntimeState(
      INITIAL_RUNTIME_ACTIVITY,
      { busy: true, action: 'browser', stage: 'downloading', received: 0, total: 1000 },
      1_000
    )
    expect(s1.status).toBe('running')
    expect(s1.runId).toBe(1)
    expect(s1.action).toBe('browser')
    expect(s1.startedAt).toBe(1_000)

    const s2 = reduceRuntimeState(
      s1,
      { busy: true, action: 'browser', stage: 'downloading', received: 600, total: 1000 },
      1_500
    )
    expect(s2.runId).toBe(1)
    expect(s2.startedAt).toBe(1_000)
    expect(s2.state.received).toBe(600)

    const s3 = reduceRuntimeState(s2, { busy: false, stage: 'idle' }, 2_000)
    expect(s3.status).toBe('done')
    expect(s3.action).toBe('browser')
    expect(s3.endedAt).toBe(2_000)
    expect(s3.error).toBeNull()
  })

  it('distinguishes user cancellation from actionable failures', () => {
    const running = reduceRuntimeState(
      INITIAL_RUNTIME_ACTIVITY,
      { busy: true, action: 'engine', stage: 'downloading' },
      1_000
    )
    const canceled = reduceRuntimeState(
      { ...running, canceledByUser: true },
      { busy: false, stage: 'idle', error: 'Installation canceled' },
      1_500
    )
    expect(canceled.status).toBe('canceled')
    expect(canceled.error).toBeNull()

    const failed = reduceRuntimeState(
      running,
      { busy: false, stage: 'idle', error: 'HTTP 503' },
      1_600
    )
    expect(failed.status).toBe('failed')
    expect(failed.error).toBe('HTTP 503')
    expect(failed.action).toBe('engine')
  })
})
