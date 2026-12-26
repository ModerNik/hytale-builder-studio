import { app, BrowserWindow, dialog, nativeTheme, net, shell } from 'electron'
import { delimiter, join, relative, resolve } from 'path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import {
  type Settings,
  type AppState,
  type HytalePatchline,
  type JobUpdate,
  UI_SCALES
} from '@shared/api'
import { PythonBridge } from './engine/bridge'
import { JobService } from './engine/jobs'
import { createBuildDeltaEvent, draftPatchline, ProjectService } from './workspace/projects'
import { disposeWorldPool, getWorldPool, handleProtocols, registerSchemes } from './app/protocols'
import { existsSync, constants, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { access, stat } from 'fs/promises'
import { ReviewQueue } from './workspace/review'
import { listWorlds, savesDirs, type World } from './workspace/site'
import { ReviewService } from './services/review-service'
import {
  getSettings,
  projectSettings,
  pythonEnv,
  resolved,
  setDevBaseUserData,
  setSettings
} from './app/settings'
import { configuredExportDestination } from './app/locations'
import { loadDevEnv } from './app/dev-env'
import { isAllowedNavigationUrl } from './app/navigation'
import { startMcp, type McpDeps } from './agent/mcp'
import { batchDeltas } from './agent/delta-batch'
import { agentResources } from './agent/agent-resources'
import { VariantService } from './agent/variants'
import { startUpdater } from './app/updater'
import { ProviderAgent } from './agent/provider-agent'
import { toolPath } from './workspace/paths'
import {
  browserCheck,
  command,
  engineCheck,
  installedGit,
  packCheck,
  packagedSource,
  RuntimeService
} from './runtime/runtime'
import { validateWorkspace } from './workspace/workspace'
import { ImportService } from './workspace/imports'
import { SchematicImports } from './workspace/schematic-import'
import { AvailabilityService } from './runtime/availability'
import { protectedStorage } from './runtime/setup'
import { createHandle } from './ipc/guard'
import { registerSetup } from './ipc/setup'
import { registerWorkspace } from './ipc/workspace'
import { registerReview } from './ipc/review'
import { registerAgent } from './ipc/agent'
import { registerVariants } from './ipc/variants'
import { registerRefs } from './ipc/refs'
import { registerEditor } from './ipc/editor'
import { registerRender } from './ipc/render'
import { perfMark } from './app/perf'

perfMark('main-entry')

registerSchemes()

// Load local .env* files in development only (never in packaged builds or unit tests).
if (!app.isPackaged && !process.env['VITEST']) {
  setDevBaseUserData(app.getPath('userData'))
  loadDevEnv(app.getAppPath())
}

// BS_USER_DATA=out/test-profile runs on an isolated profile (cookies, cache, local writes) while inheriting
// the default profile's settings and `.env*` unless BS_CLEAN_PROFILE=1; set before anything below reads userData.
if (process.env['BS_USER_DATA']) app.setPath('userData', resolve(process.env['BS_USER_DATA']))

/** What changes while the app runs; the IPC handlers in ./ipc read and write it through the context. */
const state = {
  win: null as BrowserWindow | null,
  appState: null as AppState | null,
  workspaceBusy: false,
  buildOperations: 0,
  preparing: undefined as Promise<void> | undefined,
  preparation: undefined as AbortController | undefined
}
const broadcast = (channel: string, payload?: unknown): void => {
  if (!state.win || state.win.isDestroyed?.() || state.win.webContents.isDestroyed?.()) return
  state.win.webContents.send(channel, payload)
}

const jobs = new JobService((u: JobUpdate) => {
  broadcast('jobs:update', u)
  if (u.kind === 'end') {
    const job = jobs.list().find((j) => j.id === u.id)
    if (job?.spec.build)
      void projects.notifyBuild(resolved().workspace, job.spec.build, ['summary', 'out'])
  }
})
const bridge = new PythonBridge()
const partsBridge = new PythonBridge(true)
const versionBridges = new Map<string, PythonBridge>()

function bridgeFor(method: string, patchline?: HytalePatchline): PythonBridge {
  const parts = ['parts', 'part_file', 'part_colors'].includes(method)
  if (!patchline) return parts ? partsBridge : bridge
  const key = `${patchline}:${parts}`
  const existing = versionBridges.get(key)
  if (existing) {
    versionBridges.delete(key)
    versionBridges.set(key, existing)
    return existing
  }
  for (const [id, worker] of versionBridges) {
    if (versionBridges.size < 4) break
    if (!worker.busy) {
      worker.dispose()
      versionBridges.delete(id)
    }
  }
  const worker = new PythonBridge(parts, () => resolved(getSettings(), patchline))
  versionBridges.set(key, worker)
  return worker
}
const disposeBridges = (): void => {
  bridge.dispose()
  partsBridge.dispose()
  for (const worker of versionBridges.values()) worker.dispose()
  versionBridges.clear()
}
const projects = new ProjectService((event) => broadcast('builds:changed', event))
const reviews = new ReviewQueue(
  (req) => {
    broadcast('review:request', req)
    if (state.win?.isMinimized()) state.win.restore()
    state.win?.focus()
  },
  (id) => broadcast('review:closed', id)
)
const reviewService = new ReviewService({
  workspace: () => resolved().workspace,
  queue: reviews,
  onBuildChanged: async (repo, build, areas) => {
    broadcast('builds:changed', await createBuildDeltaEvent(repo, build, areas))
  }
})

/** What the agent tools act on: the companion MCP server and the embedded agent share these. */
const toolDeps: McpDeps = {
  show: async (path, build) => {
    workspaceReady()
    await availability.requireFor(
      resolved(getSettings(), draftPatchline(resolved().workspace, path)),
      'viewer'
    )
    workspaceReady()
    toolPath(resolved().workspace, path)
    broadcast('app:show', { path, build })
  },
  sheet: async (paths, build) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    for (const path of paths)
      if (!existsSync(toolPath(resolved().workspace, path)))
        throw new Error(`no such file: ${path}`)
    broadcast('app:sheet', { paths, build })
  },
  status: () => ({
    open: state.appState,
    jobs: jobs
      .list()
      .filter((j) => j.state === 'running')
      .map((j) => ({ id: j.id, build: j.spec.build, part: j.spec.part, stage: j.stage })),
    reviews: reviewService.pendingReviews()
  }),
  versions: async (build) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    return reviewService.listVersions(build)
  },
  ask: (req, signal) => {
    workspaceReady()
    return availability.require('viewer').then(() => {
      workspaceReady()
      return reviewService.askReview(req, signal)
    })
  },
  requestReview: async (req, signal) => {
    workspaceReady()
    await availability.require('viewer')
    workspaceReady()
    return reviewService.requestReview(req, signal)
  },
  logRound: async (build, markdown) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    await reviewService.logRound({ build, markdown })
  },
  build: {
    settings: () => resolved(),
    ready: async (feature, settings) => {
      workspaceReady()
      await availability.requireFor(settings, feature)
      workspaceReady()
    },
    runtimeIdle: () => {
      if (runtime.state.busy || state.preparing)
        throw new Error('Wait for runtime installation to finish')
    },
    trash: (path) => trash(path),
    design: reviewService,
    versions: (build) => reviewService.listVersions(build),
    worlds: () => worlds(),
    get terrain() {
      return getWorldPool()
    },
    bridge: (build, method, params) =>
      bridgeFor(method, projectSettings(build).patchline).call(method, params) as never,
    get variants() {
      return variants
    },
    broadcast
  }
}
const agentDeps = {
  settings: () => resolved(),
  projectSettings,
  addRule: (build: string, rule: string) => {
    const s = getSettings()
    const rules = s.agentAllow[build] ?? []
    if (!rules.includes(rule))
      setSettings({ ...s, agentAllow: { ...s.agentAllow, [build]: [...rules, rule] } })
  },
  tools: toolDeps
}
const authStates = new Map<string, string>()
const streamed = batchDeltas(broadcast)
const agent = new ProviderAgent(
  {
    ...agentDeps,
    emit: (channel, payload) => {
      streamed(channel, payload)
      const { thread, data } = payload as { thread: string | null; data: unknown }
      if (channel === 'agent:state' && thread === null) {
        const state = data as { provider: string; auth: string | null; error: string | null }
        const next = JSON.stringify([state.auth, state.error])
        const before = authStates.get(state.provider) ?? JSON.stringify([null, null])
        authStates.set(state.provider, next)
        if (before !== next) availability.invalidateAi()
      }
    }
  },
  join(app.getPath('userData'), 'providers'),
  (url) => shell.openExternal(url)
)
const variants = new VariantService(
  (build, lane, provider, emit) => agent.lane(build, lane, provider, emit),
  () => agent.selected,
  streamed,
  () => getSettings().variantCap
)

