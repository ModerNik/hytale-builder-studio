import { describe, expect, it } from 'vitest'
import {
  compareScenarioReports,
  formatScenarioComparisonMarkdown,
  formatScenarioReportMarkdown,
  isScenarioId,
  summarizeScenarioResults,
  type ScenarioReport,
  type ScenarioResult
} from './scenarios'

function makeScenario(overrides: Partial<ScenarioResult> = {}): ScenarioResult {
  return {
    id: 'onboarding',
    title: 'Onboarding',
    status: 'passed',
    durationMs: 2400,
    milestones: [
      { id: 'setup-open', label: 'Setup opened', elapsedMs: 600 },
      { id: 'gallery-ready', label: 'Gallery ready', elapsedMs: 2200 }
    ],
    assertions: {
      setupCompleted: true,
      visibleBuilds: 2
    },
    consoleErrors: 0,
    pageErrors: 0,
    ...overrides
  }
}

function makeReport(
  scenarios: ScenarioResult[],
  overrides: Partial<ScenarioReport> = {}
): ScenarioReport {
  return {
    schemaVersion: 1,
    product: 'hytale',
    timestamp: '2026-12-22T00:00:00.000Z',
    environment: {
      platform: 'win32',
      arch: 'x64',
      osRelease: '10.0.26100',
      nodeVersion: '24.14.1',
      electronVersion: '45.4.1',
      gitCommit: '9fe60f8',
      gitBranch: 'development',
      gitDirty: false
    },
    config: {
      replaySpec: 'default',
      replaySpeed: 0,
      timeoutMs: 25000
    },
    summary: summarizeScenarioResults(scenarios),
    scenarios,
    ...overrides
  }
}

describe('scenarios report & comparison', () => {
  it('validates known scenario ids and summarizes pass/fail/skip totals', () => {
    expect(isScenarioId('onboarding')).toBe(true)
    expect(isScenarioId('draft-recovery')).toBe(true)
    expect(isScenarioId('export')).toBe(true)
    expect(isScenarioId('unknown')).toBe(false)

    const summary = summarizeScenarioResults([
      makeScenario({ id: 'onboarding', status: 'passed', durationMs: 1200.4 }),
      makeScenario({ id: 'review', status: 'failed', durationMs: 800.3, error: 'boom' }),
      makeScenario({ id: 'export', status: 'skipped', durationMs: 0 })
    ])
    expect(summary).toEqual({
      total: 3,
      passed: 1,
      failed: 1,
      skipped: 1,
      durationMs: 2000.7
    })
  })

  it('marks identical base and candidate runs as unchanged', () => {
    const base = makeReport([makeScenario({ id: 'onboarding' }), makeScenario({ id: 'review' })])
    const cand = makeReport([makeScenario({ id: 'onboarding' }), makeScenario({ id: 'review' })], {
      timestamp: '2026-12-22T00:05:00.000Z'
    })

    const comparison = compareScenarioReports(base, cand)
    expect(comparison.summary).toEqual({
      regressed: 0,
      improved: 0,
      unchanged: 2,
      overall: 'unchanged'
    })
    expect(comparison.environmentWarnings).toEqual([])
  })

  it('detects status regressions, behavioral assertion diffs, and missing or reordered milestones', () => {
    const base = makeReport([
      makeScenario({ id: 'onboarding' }),
      makeScenario({
        id: 'comparison',
        assertions: { added: 4, removed: 0, changed: 16 }
      }),
      makeScenario({
        id: 'editing',
        milestones: [
          { id: 'catalog-loaded', label: 'Catalog loaded', elapsedMs: 500 },
          { id: 'edits-saved', label: 'Edits saved', elapsedMs: 1500 }
        ]
      })
    ])

    const cand = makeReport([
      makeScenario({ id: 'onboarding', status: 'failed', error: 'Timed out on ready' }),
      makeScenario({
        id: 'comparison',
        assertions: { added: 2, removed: 0, changed: 16 }
      }),
      makeScenario({
        id: 'editing',
        milestones: [
          { id: 'edits-saved', label: 'Edits saved', elapsedMs: 1500 },
          { id: 'catalog-loaded', label: 'Catalog loaded', elapsedMs: 500 }
        ]
      })
    ])

    const comparison = compareScenarioReports(base, cand)
    expect(comparison.summary.overall).toBe('regressed')
    expect(comparison.summary.regressed).toBe(3)
    expect(comparison.entries[0].reasons).toContain('status regressed: passed -> failed')
    expect(comparison.entries[1].assertionDiffs).toEqual([
      { key: 'added', baseline: 4, candidate: 2 }
    ])
    expect(comparison.entries[2].milestoneDiffs.some((m) => m.kind === 'reordered')).toBe(true)
  })

  it('detects status improvements and optional timing regressions', () => {
    const base = makeReport([
      makeScenario({ id: 'review', status: 'failed', error: 'save failed' }),
      makeScenario({ id: 'export', durationMs: 2000 })
    ])
    const cand = makeReport([
      makeScenario({ id: 'review', status: 'passed' }),
      makeScenario({ id: 'export', durationMs: 4200 })
    ])

    const behaviorOnly = compareScenarioReports(base, cand)
    expect(behaviorOnly.summary.overall).toBe('improved')
    expect(behaviorOnly.summary.improved).toBe(1)

    const withTiming = compareScenarioReports(base, cand, {
      failOnTiming: true,
      timingRegressionPct: 35,
      minTimingDeltaMs: 1000
    })
    expect(withTiming.summary.overall).toBe('regressed')
    expect(withTiming.entries[1].verdict).toBe('regressed')
  })

  it('formats readable markdown for both single reports and comparisons', () => {
    const base = makeReport([makeScenario({ id: 'onboarding' })])
    const cand = makeReport([
      makeScenario({
        id: 'onboarding',
        status: 'failed',
        error: 'Setup button stayed disabled',
        diagnostics: {
          dir: 'out/scenarios/run/diagnostics/onboarding',
          errorSummary: 'Setup button stayed disabled',
          consoleErrors: 1,
          pageErrors: 1
        }
      })
    ])

    const reportMd = formatScenarioReportMarkdown(cand)
    expect(reportMd).toContain('# Automated Application Scenarios (hytale)')
    expect(reportMd).toContain('FAIL')
    expect(reportMd).toContain('diagnostics: out/scenarios/run/diagnostics/onboarding')

    const compareMd = formatScenarioComparisonMarkdown(compareScenarioReports(base, cand))
    expect(compareMd).toContain('# Scenario Comparison (hytale)')
    expect(compareMd).toContain('**REGRESSED**')
    expect(compareMd).toContain('status regressed: passed -> failed')
  })
})
