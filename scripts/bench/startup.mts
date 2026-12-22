import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  summarizeSamples,
  type BenchMetric,
  type BenchReport,
  type BenchScenarioResult
} from '../../src/shared/perf-bench.ts'
import type { PerfSample, PreloadPerfTiming } from '../../src/shared/api.ts'
import {
  collectHardwareMetadata,
  createSyntheticWorkspace,
  parseCliArgs,
  removeDirSafe,
  writeBenchReport
} from './common.mts'

interface FirstUseResult {
  commandPaletteMs: number
  importDialogMs: number
  shortcutsDialogMs: number
  settingsRouteMs: number
  workspaceRouteMs: number
}

interface StartupProbeResult {
  wallMs: number
  wallFirstFrameMs: number
  marks: Record<string, number>
  preloadDurationMs: number
  rendererEntryMs: number
  setupGateReadyMs: number
  shellMountedMs: number
  initialRouteMs: number
  galleryReadyMs: number
  firstUsableFrameMs: number
  domContentLoadedMs: number
  pageLoadMs: number
  buildsListMs: number
  buildsListBytes: number
  buildsListCalls: number
  idleFrameP95Ms: number
  idleDroppedFrames: number
  idleDomNodes: number
  idleJsHeapMB: number
  idleCpuPct: number
  idleWorkingSetMB: number
  firstUse: FirstUseResult
  electronVersion?: string
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

async function waitForCdpTarget(port: number, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const targets = (await res.json()) as {
          type?: string
          url?: string
          webSocketDebuggerUrl?: string
        }[]
        const page = targets.find(
          (t) =>
            t.type === 'page' &&
            t.webSocketDebuggerUrl &&
            t.url &&
            !t.url.startsWith('about:') &&
            !t.url.startsWith('devtools:')
        )
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
      }
    } catch {
      // Electron is still starting its debugging socket
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Timed out waiting for Electron CDP target on port ${port}`)
}

class CdpClient {
  private ws: WebSocket
  private seq = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number
        result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } }
        error?: { message?: string }
      }
      if (msg.id === undefined) return
      const waiter = this.pending.get(msg.id)
      if (!waiter) return
      this.pending.delete(msg.id)
      if (msg.error) waiter.reject(new Error(msg.error.message ?? 'CDP error'))
      else if (msg.result?.exceptionDetails)
        waiter.reject(new Error(msg.result.exceptionDetails.text ?? 'CDP evaluation exception'))
      else waiter.resolve(msg.result?.result?.value)
    })
  }

  static async connect(url: string): Promise<CdpClient> {
    const ws = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', () => reject(new Error(`CDP WebSocket failed for ${url}`)), {
        once: true
      })
    })
    return new CdpClient(ws)
  }

  async evaluate<T>(expression: string): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      )
    })
  }

  close(): void {
    this.ws.close()
  }
}

async function runElectronOnce(
  repoRoot: string,
  workspaceDir: string,
  profileDir: string,
  timeoutMs = 30000
): Promise<StartupProbeResult> {
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(
    path.join(profileDir, 'settings.json'),
    JSON.stringify(
      {
        workspace: workspaceDir,
        setup: { step: 'verify', completed: true }
      },
      null,
      2
    ) + '\n',
    'utf8'
  )

  const port = await freePort()
  const req = createRequire(import.meta.url)
  const electronBin = req('electron') as unknown as string
  const mainEntry = path.join(repoRoot, 'out', 'main', 'index.js')

  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env['ELECTRON_RUN_AS_NODE']
  env['BS_PERF'] = '1'
  env['BS_USER_DATA'] = profileDir
  env['BS_WORKSPACE'] = workspaceDir
  env['BS_SETUP_COMPLETED'] = '1'

  const launchedAt = performance.now()
  const child = spawn(electronBin, [`--remote-debugging-port=${port}`, mainEntry], {
    cwd: repoRoot,
    env,
    stdio: 'ignore'
  })

  let cdp: CdpClient | null = null
  try {
    const wsUrl = await waitForCdpTarget(port, timeoutMs)
    cdp = await CdpClient.connect(wsUrl)

    const readyDeadline = Date.now() + timeoutMs
    let galleryWallMs = 0
    let ready: {
      sample: PerfSample
      preload?: PreloadPerfTiming
      rendererEntryMs: number
      setupGateReadyMs: number
      shellMountedMs: number
      initialRouteMs: number
      galleryReadyMs: number
      firstUsableFrameMs: number
      domContentLoadedMs: number
      pageLoadMs: number
    } | null = null
    while (Date.now() < readyDeadline && !ready) {
      try {
        const probe = await cdp.evaluate<{
          galleryReady: boolean
          firstUsableFrame: boolean
          data?: {
            sample: PerfSample
            preload?: PreloadPerfTiming
            rendererEntryMs: number
            setupGateReadyMs: number
            shellMountedMs: number
            initialRouteMs: number
            galleryReadyMs: number
            firstUsableFrameMs: number
            domContentLoadedMs: number
            pageLoadMs: number
          }
        } | null>(`(async () => {
          const mark = (name) => performance.getEntriesByName(name)[0]?.startTime;
          const shell = mark('bs:shell-mounted');
          const gallery = mark('bs:gallery-ready');
          const usable = mark('bs:first-usable-frame');
          if (!shell || !gallery || !window.studio?.perf?.sample) return null;
          if (!usable) return { galleryReady: true, firstUsableFrame: false };
          const sample = await window.studio.perf.sample();
          const nav = performance.getEntriesByType('navigation')[0];
          return {
            galleryReady: true,
            firstUsableFrame: true,
            data: {
              sample,
              preload: window.studio.perf.preload,
              rendererEntryMs: mark('bs:renderer-entry') ?? 0,
              setupGateReadyMs: mark('bs:setup-gate-ready') ?? 0,
              shellMountedMs: shell,
              initialRouteMs: mark('bs:initial-route') ?? 0,
              galleryReadyMs: gallery,
              firstUsableFrameMs: usable,
              domContentLoadedMs: nav ? nav.domContentLoadedEventEnd : 0,
              pageLoadMs: nav ? nav.loadEventEnd : 0
            }
          };
        })()`)
        if (probe?.galleryReady && !galleryWallMs) galleryWallMs = performance.now() - launchedAt
        if (probe?.firstUsableFrame && probe.data) ready = probe.data
      } catch {
        // Retry across initial page navigation transitions
      }
      if (!ready) await new Promise((r) => setTimeout(r, 25))
    }
    if (!ready) throw new Error('Timed out waiting for bs:first-usable-frame')
    const wallFirstFrameMs = performance.now() - launchedAt
    const wallMs = galleryWallMs || wallFirstFrameMs

    // Idle settle sample (1s of rAF deltas + process CPU/RAM)
    const idle = await cdp.evaluate<{
      deltas: number[]
      domNodes: number
      jsHeapMB: number
      sample: PerfSample
    }>(`(async () => {
      await new Promise((r) => setTimeout(r, 500));
      await window.studio.perf.sample();
      const deltas = [];
      let last = performance.now();
      const end = last + 1000;
      await new Promise((resolve) => {
        function tick(now) {
          deltas.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else resolve();
        }
        requestAnimationFrame(tick);
      });
      const sample = await window.studio.perf.sample();
      const mem = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0;
      return {
        deltas,
        domNodes: document.getElementsByTagName('*').length,
        jsHeapMB: mem,
        sample
      };
    })()`)

    // Measure first-use latency of deferred features and lazy routes
    const firstUse = await cdp.evaluate<FirstUseResult>(`(async () => {
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const waitFor = async (label, pred, timeout = 8000) => {
        const deadline = performance.now() + timeout;
        while (performance.now() < deadline) {
          if (pred()) return;
          await new Promise((r) => setTimeout(r, 8));
        }
        throw new Error('Timed out waiting for deferred UI: ' + label);
      };
      const pressKey = (key, opts = {}) => {
        const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));
      };

      // 1. Command palette (lazy cmdk chunk)
      const tPalette = performance.now();
      pressKey('k', { ctrlKey: true });
      await waitFor('command palette open', () => !!document.querySelector('[cmdk-input]'));
      await nextFrame();
      const commandPaletteMs = performance.now() - tPalette;
      pressKey('Escape');
      await waitFor('command palette close', () => !document.querySelector('[cmdk-input]'));

      // 2. Import builds dialog (lazy ImportProjects chunk)
      const importBtn = [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Import builds')
      );
      if (!importBtn) throw new Error('Import builds button not found');
      const tImport = performance.now();
      importBtn.click();
      await waitFor('import dialog open', () => !!document.querySelector('[role="dialog"]')?.textContent?.includes('Import builds'));
      await nextFrame();
      const importDialogMs = performance.now() - tImport;
      pressKey('Escape');
      await waitFor('import dialog close', () => !document.querySelector('[role="dialog"]'));

      // 3. Keyboard shortcuts dialog (lazy ShortcutsDialog chunk)
      document.body.focus();
      const tShortcuts = performance.now();
      pressKey('?');
      await waitFor('shortcuts dialog open', () => !!document.querySelector('[role="dialog"]')?.textContent?.includes('Keyboard shortcuts'));
      await nextFrame();
      const shortcutsDialogMs = performance.now() - tShortcuts;
      pressKey('Escape');
      await waitFor('shortcuts dialog close', () => !document.querySelector('[role="dialog"]'));

      // 4. Settings route (lazy Settings chunk)
      const tSettings = performance.now();
      location.hash = '#/settings';
      await waitFor('settings route', () => !!document.body.textContent?.includes('Run setup again'));
      await nextFrame();
      const settingsRouteMs = performance.now() - tSettings;

      // Return to gallery briefly, then open first build workspace (lazy Workspace + WorkbenchDockLayout chunks)
      location.hash = '#/';
      await waitFor('return to gallery', () => !!document.querySelector('h1')?.textContent?.includes('Builds'));
      const firstCardBtn = document.querySelector('#workbench-screen button[aria-label^="Open "]')
        || [...document.querySelectorAll('#workbench-screen button')].find((b) =>
          b.textContent?.includes('build-')
        );
      const tWorkspace = performance.now();
      if (firstCardBtn) firstCardBtn.click();
      else location.hash = '#/build/build-001';
      await waitFor('workspace route + docks', () => !!document.querySelector('nav[aria-label="Panels"]'));
      await nextFrame();
      const workspaceRouteMs = performance.now() - tWorkspace;

      return {
        commandPaletteMs,
        importDialogMs,
        shortcutsDialogMs,
        settingsRouteMs,
        workspaceRouteMs
      };
    })()`)

    const sortedDeltas = [...idle.deltas].sort((a, b) => a - b)
    const p95Idx = Math.min(sortedDeltas.length - 1, Math.floor(sortedDeltas.length * 0.95))
    const buildsIpc = ready.sample.ipc?.['builds:list']
    const totalCpu = idle.sample.processes.reduce((s, p) => s + p.cpu, 0)
    const totalWorkingSetMB = idle.sample.processes.reduce((s, p) => s + p.workingSetKB, 0) / 1024

    return {
      wallMs,
      wallFirstFrameMs,
      marks: ready.sample.marks,
      preloadDurationMs: ready.preload?.durationMs ?? 0,
      rendererEntryMs: ready.rendererEntryMs,
      setupGateReadyMs: ready.setupGateReadyMs,
      shellMountedMs: ready.shellMountedMs,
      initialRouteMs: ready.initialRouteMs,
      galleryReadyMs: ready.galleryReadyMs,
      firstUsableFrameMs: ready.firstUsableFrameMs,
      domContentLoadedMs: ready.domContentLoadedMs,
      pageLoadMs: ready.pageLoadMs,
      buildsListMs: buildsIpc?.totalMs ?? 0,
      buildsListBytes: buildsIpc?.bytes ?? 0,
      buildsListCalls: buildsIpc?.count ?? 0,
      idleFrameP95Ms: sortedDeltas[p95Idx] ?? 0,
      idleDroppedFrames: sortedDeltas.filter((d) => d > 20).length,
      idleDomNodes: idle.domNodes,
      idleJsHeapMB: idle.jsHeapMB,
      idleCpuPct: totalCpu,
      idleWorkingSetMB: totalWorkingSetMB,
      firstUse,
      electronVersion: ready.sample.hardware?.electronVersion
    }
  } finally {
    cdp?.close()
    if (child.pid) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
        } catch {
          child.kill()
        }
      } else {
        child.kill('SIGTERM')
      }
    }
  }
}

function metricFromProbes(
  name: string,
  unit: string,
  cold: StartupProbeResult,
  warm: StartupProbeResult[],
  pick: (r: StartupProbeResult) => number
): BenchMetric {
  return {
    name,
    unit,
    direction: 'lower-is-better',
    cold: Math.round(pick(cold) * 100) / 100,
    warm: summarizeSamples(warm.map(pick))
  }
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const opts = parseCliArgs(process.argv.slice(2))
  const buildCount = opts.builds ?? 100
  const warmup = opts.warmup ?? 1
  const samples = opts.samples ?? 3

  const mainEntry = path.join(repoRoot, 'out', 'main', 'index.js')
  if (!existsSync(mainEntry)) {
    if (opts.build) {
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: repoRoot,
        stdio: 'inherit'
      })
    } else {
      throw new Error(
        `Missing ${mainEntry}. Run "npm run build" first (or pass --build to bench:startup).`
      )
    }
  }

  const fixtureRoot = path.join(repoRoot, 'out', 'bench', 'fixtures', `startup-${Date.now()}`)
  const wsDir = path.join(fixtureRoot, 'workspace')
  const coldProfile = path.join(fixtureRoot, 'profile-cold')
  const warmProfile = path.join(fixtureRoot, 'profile-warm')

  try {
    createSyntheticWorkspace(wsDir, buildCount, 'hytale')

    // Cold run: fresh isolated Chromium profile/cache
    const cold = await runElectronOnce(repoRoot, wsDir, coldProfile)

    // Warm-up launches on the warm profile
    for (let i = 0; i < warmup; i++) {
      await runElectronOnce(repoRoot, wsDir, warmProfile)
    }

    // Measured warm runs
    const warm: StartupProbeResult[] = []
    for (let i = 0; i < samples; i++) {
      warm.push(await runElectronOnce(repoRoot, wsDir, warmProfile))
    }

    const startupScenario: BenchScenarioResult = {
      id: `startup-gallery-${buildCount}`,
      title: `Electron startup, gallery ready & idle (${buildCount} builds)`,
      params: {
        builds: buildCount,
        buildsListCalls: warm[0]?.buildsListCalls ?? cold.buildsListCalls
      },
      metrics: [
        metricFromProbes('wall time to gallery ready', 'ms', cold, warm, (r) => r.wallMs),
        metricFromProbes(
          'wall time to first usable frame',
          'ms',
          cold,
          warm,
          (r) => r.wallFirstFrameMs
        ),
        metricFromProbes('main app-ready', 'ms', cold, warm, (r) => r.marks['app-ready'] ?? 0),
        metricFromProbes('main ipc-ready', 'ms', cold, warm, (r) => r.marks['ipc-ready'] ?? 0),
        metricFromProbes(
          'main ready-to-show',
          'ms',
          cold,
          warm,
          (r) => r.marks['ready-to-show'] ?? 0
        ),
        metricFromProbes('preload duration', 'ms', cold, warm, (r) => r.preloadDurationMs),
        metricFromProbes('renderer entry', 'ms', cold, warm, (r) => r.rendererEntryMs),
        metricFromProbes('renderer setup gate ready', 'ms', cold, warm, (r) => r.setupGateReadyMs),
        metricFromProbes('renderer shell mounted', 'ms', cold, warm, (r) => r.shellMountedMs),
        metricFromProbes('renderer initial route', 'ms', cold, warm, (r) => r.initialRouteMs),
        metricFromProbes('renderer gallery ready', 'ms', cold, warm, (r) => r.galleryReadyMs),
        metricFromProbes(
          'renderer first usable frame',
          'ms',
          cold,
          warm,
          (r) => r.firstUsableFrameMs
        ),
        metricFromProbes('builds:list IPC duration', 'ms', cold, warm, (r) => r.buildsListMs),
        metricFromProbes(
          'builds:list IPC payload',
          'KB',
          cold,
          warm,
          (r) => r.buildsListBytes / 1024
        ),
        metricFromProbes('idle frame p95', 'ms', cold, warm, (r) => r.idleFrameP95Ms),
        metricFromProbes(
          'idle dropped frames (>20ms)',
          'frames',
          cold,
          warm,
          (r) => r.idleDroppedFrames
        ),
        metricFromProbes('idle CPU', '%', cold, warm, (r) => r.idleCpuPct),
        metricFromProbes('idle total working set', 'MB', cold, warm, (r) => r.idleWorkingSetMB),
        metricFromProbes('idle renderer JS heap', 'MB', cold, warm, (r) => r.idleJsHeapMB),
        metricFromProbes('idle DOM nodes', 'nodes', cold, warm, (r) => r.idleDomNodes)
      ]
    }

    const firstUseScenario: BenchScenarioResult = {
      id: 'first-use-deferred',
      title: 'First-use latency of deferred features & lazy routes',
      metrics: [
        metricFromProbes(
          'first-use: command palette (Ctrl+K)',
          'ms',
          cold,
          warm,
          (r) => r.firstUse.commandPaletteMs
        ),
        metricFromProbes(
          'first-use: import builds dialog',
          'ms',
          cold,
          warm,
          (r) => r.firstUse.importDialogMs
        ),
        metricFromProbes(
          'first-use: shortcuts dialog (?)',
          'ms',
          cold,
          warm,
          (r) => r.firstUse.shortcutsDialogMs
        ),
        metricFromProbes(
          'first-use: settings route',
          'ms',
          cold,
          warm,
          (r) => r.firstUse.settingsRouteMs
        ),
        metricFromProbes(
          'first-use: workspace route + lazy docks',
          'ms',
          cold,
          warm,
          (r) => r.firstUse.workspaceRouteMs
        )
      ]
    }

    const report: BenchReport = {
      schemaVersion: 1,
      product: 'hytale',
      suite: 'startup',
      timestamp: new Date().toISOString(),
      hardware: collectHardwareMetadata(repoRoot, cold.electronVersion),
      config: { warmup, samples },
      scenarios: [startupScenario, firstUseScenario]
    }

    writeBenchReport(repoRoot, report, opts.out, opts.json)
  } finally {
    if (!opts.keepFixtures) {
      await new Promise((r) => setTimeout(r, 250))
      try {
        removeDirSafe(fixtureRoot)
      } catch {
        // Windows may briefly hold Chromium cache handles after taskkill; do not mask benchmark errors
      }
    }
  }
}

await main()
