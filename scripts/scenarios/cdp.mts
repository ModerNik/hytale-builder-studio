import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path from 'node:path'
import type { MilestoneRecord, ScenarioDiagnosticBundle } from '../../src/shared/scenarios.ts'

export interface ConsoleEntry {
  timestamp: string
  level: string
  source: 'console' | 'exception' | 'log'
  text: string
}

export interface LaunchOptions {
  repoRoot: string
  profileDir: string
  workspaceDir: string
  replaySpec?: string
  replaySpeed?: number
  replaySeed?: number
  extraEnv?: Record<string, string | undefined>
  timeoutMs?: number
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

async function waitForCdpTarget(
  port: number,
  timeoutMs: number,
  child: ChildProcess,
  getMainLogs: () => string[]
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const tail = getMainLogs().slice(-20).join('\n')
      throw new Error(
        `Electron exited prematurely (code=${child.exitCode}) before CDP target became available.${tail ? `\nMain output:\n${tail}` : ''}`
      )
    }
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
      // Electron debugging server still warming up
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  const tail = getMainLogs().slice(-20).join('\n')
  throw new Error(
    `Timed out waiting for Electron CDP target on port ${port}.${tail ? `\nMain output:\n${tail}` : ''}`
  )
}

interface CdpMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { message?: string }
}

function formatRemoteArg(arg: {
  value?: unknown
  description?: string
  unserializableValue?: string
}): string {
  if (arg.value !== undefined) {
    return typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value)
  }
  return arg.description ?? arg.unserializableValue ?? ''
}

export class ScenarioApp {
  private ws: WebSocket
  private child: ChildProcess
  private seq = 0
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >()
  readonly consoleEntries: ConsoleEntry[] = []
  readonly mainLogs: string[] = []
  private readonly maxLogs = 400
  private closed = false

