// Shared types, report helpers and base-vs-candidate comparison logic for automated application scenarios.
// Pure TypeScript with no Electron/DOM/fs dependency so it runs identically in Node scripts and Vitest.

export type ScenarioProduct = 'minecraft' | 'hytale'

export type ScenarioId =
  'onboarding' | 'draft-recovery' | 'review' | 'comparison' | 'editing' | 'export'

export const ALL_SCENARIO_IDS: readonly ScenarioId[] = [
  'onboarding',
  'draft-recovery',
  'review',
  'comparison',
  'editing',
  'export'
] as const

export type ScenarioStatus = 'passed' | 'failed' | 'skipped'
export type ScenarioComparisonVerdict = 'regressed' | 'improved' | 'unchanged'

export interface MilestoneRecord {
  id: string
  label: string
  elapsedMs: number
  detail?: string
}

export interface ScenarioDiagnosticBundle {
  dir: string
  screenshotPath?: string
  domSnapshotPath?: string
  stateSnapshotPath?: string
  consoleLogPath?: string
  mainLogPath?: string
  errorSummary: string
  consoleErrors: number
  pageErrors: number
}

export type ScenarioAssertionValue = string | number | boolean

export interface ScenarioResult {
  id: ScenarioId
  title: string
  status: ScenarioStatus
  durationMs: number
  milestones: MilestoneRecord[]
  assertions: Record<string, ScenarioAssertionValue>
  consoleErrors: number
  pageErrors: number
  error?: string
  diagnostics?: ScenarioDiagnosticBundle
}

export interface ScenarioEnvironment {
  platform: string
  arch: string
  osRelease: string
  nodeVersion: string
  electronVersion?: string
  gitCommit?: string
  gitBranch?: string
  gitDirty?: boolean
}

export interface ScenarioReportSummary {
  total: number
  passed: number
  failed: number
  skipped: number
  durationMs: number
}

export interface ScenarioReport {
  schemaVersion: 1
  product: ScenarioProduct
  timestamp: string
  environment: ScenarioEnvironment
  config: {
    replaySpec: string
    replaySpeed: number
    timeoutMs: number
  }
  summary: ScenarioReportSummary
  scenarios: ScenarioResult[]
}

export interface ScenarioCompareOptions {
  /** Relative duration increase (%) required before flagging a timing regression. Default: 35%. */
  timingRegressionPct?: number
  /** Minimum absolute duration increase (ms) required alongside relative increase. Default: 1000ms. */
  minTimingDeltaMs?: number
  /** Whether to treat timing slowdowns as regressions (in addition to status/milestone/assertion diffs). Default: false. */
  failOnTiming?: boolean
}

export interface AssertionDiff {
  key: string
  baseline: ScenarioAssertionValue | undefined
  candidate: ScenarioAssertionValue | undefined
}

export interface MilestoneDiff {
  id: string
  baselineMs?: number
  candidateMs?: number
  deltaMs?: number
  pctChange?: number
  kind: 'missing' | 'added' | 'slower' | 'faster' | 'reordered'
}

export interface ScenarioComparisonEntry {
  id: ScenarioId
  title: string
  baselineStatus: ScenarioStatus | 'missing'
  candidateStatus: ScenarioStatus | 'missing'
  baselineDurationMs: number | null
  candidateDurationMs: number | null
  durationDeltaMs: number | null
  durationPctChange: number | null
  assertionDiffs: AssertionDiff[]
  milestoneDiffs: MilestoneDiff[]
  reasons: string[]
  verdict: ScenarioComparisonVerdict
}

export interface ScenarioComparisonReport {
  baselineTimestamp: string
  candidateTimestamp: string
  product: ScenarioProduct
  environmentWarnings: string[]
  options: Required<ScenarioCompareOptions>
  entries: ScenarioComparisonEntry[]
  summary: {
    regressed: number
    improved: number
    unchanged: number
    overall: ScenarioComparisonVerdict
  }
}

const round = (n: number, digits = 1): number => {
  if (!Number.isFinite(n)) return 0
  const factor = 10 ** digits
  return Math.round(n * factor) / factor
}

export function isScenarioId(value: string): value is ScenarioId {
  return (ALL_SCENARIO_IDS as readonly string[]).includes(value)
}

