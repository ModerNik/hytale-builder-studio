// Shared statistical and comparison primitives for reproducible local performance benchmarks.
// Pure TypeScript with no Electron/DOM dependency so it runs identically in Node scripts and Vitest.
import type { PerfHardware } from './api'

export type MetricDirection = 'lower-is-better' | 'higher-is-better'
export type BenchSuite = 'startup' | 'workspace' | 'viewer' | 'agent' | 'all'
export type BenchProduct = 'minecraft' | 'hytale'
export type ComparisonVerdict = 'improved' | 'regressed' | 'unchanged' | 'noisy'

export interface BenchHardware extends PerfHardware {
  gitCommit?: string
  gitBranch?: string
  gitDirty?: boolean
}

export interface SampleStats {
  count: number
  min: number
  median: number
  mean: number
  p95: number
  max: number
  stddev: number
  /** Coefficient of variation ((stddev / mean) * 100). Measures run-to-run variability. */
  cvPct: number
  samples: number[]
}

export interface BenchMetric {
  name: string
  unit: string
  direction: MetricDirection
  /** First cold run measured separately before warm-up and repeated samples. */
  cold?: number
  /** Repeated warm samples after warm-up. */
  warm: SampleStats
  notes?: string
}

export interface BenchScenarioResult {
  id: string
  title: string
  params?: Record<string, string | number | boolean>
  metrics: BenchMetric[]
}

export interface BenchReport {
  schemaVersion: 1
  product: BenchProduct
  suite: BenchSuite
  timestamp: string
  hardware: BenchHardware
  config: {
    warmup: number
    samples: number
  }
  scenarios: BenchScenarioResult[]
}

export interface CompareOptions {
  /** Minimum relative change (%) required before flagging an improvement or regression. Default: 5%. */
  minEffectPct?: number
  /** Multiplier applied to observed pooled CV% to derive a noise floor. Default: 2. */
  noiseMultiplier?: number
  /** CV% threshold above which an inconclusive metric is flagged as `noisy`. Default: 15%. */
  maxCvPct?: number
}

export interface MetricComparison {
  scenarioId: string
  scenarioTitle: string
  metric: string
  unit: string
  direction: MetricDirection
  baselineCold?: number
  candidateCold?: number
  coldPctChange?: number
  baselineWarm: SampleStats
  candidateWarm: SampleStats
  delta: number
  pctChange: number
  pooledCvPct: number
  noiseFloorPct: number
  verdict: ComparisonVerdict
}

export interface ComparisonReport {
  baselineTimestamp: string
  candidateTimestamp: string
  hardwareWarnings: string[]
  options: Required<CompareOptions>
  comparisons: MetricComparison[]
  summary: Record<ComparisonVerdict, number>
}

const round = (n: number, digits = 3): number => {
  if (!Number.isFinite(n)) return 0
  const factor = 10 ** digits
  return Math.round(n * factor) / factor
}

/** Deterministic seeded PRNG (Mulberry32) for fixed synthetic fixtures. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Linear-interpolated percentile (p in 0..100) on a sorted ascending array. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]
  const clamped = Math.max(0, Math.min(100, p))
  const rank = (clamped / 100) * (sorted.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo)
}

/** Computes min, median, mean, p95, max, sample stddev, and CV% for a list of measurements. */
export function summarizeSamples(raw: readonly number[]): SampleStats {
  const samples = raw.filter((v) => Number.isFinite(v))
  if (samples.length === 0) {
    return {
      count: 0,
      min: 0,
      median: 0,
      mean: 0,
      p95: 0,
      max: 0,
      stddev: 0,
      cvPct: 0,
      samples: []
    }
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const mean = samples.reduce((sum, v) => sum + v, 0) / samples.length
  const variance =
    samples.length > 1
      ? samples.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (samples.length - 1)
      : 0
  const stddev = Math.sqrt(variance)
  const cvPct = Math.abs(mean) > 1e-9 ? (stddev / Math.abs(mean)) * 100 : 0
  return {
    count: samples.length,
    min: round(sorted[0]),
    median: round(percentile(sorted, 50)),
    mean: round(mean),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1]),
    stddev: round(stddev),
    cvPct: round(cvPct, 2),
    samples: samples.map((v) => round(v))
  }
}

