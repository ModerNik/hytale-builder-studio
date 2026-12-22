import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { arch, platform, release } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALL_SCENARIO_IDS,
  formatScenarioReportMarkdown,
  isScenarioId,
  summarizeScenarioResults,
  type ScenarioEnvironment,
  type ScenarioId,
  type ScenarioReport,
  type ScenarioResult
} from '../../src/shared/scenarios.ts'
import { MilestoneTracker, type ScenarioApp } from './cdp.mts'
import { SCENARIO_DEFINITIONS } from './cases.mts'
import { createScenarioFixtureEnv } from './fixtures.mts'

interface RunCliOptions {
  scenarios: ScenarioId[]
  out?: string
  json: boolean
  build: boolean
  keepFixtures: boolean
  replaySpec: string
  replaySpeed: number
  timeoutMs: number
}

function parseArgs(argv: string[]): RunCliOptions {
  const opts: RunCliOptions = {
    scenarios: [...ALL_SCENARIO_IDS],
    json: false,
    build: false,
    keepFixtures: false,
    replaySpec: 'default',
    replaySpeed: 0,
    timeoutMs: 25000
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--scenario':
      case '--scenarios': {
        const raw = (argv[++i] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        const invalid = raw.filter((id) => !isScenarioId(id))
        if (invalid.length) {
          throw new Error(
            `Unknown scenario id(s): ${invalid.join(', ')}. Valid: ${ALL_SCENARIO_IDS.join(', ')}`
          )
        }
        opts.scenarios = raw as ScenarioId[]
        break
      }
      case '--out':
        opts.out = argv[++i]
        break
      case '--replay-spec':
        opts.replaySpec = argv[++i] ?? 'default'
        break
      case '--replay-speed': {
        const n = Number(argv[++i])
        if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --replay-speed: ${n}`)
        opts.replaySpeed = n
        break
      }
      case '--timeout': {
        const n = Number(argv[++i])
        if (!Number.isFinite(n) || n < 1000) throw new Error(`Invalid --timeout: ${n}`)
        opts.timeoutMs = Math.floor(n)
        break
      }
      case '--json':
        opts.json = true
        break
      case '--build':
        opts.build = true
        break
      case '--keep-fixtures':
        opts.keepFixtures = true
        break
      default:
        break
    }
  }
  return opts
}

function gitOutput(repoRoot: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return undefined
  }
}

function collectEnvironment(repoRoot: string, electronVersion?: string): ScenarioEnvironment {
  const gitCommit = gitOutput(repoRoot, ['rev-parse', '--short', 'HEAD'])
  const gitBranch = gitOutput(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const status = gitOutput(repoRoot, ['status', '--porcelain'])
  return {
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    nodeVersion: process.versions.node,
    ...(electronVersion ? { electronVersion } : {}),
    ...(gitCommit ? { gitCommit } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    ...(status !== undefined ? { gitDirty: status.length > 0 } : {})
  }
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const opts = parseArgs(process.argv.slice(2))

  const mainEntry = path.join(repoRoot, 'out', 'main', 'index.js')
  if (!existsSync(mainEntry)) {
    if (opts.build) {
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: repoRoot,
        stdio: 'inherit'
      })
    } else {
      throw new Error(
        `Missing ${mainEntry}. Run "npm run build" first (or pass --build to npm run scenarios).`
      )
    }
  }

  const baseRoot = process.env['BS_ACCEPTANCE_ROOT']
    ? path.resolve(process.env['BS_ACCEPTANCE_ROOT'])
    : path.join(repoRoot, 'out', 'scenarios')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const runRoot = path.join(baseRoot, `run-${stamp}`)
  const diagRoot = path.join(runRoot, 'diagnostics')

  const selected = SCENARIO_DEFINITIONS.filter((def) => opts.scenarios.includes(def.id))
  const results: ScenarioResult[] = []
  let electronVersion: string | undefined
  let anyFailed = false

  for (const def of selected) {
    const scenarioRoot = path.join(runRoot, def.id)
    const fixtureRoot = path.join(scenarioRoot, 'fixture')
    const profileDir = path.join(scenarioRoot, 'profile')
    const milestones = new MilestoneTracker()
    const startedAt = performance.now()
    let activeApp: ScenarioApp | null = null

    try {
      const env = createScenarioFixtureEnv(repoRoot, fixtureRoot)
      const outcome = await def.run(
        {
          repoRoot,
          env,
          profileDir,
          replaySpec: opts.replaySpec,
          replaySpeed: opts.replaySpeed,
          timeoutMs: opts.timeoutMs
        },
        milestones,
        (app) => {
          activeApp = app
        }
      )
      if (outcome.electronVersion && !electronVersion) {
        electronVersion = outcome.electronVersion
      }
      results.push({
        id: def.id,
        title: def.title,
        status: 'passed',
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
        milestones: milestones.records,
        assertions: outcome.assertions,
        consoleErrors: outcome.consoleErrors ?? 0,
        pageErrors: outcome.pageErrors ?? 0
      })
    } catch (error) {
      anyFailed = true
      const diagDir = path.join(diagRoot, def.id)
      let diagnostics
      let consoleErrors = 0
      let pageErrors = 0
      const runningApp = activeApp as ScenarioApp | null
      if (runningApp) {
        consoleErrors = runningApp.consoleErrorCount
        pageErrors = runningApp.pageErrorCount
        diagnostics = await runningApp.captureDiagnostics(diagDir, error)
        await runningApp.close()
      } else {
        mkdirSync(diagDir, { recursive: true })
        const errorSummary = error instanceof Error ? error.message : String(error)
        writeFileSync(
          path.join(diagDir, 'summary.json'),
          JSON.stringify({ errorSummary, timestamp: new Date().toISOString() }, null, 2) + '\n',
          'utf8'
        )
        diagnostics = {
          dir: diagDir,
          errorSummary,
          consoleErrors: 0,
          pageErrors: 0
        }
      }
      results.push({
        id: def.id,
        title: def.title,
        status: 'failed',
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
        milestones: milestones.records,
        assertions: {},
        consoleErrors,
        pageErrors,
        error: error instanceof Error ? error.message : String(error),
        diagnostics
      })
    } finally {
      if (!opts.keepFixtures) {
        await new Promise((r) => setTimeout(r, 200))
        try {
          rmSync(scenarioRoot, { recursive: true, force: true, maxRetries: 5 })
        } catch {
          // Windows may briefly retain file handles after process shutdown
        }
      }
    }
  }

  const report: ScenarioReport = {
    schemaVersion: 1,
    product: 'hytale',
    timestamp: new Date().toISOString(),
    environment: collectEnvironment(repoRoot, electronVersion),
    config: {
      replaySpec: opts.replaySpec,
      replaySpeed: opts.replaySpeed,
      timeoutMs: opts.timeoutMs
    },
    summary: summarizeScenarioResults(results),
    scenarios: results
  }

  const reportPath = opts.out
    ? path.resolve(repoRoot, opts.out)
    : path.join(baseRoot, `report-${stamp}.json`)
  mkdirSync(path.dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } else {
    process.stdout.write(formatScenarioReportMarkdown(report))
    process.stdout.write(`\nSaved scenario report to ${reportPath}\n`)
  }

  if (!anyFailed && !opts.keepFixtures) {
    try {
      rmSync(runRoot, { recursive: true, force: true, maxRetries: 5 })
    } catch {
      // Ignore cleanup race
    }
  }

  if (anyFailed) {
    process.exitCode = 1
  }
}

await main()
