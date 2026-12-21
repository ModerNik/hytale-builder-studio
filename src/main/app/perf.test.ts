import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppMetrics: () => [
      {
        type: 'Browser',
        name: 'Main',
        pid: 100,
        cpu: { percentCPUUsage: 4.56 },
        memory: { workingSetSize: 120000, privateBytes: 90000 }
      }
    ]
  }
}))

describe('main perf sampler', () => {
  afterEach(async () => {
    const { perfResetIpc } = await import('./perf')
    perfResetIpc()
  })

  it('tracks marks once, estimates byte sizes, aggregates IPC stats and reports hardware', async () => {
    const { perfByteLength, perfHardware, perfMark, perfRecordIpc, perfResetIpc, perfSample } =
      await import('./perf')

    perfMark('app-ready')
    const first = perfSample().marks['app-ready']
    expect(typeof first).toBe('number')
    perfMark('app-ready')
    expect(perfSample().marks['app-ready']).toBe(first)

    expect(perfByteLength(undefined)).toBe(0)
    expect(perfByteLength('hello')).toBe(5)
    expect(perfByteLength(new Uint8Array(16))).toBe(16)
    expect(perfByteLength({ a: 1 })).toBe(7)

    perfRecordIpc('builds:list', 12.34, 4096)
    perfRecordIpc('builds:list', 25.5, 8192)
    const sample = perfSample()
    expect(sample.ipc?.['builds:list']).toEqual({
      count: 2,
      totalMs: 37.84,
      maxMs: 25.5,
      bytes: 12288
    })
    expect(sample.hardware).toEqual(perfHardware())
    expect(sample.hardware?.cpuCores).toBeGreaterThan(0)
    expect(sample.processes[0]).toMatchObject({ type: 'Browser', cpu: 4.6, workingSetKB: 120000 })

    perfResetIpc()
    expect(perfSample().ipc).toEqual({})
  })
})
