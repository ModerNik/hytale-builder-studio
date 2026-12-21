import { describe, expect, it } from 'vitest'
import {
  compareReports,
  formatComparisonMarkdown,
  formatReportMarkdown,
  measureMetric,
  mergeReports,
  mulberry32,
  percentile,
  summarizeSamples,
  type BenchHardware,
  type BenchReport
} from './perf-bench'

const HW: BenchHardware = {
  platform: 'win32',
  arch: 'x64',
  osRelease: '10.0.26100',
  cpuModel: 'Test CPU',
  cpuCores: 8,
  totalMemoryMB: 32768,
  nodeVersion: '24.14.1'
}

function makeReport(samples: number[], overrides: Partial<BenchReport> = {}): BenchReport {
  return {
    schemaVersion: 1,
    product: 'hytale',
    suite: 'agent',
    timestamp: '2026-12-21T10:00:00.000Z',
    hardware: HW,
    config: { warmup: 2, samples: samples.length },
    scenarios: [
      {
        id: 'reduce-800',
        title: 'Transcript reduce (800 turns)',
        metrics: [
          {
            name: 'duration',
            unit: 'ms',
            direction: 'lower-is-better',
            cold: samples[0] * 1.2,
            warm: summarizeSamples(samples)
          }
        ]
      }
    ],
    ...overrides
  }
}

describe('perf-bench statistics and comparison', () => {
  it('produces deterministic sequences from mulberry32', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
  })

  it('computes percentiles, median, mean, stddev and CV%', () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30)
    expect(percentile([10, 20, 30, 40, 50], 95)).toBe(48)
    const stats = summarizeSamples([10, 12, 11, 13, 14])
    expect(stats.count).toBe(5)
    expect(stats.min).toBe(10)
    expect(stats.median).toBe(12)
    expect(stats.mean).toBe(12)
    expect(stats.max).toBe(14)
    expect(stats.stddev).toBeCloseTo(1.581, 2)
    expect(stats.cvPct).toBeCloseTo(13.18, 1)
  })

  it('measures cold, warmup and warm phases separately', async () => {
    const phases: string[] = []
    const metric = await measureMetric({
      name: 'parse',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup: 2,
      samples: 3,
      run: (phase, index) => {
        phases.push(`${phase}:${index}`)
        return phase === 'cold' ? 50 : 10 + index
      }
    })
    expect(phases).toEqual(['cold:0', 'warmup:0', 'warmup:1', 'warm:0', 'warm:1', 'warm:2'])
    expect(metric.cold).toBe(50)
    expect(metric.warm.samples).toEqual([10, 11, 12])
    expect(metric.warm.median).toBe(11)
  })

  it('flags regressions, improvements, unchanged and noisy runs using observed variability', () => {
    const base = makeReport([100, 101, 99, 100, 100])
    const faster = makeReport([70, 71, 69, 70, 70])
    const slower = makeReport([130, 131, 129, 130, 130])
    const same = makeReport([101, 102, 100, 101, 100])
    const noisy = makeReport([70, 100, 130, 85, 115])

    expect(compareReports(base, faster).comparisons[0].verdict).toBe('improved')
    expect(compareReports(base, slower).comparisons[0].verdict).toBe('regressed')
    expect(compareReports(base, same).comparisons[0].verdict).toBe('unchanged')
    expect(compareReports(base, noisy).comparisons[0].verdict).toBe('noisy')
  })

  it('warns on hardware mismatches and merges paired rounds', () => {
    const r1 = makeReport([10, 11], { timestamp: '2026-12-21T10:00:00.000Z' })
    const r2 = makeReport([12, 13], { timestamp: '2026-12-21T10:01:00.000Z' })
    const merged = mergeReports([r1, r2])
    expect(merged.scenarios[0].metrics[0].warm.samples).toEqual([10, 11, 12, 13])

    const otherHw = makeReport([10, 11], { hardware: { ...HW, cpuModel: 'Other CPU' } })
    const cmp = compareReports(r1, otherHw)
    expect(cmp.hardwareWarnings).toHaveLength(1)
    expect(formatReportMarkdown(merged)).toContain('Transcript reduce (800 turns)')
    expect(formatComparisonMarkdown(cmp)).toContain('Hardware / environment warnings')
  })
})