  private constructor(ws: WebSocket, child: ChildProcess, initialMainLogs: string[]) {
    this.ws = ws
    this.child = child
    this.mainLogs = initialMainLogs

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id)
        if (!waiter) return
        this.pending.delete(msg.id)
        if (msg.error) waiter.reject(new Error(msg.error.message ?? 'CDP error'))
        else waiter.resolve(msg.result ?? {})
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const type = String(msg.params?.type ?? 'log')
        const args = (msg.params?.args as { value?: unknown; description?: string }[]) ?? []
        const text = args.map(formatRemoteArg).join(' ')
        this.pushConsole({
          timestamp: new Date().toISOString(),
          level: type,
          source: 'console',
          text
        })
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails as
          { text?: string; exception?: { description?: string } } | undefined
        const text = details?.exception?.description || details?.text || 'Uncaught exception'
        this.pushConsole({
          timestamp: new Date().toISOString(),
          level: 'error',
          source: 'exception',
          text
        })
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry as { level?: string; text?: string } | undefined
        if (entry?.text) {
          this.pushConsole({
            timestamp: new Date().toISOString(),
            level: entry.level ?? 'info',
            source: 'log',
            text: entry.text
          })
        }
      }
    })
  }

  private pushConsole(entry: ConsoleEntry): void {
    this.consoleEntries.push(entry)
    if (this.consoleEntries.length > this.maxLogs) this.consoleEntries.shift()
  }

  get consoleErrorCount(): number {
    return this.consoleEntries.filter((e) => e.source === 'console' && e.level === 'error').length
  }

  get pageErrorCount(): number {
    return this.consoleEntries.filter((e) => e.source === 'exception').length
  }

  static async launch(options: LaunchOptions): Promise<ScenarioApp> {
    const timeoutMs = options.timeoutMs ?? 30000
    const port = await freePort()
    const req = createRequire(import.meta.url)
    const electronBin = req('electron') as unknown as string
    const mainEntry = path.join(options.repoRoot, 'out', 'main', 'index.js')

    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env['ELECTRON_RUN_AS_NODE']
    for (const key of Object.keys(env)) {
      if (key.startsWith('BS_') || key.startsWith('MCB_') || key.startsWith('HYB_')) {
        delete env[key]
      }
    }
    env['BS_USER_DATA'] = options.profileDir
    env['BS_PERF'] = '1'
    env['BS_PROVIDER_REPLAY'] = options.replaySpec ?? 'default'
    env['BS_PROVIDER_REPLAY_SPEED'] = String(options.replaySpeed ?? 0)
    env['BS_PROVIDER_REPLAY_SEED'] = String(options.replaySeed ?? 17)
    for (const [k, v] of Object.entries(options.extraEnv ?? {})) {
      if (v === undefined) delete env[k]
      else env[k] = v
    }

    const mainLogs: string[] = []
    const pushMain = (prefix: string, chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue
        mainLogs.push(`[${prefix}] ${line}`)
        if (mainLogs.length > 400) mainLogs.shift()
      }
    }

    const child = spawn(electronBin, [`--remote-debugging-port=${port}`, mainEntry], {
      cwd: options.repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout?.on('data', (c: Buffer) => pushMain('stdout', c))
    child.stderr?.on('data', (c: Buffer) => pushMain('stderr', c))

    try {
      const wsUrl = await waitForCdpTarget(port, timeoutMs, child, () => mainLogs)
      const ws = new WebSocket(wsUrl)
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener('open', () => resolve(), { once: true })
        ws.addEventListener('error', () => reject(new Error(`CDP WebSocket failed for ${wsUrl}`)), {
          once: true
        })
      })
      const app = new ScenarioApp(ws, child, mainLogs)
      await app.send('Runtime.enable')
      await app.send('Log.enable')
      await app.send('Page.enable')
      return app
    } catch (e) {
      killChildProcess(child)
      throw e
    }
  }

  async send(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    const exc = res.exceptionDetails as
      { text?: string; exception?: { description?: string } } | undefined
    if (exc) {
      throw new Error(exc.exception?.description || exc.text || 'CDP evaluation failed')
    }
    const remote = res.result as { value?: T } | undefined
    return remote?.value as T
  }

  async waitFor<T>(
    label: string,
    expression: string,
    timeoutMs = 20000,
    intervalMs = 50
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs
    let lastErr: unknown
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate<T>(expression)
        if (value) return value
        lastErr = undefined
      } catch (e) {
        lastErr = e
      }
      await new Promise((r) => setTimeout(r, intervalMs))
    }
    const suffix = lastErr ? ` (last error: ${String(lastErr)})` : ''
    throw new Error(`Timed out after ${timeoutMs}ms waiting for milestone "${label}"${suffix}`)
  }

  async clickMouse(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none'
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    })
  }

  async setInputValue(selector: string, value: string): Promise<void> {
    const ok = await this.evaluate<boolean>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`)
    if (!ok) throw new Error(`Input element not found for selector: ${selector}`)
  }

  async clickButtonByText(
    text: string,
    opts?: { exact?: boolean; rootSelector?: string }
  ): Promise<void> {
    const exact = opts?.exact ?? false
    const rootSelector = opts?.rootSelector ?? ''
    const found = await this.evaluate<string | null>(`(() => {
      const root = ${JSON.stringify(rootSelector)} ? document.querySelector(${JSON.stringify(rootSelector)}) : document;
      if (!root) return 'root-missing';
      const buttons = [...root.querySelectorAll('button')];
      const match = buttons.find((b) => {
        if (b.disabled) return false;
        const rect = b.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return false;
        const label = (b.textContent || '').replace(/\\s+/g, ' ').trim();
        const aria = (b.getAttribute('aria-label') || '').trim();
        if (${JSON.stringify(exact)}) return label === ${JSON.stringify(text)} || aria === ${JSON.stringify(text)};
        return label.includes(${JSON.stringify(text)}) || aria.includes(${JSON.stringify(text)});
      });
      if (!match) return 'button-missing';
      match.click();
      return null;
    })()`)
    if (found) {
      throw new Error(`Could not click button "${text}" (${found})`)
    }
  }

  async pressKey(
    key: string,
    opts: { ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}
  ): Promise<void> {
    await this.evaluate<void>(`(() => {
      const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', {
        key: ${JSON.stringify(key)},
        ctrlKey: ${Boolean(opts.ctrlKey)},
        shiftKey: ${Boolean(opts.shiftKey)},
        altKey: ${Boolean(opts.altKey)},
        bubbles: true,
        cancelable: true
      }));
    })()`)
  }

  async captureDiagnostics(diagDir: string, error: unknown): Promise<ScenarioDiagnosticBundle> {
    mkdirSync(diagDir, { recursive: true })
    const errorSummary = error instanceof Error ? error.message : String(error)
    const bundle: ScenarioDiagnosticBundle = {
      dir: diagDir,
      errorSummary,
      consoleErrors: this.consoleErrorCount,
      pageErrors: this.pageErrorCount
    }

    try {
      const shot = await this.send('Page.captureScreenshot', { format: 'png' })
      if (typeof shot.data === 'string' && shot.data.length > 0) {
        const p = path.join(diagDir, 'screenshot.png')
        writeFileSync(p, Buffer.from(shot.data, 'base64'))
        bundle.screenshotPath = p
      }
    } catch {
      // Window may already be closed
    }

    try {
      const dom = await this.evaluate<string>(`(() => {
        const clone = document.documentElement.cloneNode(true);
        return '<!doctype html>\\n' + clone.outerHTML;
      })()`)
      if (dom) {
        const p = path.join(diagDir, 'dom.html')
        writeFileSync(p, dom, 'utf8')
        bundle.domSnapshotPath = p
      }
    } catch {
      // Ignore snapshot failures if renderer crashed
    }

    try {
      const state = await this.evaluate<Record<string, unknown>>(`(async () => {
        const safe = async (fn) => {
          try { return await fn(); } catch (e) { return { error: String(e) }; }
        };
        const storage = {};
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k) storage[k] = localStorage.getItem(k);
          }
        } catch {}
        return {
          href: location.href,
          hash: location.hash,
          title: document.title,
          headings: [...document.querySelectorAll('h1, h2, h3')].map((h) => h.textContent?.trim()).filter(Boolean).slice(0, 20),
          buttons: [...document.querySelectorAll('button')].map((b) => ({
            text: (b.textContent || '').replace(/\\s+/g, ' ').trim(),
            ariaLabel: b.getAttribute('aria-label'),
            disabled: b.disabled
          })).slice(0, 40),
          settings: window.studio?.settings?.get ? await safe(() => window.studio.settings.get()) : null,
          availability: window.studio?.availability?.get ? await safe(() => window.studio.availability.get(false)) : null,
          builds: window.studio?.builds?.list ? await safe(() => window.studio.builds.list()) : null,
          jobs: window.studio?.jobs?.list ? await safe(() => window.studio.jobs.list()) : null,
          pendingReviews: window.studio?.review?.pending ? await safe(() => window.studio.review.pending()) : null,
          perf: window.studio?.perf?.sample ? await safe(() => window.studio.perf.sample()) : null,
          localStorage: storage
        };
      })()`)
      const p = path.join(diagDir, 'state.json')
      writeFileSync(p, JSON.stringify(state, null, 2) + '\n', 'utf8')
      bundle.stateSnapshotPath = p
    } catch {
      // Ignore state capture errors on dead target
    }

    const consolePath = path.join(diagDir, 'console.json')
    writeFileSync(consolePath, JSON.stringify(this.consoleEntries, null, 2) + '\n', 'utf8')
    bundle.consoleLogPath = consolePath

    const mainLogPath = path.join(diagDir, 'main.log')
    writeFileSync(mainLogPath, this.mainLogs.join('\n') + '\n', 'utf8')
    bundle.mainLogPath = mainLogPath

    writeFileSync(
      path.join(diagDir, 'summary.json'),
      JSON.stringify({ ...bundle, timestamp: new Date().toISOString() }, null, 2) + '\n',
      'utf8'
    )
    return bundle
  }

  async close(gracefulTimeoutMs = 4000): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.evaluate<void>(`(() => {
        if (window.studio?.window?.close) window.studio.window.close();
        else window.close();
      })()`)
      const deadline = Date.now() + gracefulTimeoutMs
      while (Date.now() < deadline && this.child.exitCode === null) {
        await new Promise((r) => setTimeout(r, 50))
      }
    } catch {
      // Proceed to forced termination if IPC/CDP is unreachable
    } finally {
      try {
        this.ws.close()
      } catch {
        // Ignore close error
      }
      killChildProcess(this.child)
    }
  }
}

function killChildProcess(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      try {
        child.kill()
      } catch {
        // Process already exited
      }
    }
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      // Process already exited
    }
  }
}

export class MilestoneTracker {
  private readonly startedAt = performance.now()
  readonly records: MilestoneRecord[] = []

  record(id: string, label: string, detail?: string): MilestoneRecord {
    const entry: MilestoneRecord = {
      id,
      label,
      elapsedMs: Math.round((performance.now() - this.startedAt) * 10) / 10,
      ...(detail ? { detail } : {})
    }
    this.records.push(entry)
    return entry
  }

  async wait<T>(
    app: ScenarioApp,
    id: string,
    label: string,
    expression: string,
    timeoutMs = 20000
  ): Promise<T> {
    const value = await app.waitFor<T>(label, expression, timeoutMs)
    this.record(id, label)
    return value
  }
}
