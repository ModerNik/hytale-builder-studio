import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import path from 'node:path'
import {
  formatReportMarkdown,
  mulberry32,
  type BenchHardware,
  type BenchProduct,
  type BenchReport
} from '../../src/shared/perf-bench.ts'

export interface CliOptions {
  out?: string
  warmup?: number
  samples?: number
  sizes?: number[]
  builds?: number
  rounds?: number
  json: boolean
  keepFixtures: boolean
  build: boolean
  failOnRegression: boolean
  paired: boolean
  baselineCmd?: string
  candidateCmd?: string
  minEffectPct?: number
  noiseMultiplier?: number
  maxCvPct?: number
  positional: string[]
}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    json: false,
    keepFixtures: false,
    build: false,
    failOnRegression: false,
    paired: false,
    positional: []
  }
  const num = (v: string | undefined, flag: string): number => {
    const parsed = Number(v)
    if (!Number.isFinite(parsed)) throw new Error(`Invalid numeric value for ${flag}: ${v}`)
    return parsed
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--out':
        opts.out = argv[++i]
        break
      case '--warmup':
        opts.warmup = Math.max(0, Math.floor(num(argv[++i], arg)))
        break
      case '--samples':
        opts.samples = Math.max(1, Math.floor(num(argv[++i], arg)))
        break
      case '--sizes':
        opts.sizes = (argv[++i] ?? '')
          .split(',')
          .map((s) => Math.max(1, Math.floor(Number(s.trim()))))
          .filter((n) => Number.isFinite(n))
        break
      case '--builds':
        opts.builds = Math.max(1, Math.floor(num(argv[++i], arg)))
        break
      case '--rounds':
        opts.rounds = Math.max(1, Math.floor(num(argv[++i], arg)))
        break
      case '--min-effect-pct':
        opts.minEffectPct = num(argv[++i], arg)
        break
      case '--noise-multiplier':
        opts.noiseMultiplier = num(argv[++i], arg)
        break
      case '--max-cv-pct':
        opts.maxCvPct = num(argv[++i], arg)
        break
      case '--baseline-cmd':
        opts.baselineCmd = argv[++i]
        break
      case '--candidate-cmd':
        opts.candidateCmd = argv[++i]
        break
      case '--json':
        opts.json = true
        break
      case '--keep-fixtures':
        opts.keepFixtures = true
        break
      case '--build':
        opts.build = true
        break
      case '--fail-on-regression':
        opts.failOnRegression = true
        break
      case '--paired':
        opts.paired = true
        break
      default:
        if (!arg.startsWith('-')) opts.positional.push(arg)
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

export function collectHardwareMetadata(repoRoot: string, electronVersion?: string): BenchHardware {
  const list = cpus()
  const gitCommit = gitOutput(repoRoot, ['rev-parse', '--short', 'HEAD'])
  const gitBranch = gitOutput(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const status = gitOutput(repoRoot, ['status', '--porcelain'])
  return {
    platform: platform(),
    arch: arch(),
    osRelease: release(),
    cpuModel: list[0]?.model?.trim() || 'unknown',
    cpuCores: list.length,
    totalMemoryMB: Math.round(totalmem() / 1048576),
    nodeVersion: process.versions.node,
    ...(electronVersion ? { electronVersion } : {}),
    ...(gitCommit ? { gitCommit } : {}),
    ...(gitBranch ? { gitBranch } : {}),
    ...(status !== undefined ? { gitDirty: status.length > 0 } : {})
  }
}

export function defaultReportPath(repoRoot: string, suite: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return path.join(repoRoot, 'out', 'bench', `${suite}-${stamp}.json`)
}

export function writeBenchReport(
  repoRoot: string,
  report: BenchReport,
  outArg?: string,
  printJson = false
): string {
  const filePath = outArg
    ? path.resolve(repoRoot, outArg)
    : defaultReportPath(repoRoot, report.suite)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  if (printJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } else {
    process.stdout.write(formatReportMarkdown(report) + '\n')
    process.stdout.write(`Saved report to ${filePath}\n`)
  }
  return filePath
}

export function removeDirSafe(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}

// Tiny valid 1x1 PNG used for synthetic preview/sheet thumbnails in workspace fixtures.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

/** Creates a deterministic synthetic workspace with `count` builds (including grouped builds, metadata, versions, renders). */
export function createSyntheticWorkspace(
  dir: string,
  count: number,
  product: BenchProduct,
  seed = 1337
): { root: string; buildNames: string[] } {
  removeDirSafe(dir)
  const buildsRoot = path.join(dir, 'builds')
  mkdirSync(buildsRoot, { recursive: true })
  const rng = mulberry32(seed + count * 31)
  const groups = ['_medieval', '_harbor', '_citadel', '_village']
  const buildNames: string[] = []

  for (let i = 0; i < count; i++) {
    const grouped = i % 5 === 0
    const slug = `build_${String(i).padStart(4, '0')}`
    const relName = grouped ? `${groups[i % groups.length]}/${slug}` : slug
    buildNames.push(relName)

    const bDir = path.join(buildsRoot, ...relName.split('/'))
    const outDir = path.join(bDir, 'out')
    mkdirSync(outDir, { recursive: true })

    writeFileSync(
      path.join(bDir, 'project.json'),
      JSON.stringify({ name: `Synthetic Build ${i + 1}` }) + '\n',
      'utf8'
    )
    const rounds = 1 + Math.floor(rng() * 3)
    const designLines = [
      `# Synthetic Build ${i + 1}`,
      '',
      '## Status',
      '- Main shell complete',
      `- Variant count: ${rounds}`,
      ''
    ]
    for (let r = 1; r <= rounds; r++) {
      designLines.push(`### Round ${r}: Structural pass ${r}`)
      designLines.push('Adjusted roofline and framing proportions.')
      designLines.push('')
    }
    if (i % 4 === 0) {
      designLines.push('### Shipped full (2026-12-20)')
      designLines.push('')
    }
    writeFileSync(path.join(bDir, 'DESIGN.md'), designLines.join('\n'), 'utf8')
    writeFileSync(path.join(bDir, 'build.py'), '# synthetic fixture\n', 'utf8')

    if (product === 'minecraft') {
      if (i % 3 === 0) {
        writeFileSync(
          path.join(bDir, 'minecraft.json'),
          JSON.stringify({ minecraftVersion: '1.21.4' }) + '\n',
          'utf8'
        )
      }
    } else if (i % 3 === 0) {
      writeFileSync(
        path.join(bDir, 'hytale.json'),
        JSON.stringify({ patchline: 'release' }) + '\n',
        'utf8'
      )
    }

    const versionCount = 1 + (i % 3)
    for (let v = 0; v < versionCount; v++) {
      const stem = v === 0 ? 'full' : `draft_v${v}`
      if (product === 'minecraft') {
        writeFileSync(path.join(outDir, `${stem}.litematic`), Buffer.alloc(128, (i + v) & 0xff))
        writeFileSync(
          path.join(outDir, `${stem}.minecraft.json`),
          JSON.stringify({ minecraftVersion: '1.21.4', origin: [i * 16, 64, v * 16] }) + '\n',
          'utf8'
        )
      } else {
        const ext = v % 2 === 0 ? '.prefab.json' : '.lpf'
        writeFileSync(
          path.join(outDir, `${stem}${ext}`),
          ext === '.prefab.json'
            ? JSON.stringify({
                version: 8,
                blockIdVersion: 11,
                anchorX: 0,
                anchorY: 0,
                anchorZ: 0,
                blocks: []
              })
            : Buffer.alloc(128, (i + v) & 0xff)
        )
        writeFileSync(
          path.join(outDir, `${stem}.hytale.json`),
          JSON.stringify({ patchline: 'release', origin: [i * 16, 64, v * 16] }) + '\n',
          'utf8'
        )
      }
      if (v === 0) {
        writeFileSync(path.join(outDir, `${stem}.parts.npz`), Buffer.alloc(32))
        const renderDir = path.join(outDir, `${stem}_3d`)
        mkdirSync(renderDir, { recursive: true })
        writeFileSync(path.join(renderDir, 'sheet.png'), TINY_PNG)
        writeFileSync(path.join(renderDir, 'preview.png'), TINY_PNG)
      }
    }
  }

  return { root: dir, buildNames }
}