const servicesIdle = (): void => {
  workspaceReady()
  if (state.buildOperations) throw new Error('Wait for the build change in progress to finish')
  if (
    jobs.list().some((j) => j.state === 'running') ||
    agent.busy() ||
    variants.busy() ||
    reviews.list().length
  )
    throw new Error(
      'Stop running agents, variants and jobs, and finish reviews/sign-in before continuing'
    )
}
const workspaceReady = (): void => {
  if (state.workspaceBusy)
    throw new Error('Wait for the workspace operation to finish, or cancel the import')
}
const imports = new ImportService(
  (destination) => protectedStorage(resolved(), app.getPath('userData'), destination),
  (s) => broadcast('workspace:state', s)
)
const schematicImports = new SchematicImports({
  settings: resolved,
  env: pythonEnv,
  target: (build, patchline) =>
    build ? projectSettings(build) : resolved(getSettings(), patchline ?? getSettings().patchline),
  chooseFile: async () => {
    if (!state.win) return null
    const result = await dialog.showOpenDialog(state.win, {
      title: 'Choose a prefab',
      properties: ['openFile'],
      filters: [{ name: 'Hytale prefabs (.prefab.json, .lpf)', extensions: ['json', 'lpf'] }]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }
})
/** Moves or replaces the whole workspace, so nothing else may run. Work on one build uses buildOperation. */
const workspaceOperation = async <T>(fn: () => Promise<T>): Promise<T> => {
  servicesIdle()
  if (runtime.state.busy) throw new Error('Wait for runtime installation to finish')
  agent.closeAll() // idle threads end; their sessions stay resumable
  variants.park(() => true)
  state.workspaceBusy = true
  try {
    await projects.dispose()
    disposeBridges()
    return await fn()
  } finally {
    try {
      await projects.watch(resolved().workspace)
    } finally {
      state.workspaceBusy = false
      broadcast('builds:changed', { kind: 'full', reason: 'workspace-operation' })
    }
  }
}
let buildQueue: Promise<unknown> = Promise.resolve()
/** Creates or changes one build while the others keep working. Queued: names, folders and Git setup are shared. */
const buildOperation = async <T>(fn: () => Promise<T>): Promise<T> => {
  workspaceReady()
  if (runtime.state.busy) throw new Error('Wait for runtime installation to finish')
  const { workspace } = resolved()
  const watched = existsSync(join(workspace, 'builds'))
  state.buildOperations++
  const run = buildQueue.then(fn)
  buildQueue = run.catch(() => {})
  try {
    return await run
  } finally {
    state.buildOperations--
    // the watcher starts only once builds/ exists
    if (!watched) await projects.watch(workspace)
    broadcast('builds:changed', { kind: 'full', reason: 'workspace-operation' })
  }
}
const source = packagedSource(
  app.isPackaged
    ? join(process.resourcesPath, 'runtime-delivery')
    : join(app.getAppPath(), 'out/runtime/delivery'),
  app.getVersion(),
  (url, options) => net.fetch(url, options)
)
const runtime = new RuntimeService({
  settings: () => resolved(),
  save: (s) => {
    const before = resolved()
    const next = { ...getSettings() }
    // Keep automatic folder and launcher detection automatic after installing tools.
    for (const key of ['runtime', 'python', 'previousRuntime', 'git', 'browser'] as const)
      if (s[key] !== before[key]) next[key] = s[key]
    setSettings(next)
    disposeBridges()
    agent.reset()
    variants.park(() => true)
    availability.invalidate(true, true)
  },
  idle: servicesIdle,
  home: () => join(app.getPath('userData'), 'runtime'),
  extractScript: app.isPackaged
    ? join(process.resourcesPath, 'runtime/extract.ps1')
    : join(app.getAppPath(), 'runtime/extract.ps1'),
  appVersion: app.getVersion(),
  ...source,
  emit: (s) => {
    broadcast('runtime:state', { ...s, busy: s.busy || !!state.preparing })
    if (!s.busy) availability.invalidate(true, true)
  }
})

const protectedPaths = (s: Settings): string[] => protectedStorage(s, app.getPath('userData'))
const diagnosticEnv = (s: Settings): NodeJS.ProcessEnv => {
  const env = pythonEnv(s)
  return {
    ...env,
    PYTHONPATH: env.PYTHONPATH?.split(delimiter)
      .filter((p) => p !== s.workspace)
      .join(delimiter)
  }
}
const fileStamp = (path: string): string => {
  try {
    const { size, mtimeMs } = statSync(path)
    return `${size}:${mtimeMs}`
  } catch {
    return '-'
  }
}
const passesFile = (): string => join(app.getPath('userData'), 'availability.json')
const availability = new AvailabilityService({
  settings: () => resolved(),
  changed: () => broadcast('availability:changed'),
  // Python, headless Chromium and the pack check cost seconds of CPU: a pass is reused on the next launch
  // while the app version and these files are unchanged.
  // shortcut: a development interpreter's pip installs don't touch python.exe; Settings → re-check covers it.
  fingerprint: (requirement, s) =>
    requirement === 'engine' || requirement === 'browser'
      ? [
          app.getVersion(),
          fileStamp(s.python),
          fileStamp(join(s.runtime, 'runtime.json')),
          fileStamp(s.browser)
        ].join()
      : requirement === 'pack'
        ? [app.getVersion(), fileStamp(s.pack)].join()
        : undefined,
  store: {
    read: () => JSON.parse(readFileSync(passesFile(), 'utf8')),
    write: (passes) => writeFileSync(passesFile(), JSON.stringify(passes))
  },
  probe: async (requirement, s) => {
    switch (requirement) {
      case 'workspace':
        return validateWorkspace(s.workspace, protectedPaths(s))
      case 'engine':
        return engineCheck(s, diagnosticEnv(s))
      case 'browser':
        return browserCheck(s, undefined, false, diagnosticEnv(s))
      case 'pack':
        return packCheck(s, diagnosticEnv(s), !!getSettings().pack)
      case 'export': {
        const dest = configuredExportDestination(s)
        if (!dest) {
          if (s.exportMode === 'world') throw new Error('Choose a Hytale world save for export')
          if (s.exportMode === 'asset-pack')
            throw new Error('Choose a Mods folder and asset pack name for export')
          throw new Error('Choose a prefabs export folder')
        }
        const dirToCheck =
          dest.mode === 'world'
            ? dest.worldPath
            : dest.mode === 'asset-pack'
              ? dest.modsDir
              : dest.dir
        if (!(await stat(dirToCheck)).isDirectory())
          throw new Error('Export destination must be a folder')
        await access(dirToCheck, constants.W_OK)
        return dirToCheck
      }
      case 'ai': {
        const [check] = await agent.diagnose(s.provider)
        if (!check.ok) throw new Error(check.detail)
        return check.detail
      }
      case 'git': {
        const git = installedGit(s.git)
        if (!git) throw new Error('Install portable Git in Runtime settings')
        return command(git, ['--version'], { timeout: 10000 })
      }
      case 'identity': {
        const git = installedGit(s.git)
        if (!git || !s.workspace) throw new Error('Select a workspace and install Git')
        const root = await command(git, ['rev-parse', '--show-toplevel'], {
          cwd: s.workspace,
          timeout: 10000
        })
        if (relative(s.workspace, root))
          throw new Error(
            'Initialize workspace Git in Settings before committing; a parent repository cannot own this workspace'
          )
        const name = await command(git, ['config', 'user.name'], {
          cwd: s.workspace,
          timeout: 10000
        })
        const email = await command(git, ['config', 'user.email'], {
          cwd: s.workspace,
          timeout: 10000
        })
        if (!name || !email) throw new Error('Save workspace commit identity in Runtime settings')
        return `${name} <${email}>`
      }
    }
  }
})

const saveSettings = (s: Settings, checked = false): Settings => {
  const old = resolved()
  const next = resolved(s)
  const changed =
    (
      [
        'workspace',
        'resources',
        'runtime',
        'runtimeHome',
        'browser',
        'git',
        'cache',
        'assets',
        'python',
        'hytaleHome',
        'patchline',
        'assetsZip',
        'pack',
        'exportMode',
        'exportWorld',
        'exportAssetPack',
        'exportModsDir',
        'prefabs',
        'saves',
        'claude'
      ] as const
    ).some((key) => old[key] !== next[key]) ||
    JSON.stringify(old.extraPacks) !== JSON.stringify(next.extraPacks)
  if (changed && !checked) servicesIdle()
  // choosing another provider only decides where the next thread runs
  const providerChanged = old.provider !== next.provider
  const programChanged = (['codex', 'gitBash', 'ollamaEndpoint', 'ollamaModel'] as const).some(
    (key) => old[key] !== next[key]
  )
  if (programChanged && (agent.busy() || variants.busy() || reviews.list().length))
    throw new Error(
      'Stop running agents and variants, and finish reviews/sign-in before changing provider programs.'
    )
  // the Always rules change while the form is open: the form never owns them
  const saved = setSettings({
    ...s,
    agentAllow: old.workspace === next.workspace ? getSettings().agentAllow : {}
  })
  applyTheme()
  // paths and the Hytale patchline key every check; the provider settings key the AI check
  if (changed) availability.invalidate(true, true)
  else if (providerChanged || programChanged) broadcast('availability:changed')
  const now = resolved()
  if (programChanged || changed) {
    agent.reset()
    variants.park(() => true)
  } else if (providerChanged) agent.select()
  if (changed) disposeBridges()
  if (old.workspace !== now.workspace) {
    agent.closeAll()
    variants.reset()
    jobs.clear()
    state.appState = null
    if (!state.workspaceBusy) void projects.watch(now.workspace)
    broadcast('builds:changed', { kind: 'full', reason: 'workspace-switch' })
  }
  return saved
}

/** The worlds the Location screen offers. */
const worlds = (): Promise<World[]> => {
  const s = resolved()
  return listWorlds(savesDirs(s.hytaleHome, s.patchline, s.saves))
}

const trash = (p: string): Promise<void> => shell.trashItem(p)
const idle = (build: string): void => {
  if (jobs.list().some((j) => j.state === 'running' && j.spec.build === build))
    throw new Error(`a job is running on ${build}`)
}
/** Nothing works on this build; other builds don't matter. */
const buildIdle = (build: string): void => {
  idle(build)
  if (
    agent.busyOn(build) ||
    variants.busy(build) ||
    reviews.list().some((review) => review.build === build)
  )
    throw new Error(`Wait for the agent, variants and reviews on ${build} to finish`)
}

/** Everything the IPC handlers in ./ipc share: the live state, the services and the helpers that tie them. */
const ctx = {
  state,
  broadcast,
  jobs,
  bridge,
  partsBridge,
  versionBridges,
  bridgeFor,
  projects,
  reviews,
  reviewService,
  agent,
  variants,
  servicesIdle,
  workspaceReady,
  imports,
  schematicImports,
  workspaceOperation,
  buildOperation,
  buildIdle,
  source,
  runtime,
  protectedPaths,
  diagnosticEnv,
  availability,
  saveSettings,
  idle,
  trash,
  worlds
}
export type IpcContext = typeof ctx

function registerIpc(): void {
  const handle = createHandle(ctx)
  for (const register of [
    registerSetup,
    registerWorkspace,
    registerReview,
    registerAgent,
    registerVariants,
    registerRefs,
    registerEditor,
    registerRender
  ])
    register(ctx, handle)
}

// Window background per theme: --surface-bg (renderer app/styles/main.css as sRGB)
const WINDOW_BG = {
  dark: '#121316',
  light: '#f2f2f3'
}
const windowBg = (): string => {
  const { theme } = getSettings().appearance
  const mode = theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : theme
  return WINDOW_BG[mode]
}
// themeSource also sets the renderer's prefers-color-scheme, which picks the CSS theme (renderer/public/theme.js)
function applyTheme(): void {
  if (nativeTheme.themeSource !== getSettings().appearance.theme)
    nativeTheme.themeSource = getSettings().appearance.theme
  paintChrome()
  state.win?.webContents.setZoomFactor(getSettings().appearance.scale)
}
// Ctrl - / + / 0 step the saved UI scale; before-input-event so focused editors and the 3D view can't swallow it
function zoomKeys(e: Electron.Event, input: Electron.Input): void {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
  const now = getSettings().appearance.scale
  const scale = ['=', '+'].includes(input.key)
    ? (UI_SCALES.find((s) => s > now + 0.001) ?? now)
    : ['-', '_'].includes(input.key)
      ? (UI_SCALES.findLast((s) => s < now - 0.001) ?? now)
      : input.key === '0'
        ? 1
        : undefined
  if (scale === undefined) return
  e.preventDefault()
  if (scale === now) return
  const s = getSettings()
  broadcast('settings:changed', setSettings({ ...s, appearance: { ...s.appearance, scale } }))
  applyTheme()
}
function paintChrome(): void {
  if (!state.win) return
  state.win.setBackgroundColor(windowBg())
}

function createWindow(): void {
  state.win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 480,
    show: false,
    backgroundColor: windowBg(),
    autoHideMenuBar: true,
    title: 'Hytale Builder Studio',
    // One bar: the Shell header is the title bar. Non-macOS renders caption buttons in the DOM so modals,
    // scrims and tooltips layer above them; macOS keeps native traffic lights with titleBarOverlay for env insets.
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { titleBarOverlay: true, trafficLightPosition: { x: 14, y: 14 } }
      : {}),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      zoomFactor: getSettings().appearance.scale
    }
  })
  const emitWindowState = (): void =>
    broadcast('window:state', { maximized: !!state.win?.isMaximized() })
  state.win.on('maximize', emitWindowState)
  state.win.on('unmaximize', emitWindowState)
  state.win.on('restore', emitWindowState)
  state.win.webContents.on('before-input-event', zoomKeys)
  perfMark('window-created')
  state.win.webContents.on('did-finish-load', () => perfMark('did-finish-load')) // perfMark keeps the first
  state.win.on('ready-to-show', () => {
    perfMark('ready-to-show')
    state.win?.show()
  })
  state.win.on('closed', () => (state.win = null))
  state.win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // no remote content in this window, ever
  const rendererIndexHtml = join(__dirname, '../renderer/index.html')
  state.win.webContents.on('will-navigate', (e, url) => {
    if (
      !isAllowedNavigationUrl(url, {
        isDev: is.dev,
        devUrl: process.env['ELECTRON_RENDERER_URL'],
        indexHtmlPath: rendererIndexHtml
      })
    ) {
      e.preventDefault()
    }
  })
  perfMark('window-load')
  if (is.dev && process.env['ELECTRON_RENDERER_URL'])
    void state.win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void state.win.loadFile(rendererIndexHtml)
}