export function summarizeScenarioResults(
  scenarios: readonly ScenarioResult[]
): ScenarioReportSummary {
  let passed = 0
  let failed = 0
  let skipped = 0
  let durationMs = 0
  for (const s of scenarios) {
    if (s.status === 'passed') passed++
    else if (s.status === 'failed') failed++
    else skipped++
    durationMs += Number.isFinite(s.durationMs) ? s.durationMs : 0
  }
  return {
    total: scenarios.length,
    passed,
    failed,
    skipped,
    durationMs: round(durationMs)
  }
}

export function compareScenarioReports(
  baseline: ScenarioReport,
  candidate: ScenarioReport,
  rawOptions?: ScenarioCompareOptions
): ScenarioComparisonReport {
  const options: Required<ScenarioCompareOptions> = {
    timingRegressionPct: rawOptions?.timingRegressionPct ?? 35,
    minTimingDeltaMs: rawOptions?.minTimingDeltaMs ?? 1000,
    failOnTiming: rawOptions?.failOnTiming ?? false
  }

  const environmentWarnings: string[] = []
  if (baseline.product !== candidate.product) {
    environmentWarnings.push(
      `Product mismatch: baseline=${baseline.product} vs candidate=${candidate.product}`
    )
  }
  if (
    baseline.environment.platform !== candidate.environment.platform ||
    baseline.environment.arch !== candidate.environment.arch
  ) {
    environmentWarnings.push(
      `Platform mismatch: ${baseline.environment.platform}/${baseline.environment.arch} vs ${candidate.environment.platform}/${candidate.environment.arch}`
    )
  }
  if (
    baseline.environment.electronVersion &&
    candidate.environment.electronVersion &&
    baseline.environment.electronVersion !== candidate.environment.electronVersion
  ) {
    environmentWarnings.push(
      `Electron version changed: ${baseline.environment.electronVersion} -> ${candidate.environment.electronVersion}`
    )
  }

  const baseById = new Map(baseline.scenarios.map((s) => [s.id, s]))
  const candById = new Map(candidate.scenarios.map((s) => [s.id, s]))
  const orderedIds: ScenarioId[] = []
  for (const s of baseline.scenarios) orderedIds.push(s.id)
  for (const s of candidate.scenarios) {
    if (!baseById.has(s.id)) orderedIds.push(s.id)
  }

  const entries: ScenarioComparisonEntry[] = []

  for (const id of orderedIds) {
    const base = baseById.get(id)
    const cand = candById.get(id)
    const title = cand?.title ?? base?.title ?? id
    const baselineStatus: ScenarioStatus | 'missing' = base?.status ?? 'missing'
    const candidateStatus: ScenarioStatus | 'missing' = cand?.status ?? 'missing'
    const baselineDurationMs = base ? round(base.durationMs) : null
    const candidateDurationMs = cand ? round(cand.durationMs) : null
    const durationDeltaMs =
      baselineDurationMs !== null && candidateDurationMs !== null
        ? round(candidateDurationMs - baselineDurationMs)
        : null
    const durationPctChange =
      baselineDurationMs !== null && candidateDurationMs !== null && baselineDurationMs > 0
        ? round(((candidateDurationMs - baselineDurationMs) / baselineDurationMs) * 100, 1)
        : null

    const assertionDiffs: AssertionDiff[] = []
    const milestoneDiffs: MilestoneDiff[] = []
    const reasons: string[] = []
    let regressed = false
    let improved = false

    if (baselineStatus === 'passed' && candidateStatus !== 'passed') {
      regressed = true
      reasons.push(`status regressed: passed -> ${candidateStatus}`)
    } else if (baselineStatus === 'failed' && candidateStatus === 'passed') {
      improved = true
      reasons.push('status improved: failed -> passed')
    } else if (baselineStatus === 'missing' && candidateStatus === 'passed') {
      improved = true
      reasons.push('new passing scenario added')
    } else if (baselineStatus === 'missing' && candidateStatus === 'failed') {
      regressed = true
      reasons.push('new scenario failed')
    }

    if (base && cand) {
      if (cand.pageErrors > base.pageErrors) {
        regressed = true
        reasons.push(`page errors increased: ${base.pageErrors} -> ${cand.pageErrors}`)
      } else if (cand.pageErrors < base.pageErrors && base.status === 'passed') {
        improved = true
        reasons.push(`page errors reduced: ${base.pageErrors} -> ${cand.pageErrors}`)
      }

      if (base.status === 'passed' && cand.status === 'passed') {
        const assertionKeys = new Set([
          ...Object.keys(base.assertions),
          ...Object.keys(cand.assertions)
        ])
        for (const key of assertionKeys) {
          if (base.assertions[key] !== cand.assertions[key]) {
            assertionDiffs.push({
              key,
              baseline: base.assertions[key],
              candidate: cand.assertions[key]
            })
          }
        }
        if (assertionDiffs.length > 0) {
          regressed = true
          reasons.push(
            `${assertionDiffs.length} behavioral assertion${assertionDiffs.length === 1 ? '' : 's'} changed (${assertionDiffs.map((d) => d.key).join(', ')})`
          )
        }

        const baseMilestoneMap = new Map(base.milestones.map((m, idx) => [m.id, { m, idx }]))
        const candMilestoneMap = new Map(cand.milestones.map((m, idx) => [m.id, { m, idx }]))

        for (const [mId, { m: bm, idx: bIdx }] of baseMilestoneMap) {
          const found = candMilestoneMap.get(mId)
          if (!found) {
            milestoneDiffs.push({ id: mId, baselineMs: round(bm.elapsedMs), kind: 'missing' })
            regressed = true
            reasons.push(`milestone missing: ${mId}`)
            continue
          }
          if (found.idx !== bIdx) {
            milestoneDiffs.push({
              id: mId,
              baselineMs: round(bm.elapsedMs),
              candidateMs: round(found.m.elapsedMs),
              kind: 'reordered'
            })
            regressed = true
            reasons.push(`milestone order changed: ${mId} (#${bIdx + 1} -> #${found.idx + 1})`)
            continue
          }
          const delta = round(found.m.elapsedMs - bm.elapsedMs)
          const pct = bm.elapsedMs > 0 ? round((delta / bm.elapsedMs) * 100, 1) : 0
          if (delta >= options.minTimingDeltaMs && pct >= options.timingRegressionPct) {
            milestoneDiffs.push({
              id: mId,
              baselineMs: round(bm.elapsedMs),
              candidateMs: round(found.m.elapsedMs),
              deltaMs: delta,
              pctChange: pct,
              kind: 'slower'
            })
            if (options.failOnTiming) {
              regressed = true
              reasons.push(`milestone slower: ${mId} (+${delta}ms / +${pct}%)`)
            }
          } else if (delta <= -options.minTimingDeltaMs && pct <= -options.timingRegressionPct) {
            milestoneDiffs.push({
              id: mId,
              baselineMs: round(bm.elapsedMs),
              candidateMs: round(found.m.elapsedMs),
              deltaMs: delta,
              pctChange: pct,
              kind: 'faster'
            })
          }
        }

        for (const [mId, { m: cm }] of candMilestoneMap) {
          if (!baseMilestoneMap.has(mId)) {
            milestoneDiffs.push({ id: mId, candidateMs: round(cm.elapsedMs), kind: 'added' })
          }
        }

        if (
          options.failOnTiming &&
          durationDeltaMs !== null &&
          durationPctChange !== null &&
          durationDeltaMs >= options.minTimingDeltaMs &&
          durationPctChange >= options.timingRegressionPct
        ) {
          regressed = true
          reasons.push(
            `scenario duration regressed (+${durationDeltaMs}ms / +${durationPctChange}%)`
          )
        }
      }
    }

    const verdict: ScenarioComparisonVerdict = regressed
      ? 'regressed'
      : improved
        ? 'improved'
        : 'unchanged'

    entries.push({
      id,
      title,
      baselineStatus,
      candidateStatus,
      baselineDurationMs,
      candidateDurationMs,
      durationDeltaMs,
      durationPctChange,
      assertionDiffs,
      milestoneDiffs,
      reasons,
      verdict
    })
  }

  const regressedCount = entries.filter((e) => e.verdict === 'regressed').length
  const improvedCount = entries.filter((e) => e.verdict === 'improved').length
  const unchangedCount = entries.filter((e) => e.verdict === 'unchanged').length
  const overall: ScenarioComparisonVerdict =
    regressedCount > 0 ? 'regressed' : improvedCount > 0 ? 'improved' : 'unchanged'

  return {
    baselineTimestamp: baseline.timestamp,
    candidateTimestamp: candidate.timestamp,
    product: candidate.product,
    environmentWarnings,
    options,
    entries,
    summary: {
      regressed: regressedCount,
      improved: improvedCount,
      unchanged: unchangedCount,
      overall
    }
  }
}

