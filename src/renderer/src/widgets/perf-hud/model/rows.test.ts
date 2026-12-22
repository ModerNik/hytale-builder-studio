import { describe, expect, it } from 'vitest'
import type { PerfSample } from '@shared/api'
import { frameStats, ipcRows, kb, mb, ms, processRows, tone } from './rows'

describe('perf-hud row helpers', () => {
  it('formats sizes, durations and threshold tones', () => {
    expect(mb(1048576 * 64)).toBe('64 MB')
    expect(kb(2048)).toBe('2.0 KB')
    expect(kb(1048576 * 2.5)).toBe('2.5 MB')
    expect(ms(4.25)).toBe('4.3 ms')
    expect(ms(42.8)).toBe('43 ms')
    expect(tone(10, 20, 50)).toBeUndefined()
    expect(tone(25, 20, 50)).toBe('warn')
    expect(tone(50, 20, 50)).toBe('bad')
  })

  it('summarizes frame p95 and dropped frames', () => {
    expect(frameStats([])).toEqual({ fps: 0, p95Ms: 0, worstMs: 0, dropped16: 0, dropped33: 0 })
    const stats = frameStats([16, 16, 16, 16, 22, 40])
    expect(stats.fps).toBe(6)
    expect(stats.worstMs).toBe(40)
    expect(stats.p95Ms).toBeGreaterThan(30)
    expect(stats.dropped16).toBe(2)
    expect(stats.dropped33).toBe(1)
  })

  it('aggregates process and IPC rows from a main perf sample', () => {
    const sample: PerfSample = {
      uptime: 1000,
      marks: { 'app-ready': 120 },
      mainHeapUsed: 32 * 1048576,
      processes: [
        { type: 'Browser', pid: 1, cpu: 2, workingSetKB: 102400 },
        { type: 'Tab', pid: 2, cpu: 10, workingSetKB: 204800 },
        { type: 'Tab', pid: 3, cpu: 5, workingSetKB: 102400 }
      ],
      ipc: {
        'builds:list': { count: 3, totalMs: 90, maxMs: 65, bytes: 204800 },
        'settings:get': { count: 1, totalMs: 2, maxMs: 2, bytes: 512 }
      }
    }
    const procs = processRows(sample)
    expect(procs.find((r) => r.label === 'Renderer ×2')?.value).toContain('15.0%')
    expect(procs[procs.length - 1].label).toBe('Total')

    const ipc = ipcRows(sample)
    expect(ipc[0]).toEqual({ label: 'Calls · payload', value: '4 · 200.5 KB' })
    expect(ipc[1]).toEqual({
      label: 'builds:list',
      value: '3× · 200.0 KB · max 65 ms',
      tone: 'warn'
    })
  })
})