/** Runs one cold measurement (optional), `warmup` unmeasured iterations, and `samples` measured iterations. */
export async function measureMetric(opts: {
  name: string
  unit: string
  direction: MetricDirection
  warmup: number
  samples: number
  measureCold?: boolean
  notes?: string
  run: (phase: 'cold' | 'warmup' | 'warm', index: number) => Promise<number> | number
}): Promise<BenchMetric> {
  const warmup = Math.max(0, Math.floor(opts.warmup))
  const samples = Math.max(1, Math.floor(opts.samples))
  let cold: number | undefined
  if (opts.measureCold !== false) {
    cold = round(await opts.run('cold', 0))
  }
  for (let i = 0; i < warmup; i++) {
    await opts.run('warmup', i)
  }
  const warmSamples: number[] = []
  for (let i = 0; i < samples; i++) {
    warmSamples.push(await opts.run('warm', i))
  }
  return {
    name: opts.name,
    unit: opts.unit,
    direction: opts.direction,
    ...(cold !== undefined ? { cold } : {}),
    warm: summarizeSamples(warmSamples),
    ...(opts.notes ? { notes: opts.notes } : {})
  }
}

/** Aggregates multiple single-round BenchReports (e.g. from paired interleaved A/B runs) into one report. */
export function mergeReports(reports: readonly BenchReport[]): BenchReport {
  if (reports.length === 0) throw new Error('Cannot merge an empty list of benchmark reports.')
  const first = reports[0]
  const scenarioOrder: string[] = []
  const scenarioMap = new Map<
    string,
    {
      title: string
      params?: Record<string, string | number | boolean>
      metricOrder: string[]
      metrics: Map<
        string,
        {
          unit: string
          direction: MetricDirection
          notes?: string
          coldValues: number[]
          warmSamples: number[]
        }
      >
    }
  >()

  for (const report of reports) {
    for (const scenario of report.scenarios) {
      let bucket = scenarioMap.get(scenario.id)
      if (!bucket) {
        scenarioOrder.push(scenario.id)
        bucket = {
          title: scenario.title,
          params: scenario.params,
          metricOrder: [],
          metrics: new Map()
        }
        scenarioMap.set(scenario.id, bucket)
      }
      for (const metric of scenario.metrics) {
        let entry = bucket.metrics.get(metric.name)
        if (!entry) {
          bucket.metricOrder.push(metric.name)
          entry = {
            unit: metric.unit,
            direction: metric.direction,
            notes: metric.notes,
            coldValues: [],
            warmSamples: []
          }
          bucket.metrics.set(metric.name, entry)
        }
        if (metric.cold !== undefined) entry.coldValues.push(metric.cold)
        entry.warmSamples.push(...metric.warm.samples)
      }
    }
  }

  return {
    ...first,
    timestamp: reports[reports.length - 1].timestamp,
    config: {
      warmup: first.config.warmup,
      samples: reports.reduce((sum, r) => sum + r.config.samples, 0)
    },
    scenarios: scenarioOrder.map((id) => {
      const bucket = scenarioMap.get(id)!
      return {
        id,
        title: bucket.title,
        ...(bucket.params ? { params: bucket.params } : {}),
        metrics: bucket.metricOrder.map((name) => {
          const entry = bucket.metrics.get(name)!
          const cold =
            entry.coldValues.length > 0 ? summarizeSamples(entry.coldValues).median : undefined
          return {
            name,
            unit: entry.unit,
            direction: entry.direction,
            ...(cold !== undefined ? { cold } : {}),
            warm: summarizeSamples(entry.warmSamples),
            ...(entry.notes ? { notes: entry.notes } : {})
          }
        })
      }
    })
  }
}

