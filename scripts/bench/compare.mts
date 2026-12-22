import { execSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  compareReports,
  formatComparisonMarkdown,
  mergeReports,
  type BenchReport
} from '../../src/shared/perf-bench.ts'
import { parseCliArgs, removeDirSafe } from './common.mts'

function loadReport(filePath: string): BenchReport {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as BenchReport
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.scenarios)) {
    throw new Error(`Invalid benchmark report file: ${filePath}`)
  }
  return parsed
}

function runCommandToReport(cmd: string, outFile: string, cwd: string): BenchReport {
  const fullCmd = cmd.includes('--out') ? cmd : `${cmd} --out "${outFile}"`
  execSync(fullCmd, { cwd, stdio: 'inherit' })
  return loadReport(outFile)
}

function main(): void {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const opts = parseCliArgs(process.argv.slice(2))

  let baseline: BenchReport
  let candidate: BenchReport

  if (opts.paired) {
    if (!opts.baselineCmd || !opts.candidateCmd) {
      throw new Error('Paired mode requires --baseline-cmd "<cmd>" and --candidate-cmd "<cmd>"')
    }
    const rounds = opts.rounds ?? 3
    const tempDir = path.join(repoRoot, 'out', 'bench', 'fixtures', `paired-${Date.now()}`)
    mkdirSync(tempDir, { recursive: true })
    const baseRounds: BenchReport[] = []
    const candRounds: BenchReport[] = []
    try {
      // Interleave A/B rounds (flipping order every other round) to reduce thermal/drift bias
      for (let r = 0; r < rounds; r++) {
        const baseFile = path.join(tempDir, `base-${r}.json`)
        const candFile = path.join(tempDir, `cand-${r}.json`)
        if (r % 2 === 0) {
          baseRounds.push(runCommandToReport(opts.baselineCmd, baseFile, repoRoot))
          candRounds.push(runCommandToReport(opts.candidateCmd, candFile, repoRoot))
        } else {
          candRounds.push(runCommandToReport(opts.candidateCmd, candFile, repoRoot))
          baseRounds.push(runCommandToReport(opts.baselineCmd, baseFile, repoRoot))
        }
      }
      baseline = mergeReports(baseRounds)
      candidate = mergeReports(candRounds)
    } finally {
      if (!opts.keepFixtures) removeDirSafe(tempDir)
    }
  } else {
    const [basePath, candPath] = opts.positional
    if (!basePath || !candPath) {
      throw new Error(
        'Usage: npm run bench:compare -- <baseline.json> <candidate.json> [--out report.md] [--fail-on-regression]\n' +
          '   or: npm run bench:compare -- --paired --baseline-cmd "<cmd>" --candidate-cmd "<cmd>" [--rounds 3]'
      )
    }
    baseline = loadReport(path.resolve(repoRoot, basePath))
    candidate = loadReport(path.resolve(repoRoot, candPath))
  }

  const comparison = compareReports(baseline, candidate, {
    minEffectPct: opts.minEffectPct,
    noiseMultiplier: opts.noiseMultiplier,
    maxCvPct: opts.maxCvPct
  })

  const markdown = formatComparisonMarkdown(comparison)
  if (opts.out) {
    const outPath = path.resolve(repoRoot, opts.out)
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(
      outPath,
      opts.json ? JSON.stringify(comparison, null, 2) + '\n' : markdown,
      'utf8'
    )
  }

  process.stdout.write(opts.json ? JSON.stringify(comparison, null, 2) + '\n' : markdown)

  if (opts.failOnRegression && comparison.summary.regressed > 0) {
    process.exitCode = 1
  }
}

main()
