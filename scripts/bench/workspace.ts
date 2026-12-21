import { appendFileSync } from 'node:fs'
import path from 'node:path'
import {
  compareBuildSummaries,
  listBuilds,
  resolveWorkspaceChanges
} from '../../src/main/workspace/projects'
import type { BuildSummary } from '../../src/shared/api'
import {
  measureMetric,
  type BenchReport,
  type BenchScenarioResult
} from '../../src/shared/perf-bench'
import {
  collectHardwareMetadata,
  createSyntheticWorkspace,
  parseCliArgs,
  removeDirSafe,
  writeBenchReport
} from './common.mts'

export async function run(repoRoot: string, argv: string[]): Promise<void> {
  const opts = parseCliArgs(argv)
  const sizes = opts.sizes?.length ? opts.sizes : [100, 500, 1000]
  const warmup = opts.warmup ?? 1
  const samples = opts.samples ?? 5

  const fixtureBase = path.join(repoRoot, 'out', 'bench', 'fixtures', `workspace-${Date.now()}`)
  const scenarios: BenchScenarioResult[] = []

  try {
    for (const size of sizes) {
      const wsDir = path.join(fixtureBase, `ws-${size}`)
      const { root, buildNames } = createSyntheticWorkspace(wsDir, size, 'hytale')

      let lastCount = 0
      let lastIpcBytes = 0
      let cachedBuilds: BuildSummary[] = []
      let peakHeapDeltaMB = 0

      const scanMetric = await measureMetric({
        name: 'listBuilds duration',
        unit: 'ms',
        direction: 'lower-is-better',
        warmup,
        samples,
        run: async () => {
          const beforeHeap = process.memoryUsage().heapUsed
          const t0 = performance.now()
          const list = await listBuilds(root)
          const elapsed = performance.now() - t0
          const afterHeap = process.memoryUsage().heapUsed
          cachedBuilds = list
          lastCount = list.length
          lastIpcBytes = Buffer.byteLength(JSON.stringify(list), 'utf8')
          peakHeapDeltaMB = Math.max(
            peakHeapDeltaMB,
            Math.max(0, (afterHeap - beforeHeap) / 1048576)
          )
          return elapsed
        }
      })

      // Incremental refresh path (Step 04): touch 1 build, resolve coalesced delta, and patch cached sorted list.
      const targetDesign = path.join(root, 'builds', ...buildNames[0].split('/'), 'DESIGN.md')
      let singleChangeReads = 0
      let singleChangeIpcBytes = 0
      const singleChangeMetric = await measureMetric({
        name: 'single-build change refresh',
        unit: 'ms',
        direction: 'lower-is-better',
        warmup: 1,
        samples,
        measureCold: false,
        run: async (_phase, idx) => {
          appendFileSync(targetDesign, `\n<!-- edit ${idx} -->`)
          let reads = 0
          const t0 = performance.now()
          const event = await resolveWorkspaceChanges(
            root,
            [{ event: 'change', path: targetDesign }],
            { onSummaryRead: () => void reads++ }
          )
          if (event?.kind === 'delta') {
            singleChangeIpcBytes = Buffer.byteLength(JSON.stringify(event), 'utf8')
            const next = [...cachedBuilds]
            for (const change of event.changes) {
              if (change.summary === undefined) continue
              const pos = next.findIndex((b) => b.name === change.build)
              if (change.summary === null) {
                if (pos !== -1) next.splice(pos, 1)
              } else if (pos === -1) {
                next.push(change.summary)
              } else {
                next[pos] = change.summary
              }
            }
            next.sort(compareBuildSummaries)
            cachedBuilds = next
          }
          const elapsed = performance.now() - t0
          singleChangeReads = reads
          return elapsed
        }
      })

      const throughput = scanMetric.warm.samples.map((ms) => (ms > 0 ? (size / ms) * 1000 : 0))
      const throughputMetric = await measureMetric({
        name: 'summary throughput',
        unit: 'builds/s',
        direction: 'higher-is-better',
        warmup: 0,
        samples: throughput.length,
        measureCold: false,
        run: (_phase, idx) => throughput[idx]
      })

      scenarios.push({
        id: `workspace-${size}`,
        title: `Workspace gallery scan (${size} builds)`,
        params: {
          builds: size,
          summaryReads: lastCount,
          singleChangeSummaryReads: singleChangeReads,
          singleChangeIpcBytes,
          ipcPayloadBytes: lastIpcBytes,
          avgBytesPerBuild: Math.round(lastIpcBytes / Math.max(1, lastCount))
        },
        metrics: [
          scanMetric,
          singleChangeMetric,
          throughputMetric,
          {
            name: 'serialized IPC payload',
            unit: 'KB',
            direction: 'lower-is-better',
            warm: {
              count: 1,
              min: Math.round((lastIpcBytes / 1024) * 100) / 100,
              median: Math.round((lastIpcBytes / 1024) * 100) / 100,
              mean: Math.round((lastIpcBytes / 1024) * 100) / 100,
              p95: Math.round((lastIpcBytes / 1024) * 100) / 100,
              max: Math.round((lastIpcBytes / 1024) * 100) / 100,
              stddev: 0,
              cvPct: 0,
              samples: [Math.round((lastIpcBytes / 1024) * 100) / 100]
            }
          },
          {
            name: 'peak heap delta',
            unit: 'MB',
            direction: 'lower-is-better',
            warm: {
              count: 1,
              min: Math.round(peakHeapDeltaMB * 100) / 100,
              median: Math.round(peakHeapDeltaMB * 100) / 100,
              mean: Math.round(peakHeapDeltaMB * 100) / 100,
              p95: Math.round(peakHeapDeltaMB * 100) / 100,
              max: Math.round(peakHeapDeltaMB * 100) / 100,
              stddev: 0,
              cvPct: 0,
              samples: [Math.round(peakHeapDeltaMB * 100) / 100]
            }
          }
        ]
      })
    }
  } finally {
    if (!opts.keepFixtures) removeDirSafe(fixtureBase)
  }

  const report: BenchReport = {
    schemaVersion: 1,
    product: 'hytale',
    suite: 'workspace',
    timestamp: new Date().toISOString(),
    hardware: collectHardwareMetadata(repoRoot),
    config: { warmup, samples },
    scenarios
  }

  writeBenchReport(repoRoot, report, opts.out, opts.json)
}