/** Compares a candidate benchmark report against a baseline using observed variability (CV%) as noise floor. */
export function compareReports(
  baseline: BenchReport,
  candidate: BenchReport,
  options: CompareOptions = {}
): ComparisonReport {
  const resolved: Required<CompareOptions> = {
    minEffectPct: options.minEffectPct ?? 5,
    noiseMultiplier: options.noiseMultiplier ?? 2,
    maxCvPct: options.maxCvPct ?? 15
  }

  const hardwareWarnings: string[] = []
  if (baseline.product !== candidate.product) {
    hardwareWarnings.push(`Product mismatch: ${baseline.product} vs ${candidate.product}`)
  }
  if (baseline.hardware.platform !== candidate.hardware.platform) {
    hardwareWarnings.push(
      `Platform mismatch: ${baseline.hardware.platform} vs ${candidate.hardware.platform}`
    )
  }
  if (baseline.hardware.arch !== candidate.hardware.arch) {
    hardwareWarnings.push(`Arch mismatch: ${baseline.hardware.arch} vs ${candidate.hardware.arch}`)
  }
  if (baseline.hardware.cpuModel !== candidate.hardware.cpuModel) {
    hardwareWarnings.push(
      `CPU mismatch: "${baseline.hardware.cpuModel}" vs "${candidate.hardware.cpuModel}"`
    )
  }
  if (baseline.hardware.nodeVersion !== candidate.hardware.nodeVersion) {
    hardwareWarnings.push(
      `Node version mismatch: ${baseline.hardware.nodeVersion} vs ${candidate.hardware.nodeVersion}`
    )
  }

  const candidateByKey = new Map<string, { scenario: BenchScenarioResult; metric: BenchMetric }>()
  for (const scenario of candidate.scenarios) {
    for (const metric of scenario.metrics) {
      candidateByKey.set(`${scenario.id}::${metric.name}`, { scenario, metric })
    }
  }

  const comparisons: MetricComparison[] = []
  const summary: Record<ComparisonVerdict, number> = {
    improved: 0,
    regressed: 0,
    unchanged: 0,
    noisy: 0
  }

  for (const scenario of baseline.scenarios) {
    for (const baseMetric of scenario.metrics) {
      const match = candidateByKey.get(`${scenario.id}::${baseMetric.name}`)
      if (!match) continue
      const candMetric = match.metric
      const baseMed = baseMetric.warm.median
      const candMed = candMetric.warm.median
      const delta = round(candMed - baseMed)
      const pctChange =
        Math.abs(baseMed) > 1e-9
          ? round(((candMed - baseMed) / Math.abs(baseMed)) * 100, 2)
          : Math.abs(candMed) > 1e-9
            ? 100
            : 0
      const coldPctChange =
        baseMetric.cold !== undefined &&
        candMetric.cold !== undefined &&
        Math.abs(baseMetric.cold) > 1e-9
          ? round(((candMetric.cold - baseMetric.cold) / Math.abs(baseMetric.cold)) * 100, 2)
          : undefined

      const pooledCvPct = round(Math.max(baseMetric.warm.cvPct, candMetric.warm.cvPct), 2)
      const noiseFloorPct = round(
        Math.max(resolved.minEffectPct, pooledCvPct * resolved.noiseMultiplier),
        2
      )

      const absPct = Math.abs(pctChange)
      const isBetter =
        baseMetric.direction === 'lower-is-better' ? candMed < baseMed : candMed > baseMed

      let verdict: ComparisonVerdict
      if (absPct >= noiseFloorPct) {
        verdict = isBetter ? 'improved' : 'regressed'
      } else if (pooledCvPct > resolved.maxCvPct) {
        verdict = 'noisy'
      } else {
        verdict = 'unchanged'
      }

      summary[verdict]++
      comparisons.push({
        scenarioId: scenario.id,
        scenarioTitle: scenario.title,
        metric: baseMetric.name,
        unit: baseMetric.unit,
        direction: baseMetric.direction,
        ...(baseMetric.cold !== undefined ? { baselineCold: baseMetric.cold } : {}),
        ...(candMetric.cold !== undefined ? { candidateCold: candMetric.cold } : {}),
        ...(coldPctChange !== undefined ? { coldPctChange } : {}),
        baselineWarm: baseMetric.warm,
        candidateWarm: candMetric.warm,
        delta,
        pctChange,
        pooledCvPct,
        noiseFloorPct,
        verdict
      })
    }
  }

  return {
    baselineTimestamp: baseline.timestamp,
    candidateTimestamp: candidate.timestamp,
    hardwareWarnings,
    options: resolved,
    comparisons,
    summary
  }
}