export function formatScenarioReportMarkdown(report: ScenarioReport): string {
  const lines: string[] = [
    `# Automated Application Scenarios (${report.product})`,
    '',
    `- Timestamp: ${report.timestamp}`,
    `- Platform: ${report.environment.platform} ${report.environment.arch} (Node ${report.environment.nodeVersion}${report.environment.electronVersion ? `, Electron ${report.environment.electronVersion}` : ''})`,
    ...(report.environment.gitCommit
      ? [
          `- Git: ${report.environment.gitCommit}${report.environment.gitBranch ? ` (${report.environment.gitBranch})` : ''}${report.environment.gitDirty ? ' [dirty]' : ''}`
        ]
      : []),
    `- Replay: spec=\`${report.config.replaySpec}\`, speed=${report.config.replaySpeed}`,
    `- Summary: **${report.summary.passed}/${report.summary.total} passed**, ${report.summary.failed} failed, ${report.summary.skipped} skipped (${round(report.summary.durationMs / 1000, 2)}s total)`,
    '',
    '| Scenario | Status | Duration | Milestones | Page errors | Notes |',
    '| --- | --- | ---: | ---: | ---: | --- |'
  ]

  for (const s of report.scenarios) {
    const statusIcon = s.status === 'passed' ? 'PASS' : s.status === 'failed' ? 'FAIL' : 'SKIP'
    const note =
      s.status === 'failed'
        ? `${s.error ?? 'failed'}${s.diagnostics ? ` (diagnostics: ${s.diagnostics.dir})` : ''}`
        : Object.entries(s.assertions)
            .slice(0, 3)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(', ')
    lines.push(
      `| ${s.id} | ${statusIcon} | ${round(s.durationMs)} ms | ${s.milestones.length} | ${s.pageErrors} | ${note.replace(/\|/g, '\\|')} |`
    )
  }

  return lines.join('\n') + '\n'
}