app.whenReady().then(() => {
  perfMark('app-ready')
  electronApp.setAppUserModelId('dev.hytale-builder-studio')
  app.on('browser-window-created', (_, w) => optimizer.watchWindowShortcuts(w))
  handleProtocols()
  // versions up to 1.0.0 kept an Anthropic API key here; nothing can use or remove it any more
  rmSync(join(app.getPath('userData'), 'anthropic-key.bin'), { force: true })
  registerIpc()
  perfMark('ipc-ready')
  applyTheme()
  nativeTheme.on('updated', paintChrome) // 'system' follows the OS while the app runs
  createWindow()
  // the watcher's first scan of builds/ waits for the window to paint; the renderer asks for the list itself
  state.win?.on('ready-to-show', () => void projects.watch(resolved().workspace))
  const mcp = startMcp(toolDeps, () => agentResources(resolved()).instructions)
  startUpdater((s) => broadcast('updater:state', s))
  app.on('will-quit', () => {
    state.preparation?.abort()
    imports.cancel()
    runtime.cancel()
    jobs.dispose()
    disposeBridges()
    disposeWorldPool()
    void projects.dispose()
    void agent.cancelLogin().catch(() => {})
    mcp.close()
    agent.dispose()
    variants.closeAll()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
      state.win?.on('ready-to-show', () => void projects.watch(resolved().workspace))
    }
  })
})

app.on('window-all-closed', () => {
  jobs.dispose()
  disposeBridges()
  disposeWorldPool()
  void projects.dispose()
  if (process.platform !== 'darwin') app.quit()
})