export function formatValue(value: number, unit: string): string {
  const digits = Math.abs(value) >= 100 ? 1 : Math.abs(value) >= 10 ? 2 : 3
  return `${round(value, digits)} ${unit}`
}

export function formatReportMarkdown(report: BenchReport): string {
  const lines: string[] = [
    `# Benchmark Report — ${report.product} (${report.suite})`,
    '',
    `- **Timestamp:** ${report.timestamp}`,
    `- **Hardware:** ${report.hardware.cpuModel} (${report.hardware.cpuCores} cores, ${report.hardware.totalMemoryMB} MB RAM) · ${report.hardware.platform}/${report.hardware.arch} · Node ${report.hardware.nodeVersion}${report.hardware.electronVersion ? ` · Electron ${report.hardware.electronVersion}` : ''}`,
    ...(report.hardware.gitCommit
      ? [
          `- **Git:** \`${report.hardware.gitCommit}\`${report.hardware.gitBranch ? ` (${report.hardware.gitBranch})` : ''}${report.hardware.gitDirty ? ' [dirty]' : ''}`
        ]
      : []),
    `- **Sampling:** warmup=${report.config.warmup}, samples=${report.config.samples}`,
    ''
  ]

  for (const scenario of report.scenarios) {
    lines.push(`## ${scenario.title} (\`${scenario.id}\`)`)
    lines.push('')
    lines.push('| Metric | Cold | Warm median | Warm p95 | Min–Max | CV% |')
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |')
    for (const m of scenario.metrics) {
      const cold = m.cold !== undefined ? formatValue(m.cold, m.unit) : '—'
      const med = formatValue(m.warm.median, m.unit)
      const p95 = formatValue(m.warm.p95, m.unit)
      const range = `${round(m.warm.min, 2)}–${round(m.warm.max, 2)} ${m.unit}`
      lines.push(
        `| ${m.name} | ${cold} | ${med} | ${p95} | ${range} | ${m.warm.cvPct.toFixed(1)}% |`
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

export function formatComparisonMarkdown(report: ComparisonReport): string {
  const lines: string[] = [
    '# Benchmark Comparison',
    '',
    `- **Baseline:** ${report.baselineTimestamp}`,
    `- **Candidate:** ${report.candidateTimestamp}`,
    `- **Noise model:** minEffect=${report.options.minEffectPct}%, noiseMultiplier=${report.options.noiseMultiplier}×CV, noisyCV>${report.options.maxCvPct}%`,
    `- **Summary:** ${report.summary.improved} improved · ${report.summary.regressed} regressed · ${report.summary.unchanged} unchanged · ${report.summary.noisy} noisy`,
    ''
  ]

  if (report.hardwareWarnings.length > 0) {
    lines.push('> **Hardware / environment warnings:**')
    for (const w of report.hardwareWarnings) lines.push(`> - ${w}`)
    lines.push('')
  }

  lines.push(
    '| Scenario | Metric | Cold Δ | Baseline (med ± CV%) | Candidate (med ± CV%) | Warm Δ | Noise floor | Verdict |'
  )
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |')
  for (const c of report.comparisons) {
    const sign = c.pctChange > 0 ? '+' : ''
    const coldCell =
      c.coldPctChange !== undefined
        ? `${c.coldPctChange > 0 ? '+' : ''}${c.coldPctChange.toFixed(1)}%`
        : '—'
    lines.push(
      `| ${c.scenarioId} | ${c.metric} | ${coldCell} | ${formatValue(c.baselineWarm.median, c.unit)} (±${c.baselineWarm.cvPct.toFixed(1)}%) | ${formatValue(c.candidateWarm.median, c.unit)} (±${c.candidateWarm.cvPct.toFixed(1)}%) | ${sign}${c.pctChange.toFixed(1)}% | ±${c.noiseFloorPct.toFixed(1)}% | ${c.verdict} |`
    )
  }
  lines.push('')
  return lines.join('\n')
}