export function formatScenarioComparisonMarkdown(comparison: ScenarioComparisonReport): string {
  const lines: string[] = [
    `# Scenario Comparison (${comparison.product})`,
    '',
    `- Baseline: ${comparison.baselineTimestamp}`,
    `- Candidate: ${comparison.candidateTimestamp}`,
    `- Overall verdict: **${comparison.summary.overall.toUpperCase()}** (regressed: ${comparison.summary.regressed}, improved: ${comparison.summary.improved}, unchanged: ${comparison.summary.unchanged})`,
    ''
  ]

  if (comparison.environmentWarnings.length > 0) {
    lines.push('## Environment warnings', '')
    for (const w of comparison.environmentWarnings) lines.push(`- ${w}`)
    lines.push('')
  }

  lines.push(
    '| Scenario | Base | Candidate | Duration delta | Verdict | Details |',
    '| --- | --- | --- | ---: | --- | --- |'
  )

  for (const e of comparison.entries) {
    const deltaText =
      e.durationDeltaMs !== null && e.durationPctChange !== null
        ? `${e.durationDeltaMs >= 0 ? '+' : ''}${e.durationDeltaMs} ms (${e.durationPctChange >= 0 ? '+' : ''}${e.durationPctChange}%)`
        : 'n/a'
    const detailText = e.reasons.length ? e.reasons.join('; ') : 'identical behavior'
    lines.push(
      `| ${e.id} | ${e.baselineStatus} | ${e.candidateStatus} | ${deltaText} | ${e.verdict} | ${detailText.replace(/\|/g, '\\|')} |`
    )
  }

  return lines.join('\n') + '\n'
}
