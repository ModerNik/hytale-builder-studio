import { execSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  compareScenarioReports,
  formatScenarioComparisonMarkdown,
  type ScenarioReport
} from '../../src/shared/scenarios.ts'

interface CompareCliOptions {
  out?: string
  json: boolean
  failOnRegression: boolean
  failOnTiming: boolean
  timingRegressionPct?: number
  minTimingDeltaMs?: number
  baselineCmd?: string
  candidateCmd?: string
  keepFixtures: boolean
  positional: string[]
}

function parseArgs(argv: string[]): CompareCliOptions {
  const opts: CompareCliOptions = {
    json: false,
    failOnRegression: false,
    failOnTiming: false,
    keepFixtures: false,
    positional: []
  }
  const num = (raw: string | undefined, flag: string): number => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) throw new Error(`Invalid numeric value for ${flag}: ${raw}`)
    return parsed
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--out':
        opts.out = argv[++i]
        break
      case '--baseline-cmd':
        opts.baselineCmd = argv[++i]
        break
      case '--candidate-cmd':
        opts.candidateCmd = argv[++i]
        break
      case '--timing-regression-pct':
        opts.timingRegressionPct = num(argv[++i], arg)
        break
      case '--min-timing-delta-ms':
        opts.minTimingDeltaMs = num(argv[++i], arg)
        break
      case '--json':
        opts.json = true
        break
      case '--fail-on-regression':
        opts.failOnRegression = true
        break
      case '--fail-on-timing':
        opts.failOnTiming = true
        break
      case '--keep-fixtures':
        opts.keepFixtures = true
        break
      default:
        if (!arg.startsWith('-')) opts.positional.push(arg)
        break
    }
  }
  return opts
}

function loadReport(filePath: string): ScenarioReport {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as ScenarioReport
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.scenarios)) {
    throw new Error(`Invalid scenario report file: ${filePath}`)
  }
  return parsed
}

function runCommandForReport(cmd: string, outFile: string, cwd: string): ScenarioReport {
  const fullCmd = cmd.includes('--out') ? cmd : `${cmd} --out "${outFile}"`
  try {
    execSync(fullCmd, { cwd, stdio: 'inherit' })
  } catch {
    // Allow comparing even when a scenario run exited non-zero because it still wrote its report JSON.
  }
  return loadReport(outFile)
}

function main(): void {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const opts = parseArgs(process.argv.slice(2))

  let baseline: ScenarioReport
  let candidate: ScenarioReport

  if (opts.baselineCmd || opts.candidateCmd) {
    if (!opts.baselineCmd || !opts.candidateCmd) {
      throw new Error(
        'Live comparison requires both --baseline-cmd "<cmd>" and --candidate-cmd "<cmd>"'
      )
    }
    const tempDir = path.join(repoRoot, 'out', 'scenarios', `compare-${Date.now()}`)
    mkdirSync(tempDir, { recursive: true })
    try {
      baseline = runCommandForReport(
        opts.baselineCmd,
        path.join(tempDir, 'baseline.json'),
        repoRoot
      )
      candidate = runCommandForReport(
        opts.candidateCmd,
        path.join(tempDir, 'candidate.json'),
        repoRoot
      )
    } finally {
      if (!opts.keepFixtures) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 })
    }
  } else {
    const [basePath, candPath] = opts.positional
    if (!basePath || !candPath) {
      throw new Error(
        'Usage: npm run scenarios:compare -- <baseline.json> <candidate.json> [--out report.md] [--fail-on-regression]\n' +
          '   or: npm run scenarios:compare -- --baseline-cmd "<cmd>" --candidate-cmd "<cmd>" [--fail-on-regression]'
      )
    }
    baseline = loadReport(path.resolve(repoRoot, basePath))
    candidate = loadReport(path.resolve(repoRoot, candPath))
  }

  const comparison = compareScenarioReports(baseline, candidate, {
    timingRegressionPct: opts.timingRegressionPct,
    minTimingDeltaMs: opts.minTimingDeltaMs,
    failOnTiming: opts.failOnTiming
  })

  const output = opts.json
    ? JSON.stringify(comparison, null, 2) + '\n'
    : formatScenarioComparisonMarkdown(comparison)

  if (opts.out) {
    const outPath = path.resolve(repoRoot, opts.out)
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, output, 'utf8')
  }

  process.stdout.write(output)

  if (opts.failOnRegression && comparison.summary.regressed > 0) {
    process.exitCode = 1
  }
}

main()
