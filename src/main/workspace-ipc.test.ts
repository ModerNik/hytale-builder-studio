import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings, type Requirement } from '@shared/api'
import type { McpDeps } from './agent/mcp'
import { STUDIO_TOOLS } from './agent/mcp'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { insideRepo } from './agent/permissions'

const state = vi.hoisted(() => ({
  theme: { themeSource: 'system', shouldUseDarkColors: true, on: vi.fn() },
  windowOptions: null as Record<string, unknown> | null,
  setBackgroundColor: vi.fn(),
  maximized: false,
  minimize: vi.fn(),
  maximize: vi.fn(),
  unmaximize: vi.fn(),
  close: vi.fn(),
  winListeners: new Map<string, (() => void)[]>(),
  handlers: new Map<string, (event: unknown, arg: unknown) => unknown>(),
  settings: null as Settings | null,
  sender: {},
  sendToRenderer: vi.fn(),
  jobs: [] as Record<string, unknown>[],
  showItemInFolder: vi.fn(),
  agent: 'off',
  auth: false,
  busyBuild: '',
  closeBuild: vi.fn(),
  closeAll: vi.fn(),
  park: vi.fn(),
  variants: [] as { build: string; lane: string; data: { status: string } }[],
  reviews: [] as unknown[],
  runtimeBusy: false,
  gitRoot: '',
  watch: vi.fn(async () => {}),
  dispose: vi.fn(async () => {}),
  bootstrap: vi.fn(async () => {}),
  prepareFolders: vi.fn(async () => {}),
  install: vi.fn(async () => {}),
  runtimeSave: null as ((s: Settings) => void) | null,
  create: vi.fn(async () => 'starter'),
  schematicCommit: vi.fn(async () => ({ build: 'starter' })),
  preview: vi.fn(async () => ({})),
  run: vi.fn(async () => 'D:/new workspace'),
  cancel: vi.fn(),
  recover: vi.fn(async () => {}),
  select: vi.fn(),
  reset: vi.fn(),
  clear: vi.fn(),
  unavailable: new Set<Requirement>(),
  validate: vi.fn<(workspace: string, protectedPaths?: string[]) => Promise<void>>(),
  jobRun: vi.fn(() => 1),
  patchline: 'release',
  checkOutput: 'Hytale target validated',
  writeAtomic: vi.fn(),
  bridgeCall: vi.fn(async () => ({})),
  send: vi.fn(async () => {}),
  variantStart: vi.fn(async () => {}),
  tools: null as McpDeps | null
}))
vi.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
    getPath: () => 'D:/app-data',
    getAppPath: () => process.cwd(),
    getVersion: () => '1.0.3',
    isPackaged: false
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: vi.fn(),
    decryptString: vi.fn()
  },
  BrowserWindow: class {
    constructor(options: Record<string, unknown>) {
      state.windowOptions = options
    }
    webContents = Object.assign(state.sender, {
      send: state.sendToRenderer,
      setWindowOpenHandler: vi.fn(),
      setZoomFactor: vi.fn(),
      on: vi.fn()
    })
    on = vi.fn((event: string, listener: () => void) => {
      const list = state.winListeners.get(event) ?? []
      list.push(listener)
      state.winListeners.set(event, list)
    })
    loadFile = vi.fn()
    isMinimized = (): boolean => false
    isMaximized = (): boolean => state.maximized
    minimize = state.minimize
    maximize = (): void => {
      state.maximized = true
      state.maximize()
      state.winListeners.get('maximize')?.forEach((fn) => fn())
    }
    unmaximize = (): void => {
      state.maximized = false
      state.unmaximize()
      state.winListeners.get('unmaximize')?.forEach((fn) => fn())
    }
    close = state.close
    focus = vi.fn()
    setBackgroundColor = state.setBackgroundColor
  },
  nativeTheme: state.theme,
  ipcMain: {
    handle: (name: string, handler: (event: unknown, arg: unknown) => unknown) =>
      state.handlers.set(name, handler)
  },
  net: { fetch: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn(), showItemInFolder: state.showItemInFolder }
}))
vi.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: vi.fn() },
  is: { dev: false }
}))
vi.mock('./app/settings', () => ({
  getSettings: () => state.settings,
  resolved: (s = state.settings) => s,
  projectSettings: () => state.settings,
  setSettings: (s: Settings) => (state.settings = s),
  pythonEnv: () => ({ HYB_WORKSPACE: state.settings!.workspace })
}))
vi.mock('./workspace/projects', async (original) => ({
  ...(await original<typeof import('./workspace/projects')>()),
  buildDir: (workspace: string, name: string) => join(workspace, 'builds', name),
  projectPatchline: () => state.patchline,
  draftPatchline: () => 'release',
  listBuilds: async () => [
    { name: 'starter', versions: [{ path: 'builds/starter/out/draft.prefab.json' }] }
  ],
  ProjectService: class {
    watch = state.watch
    dispose = state.dispose
    notifyBuild = vi.fn(async () => {})
  }
}))
vi.mock('./engine/jobs', () => ({
  JobService: class {
    list = (): typeof state.jobs => state.jobs
    clear = state.clear
    run = state.jobRun
  }
}))
vi.mock('./engine/bridge', () => ({
  PythonBridge: class {
    dispose = vi.fn()
    call = state.bridgeCall
  }
}))
vi.mock('./agent/provider-agent', () => ({
  ProviderAgent: class {
    constructor(d: { tools: typeof state.tools }) {
      state.tools = d.tools
    }
    state = (): { primary: { status: string }; threads: object } => ({
      primary: { status: state.agent },
      threads: {}
    })
    get authenticating(): boolean {
      return state.auth
    }
    busy = (): boolean => state.agent === 'running' || state.auth
    select = state.select
    reset = state.reset
    close = vi.fn()
    closeAll = state.closeAll
    busyOn = (build: string): boolean => state.busyBuild === build
    closeBuild = state.closeBuild
    send = state.send
    diagnose = async (): Promise<{ ok: boolean; detail: string }[]> => [
      { ok: !state.unavailable.has('ai'), detail: 'provider login needed' }
    ]
  }
}))
vi.mock('./agent/variants', () => ({
  VariantService: class {
    state = (): typeof state.variants => state.variants
    busy = (build?: string): boolean =>
      state.variants.some((v) => (!build || v.build === build) && v.data.status === 'running')
    closeAll = vi.fn()
    park = state.park
    reset = vi.fn()
    start = state.variantStart
  }
}))
vi.mock('./workspace/review', () => ({
  writeAtomic: state.writeAtomic,
  ReviewQueue: class {
    list = (): typeof state.reviews => state.reviews
  }
}))
vi.mock('./workspace/schematic-import', async (original) => ({
  ...(await original<typeof import('./workspace/schematic-import')>()),
  SchematicImports: class {
    buildOf = (): string => 'starter'
    commit = state.schematicCommit
  }
}))
vi.mock('./app/protocols', () => ({ registerSchemes: vi.fn(), handleProtocols: vi.fn() }))
vi.mock('./agent/mcp', async (original) => ({
  ...(await original<typeof import('./agent/mcp')>()),
  startMcp: () => ({ close: vi.fn() })
}))
vi.mock('./app/updater', () => ({ startUpdater: vi.fn() }))
vi.mock('./runtime/runtime', () => ({
  RuntimeService: class {
    constructor(d: { save: (s: Settings) => void }) {
      state.runtimeSave = d.save
    }
    install = state.install
    cancel = state.cancel
    get state(): { busy: boolean } {
      return { busy: state.runtimeBusy }
    }
  },
  packagedSource: () => ({ delivery: async () => ({ mode: 'bundled' }) }),
  installedGit: () => (state.unavailable.has('git') ? '' : 'git.exe'),
  command: async (_file: string, args: string[]) =>
    args.includes('--validate-target')
      ? state.checkOutput
      : args.includes('--show-toplevel')
        ? state.gitRoot || state.settings!.workspace
        : 'configured',
  engineCheck: async () => {
    if (state.unavailable.has('engine')) throw new Error('Install engine')
  },
  browserCheck: async () => {
    if (state.unavailable.has('browser')) throw new Error('Install Chromium')
  },
  packCheck: async () => {
    if (state.unavailable.has('pack'))
      throw new Error('Select a usable Hytale installation or render pack zip')
  }
}))
vi.mock('./runtime/setup', async (original) => ({
  ...(await original<typeof import('./runtime/setup')>()),
  prepareFolders: state.prepareFolders
}))
vi.mock('./workspace/paths', async (original) => ({
  ...(await original<typeof import('./workspace/paths')>()),
  writeAtomic: state.writeAtomic
}))
vi.mock('./workspace/workspace', () => ({
  noLinks: async () => {},
  bootstrapWorkspace: state.bootstrap,
  createBuild: state.create,
  validateWorkspace: state.validate
}))
vi.mock('./workspace/imports', () => ({
  ImportService: class {
    state = { busy: false, stage: 'idle', copied: 0, total: 0 }
    preview = state.preview
    run = state.run
    cancel = state.cancel
    recover = state.recover
  }
}))

async function invoke(channel: string, arg?: unknown): Promise<unknown> {
  return state.handlers.get(channel)!({ sender: state.sender }, arg)
}
beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  state.handlers.clear()
  state.winListeners.clear()
  state.windowOptions = null
  state.maximized = false
  state.theme.themeSource = 'system'
  state.theme.shouldUseDarkColors = true
  state.settings = SettingsSchema.parse({
    workspace: 'D:/old workspace',
    resources: 'D:/resources',
    runtime: 'D:/runtime',
    runtimeHome: 'D:/runtime-storage',
    cache: 'D:/cache',
    python: 'python.exe',
    pack: '',
    prefabs: '',
    claude: '',
    provider: 'ollama',
    codex: 'codex.exe',
    ollamaModel: 'existing-model',
    agentAllow: { starter: ['Read'] }
  })
  state.jobs = []
  state.agent = 'off'
  state.auth = false
  state.busyBuild = ''
  state.variants = []
  state.reviews = []
  state.runtimeBusy = false
  state.gitRoot = ''
  state.patchline = 'release'
  state.checkOutput = 'Hytale target validated'
  state.writeAtomic.mockClear()
  state.unavailable.clear()
  state.validate.mockImplementation(async (workspace, protectedPaths = []) => {
    if (!workspace || state.unavailable.has('workspace'))
      throw new Error('Choose a writable workspace')
    if (protectedPaths.some((p) => p && (insideRepo(p, workspace) || insideRepo(workspace, p))))
      throw new Error('Keep the workspace separate from application resources, runtime and cache')
  })
  state.run.mockResolvedValue('D:/new workspace')
  await import('./index')
  await vi.waitFor(() => expect(state.handlers.has('workspace:import')).toBe(true))
})

it('changes version only after the generator validates and rejects the current patchline', async () => {
  await expect(invoke('builds:upgrade', { name: 'starter', patchline: 'release' })).rejects.toThrow(
    'already uses release'
  )
  await expect(
    invoke('builds:upgrade', { name: 'starter', patchline: 'nightly' })
  ).rejects.toThrow()
  state.checkOutput = ''
  await expect(
    invoke('builds:upgrade', { name: 'starter', patchline: 'pre-release' })
  ).rejects.toThrow('hyb.cli.run')
  expect(state.writeAtomic).not.toHaveBeenCalled()
  state.checkOutput = 'Hytale target validated'
  await expect(
    invoke('builds:upgrade', { name: 'starter', patchline: 'pre-release' })
  ).resolves.toBeUndefined()
  expect(state.writeAtomic).toHaveBeenCalledWith(
    join(state.settings!.workspace, 'builds', 'starter', 'hytale.json'),
    '{"patchline":"pre-release"}\n'
  )
})

it('paints the window background for explicit themes and live system changes, and handles window controls IPC', async () => {
  if (process.platform !== 'darwin') {
    expect(state.windowOptions?.titleBarStyle).toBe('hidden')
    expect(state.windowOptions?.titleBarOverlay).toBeUndefined()
  }

  const setTheme = (theme: Settings['appearance']['theme']): Promise<unknown> =>
    invoke('settings:set', {
      ...state.settings,
      appearance: { ...state.settings!.appearance, theme, scale: 1.25 }
    })

  await setTheme('light')
  expect(state.theme.themeSource).toBe('light')
  expect(state.setBackgroundColor).toHaveBeenLastCalledWith('#f2f2f3')

  state.theme.shouldUseDarkColors = false
  await setTheme('dark')
  expect(state.theme.themeSource).toBe('dark')
  expect(state.setBackgroundColor).toHaveBeenLastCalledWith('#121316')

  await setTheme('system')
  expect(state.theme.themeSource).toBe('system')
  expect(state.setBackgroundColor).toHaveBeenLastCalledWith('#f2f2f3')
  state.theme.shouldUseDarkColors = true
  const updateTheme = state.theme.on.mock.calls.find(([event]) => event === 'updated')![1]
  updateTheme()
  expect(state.setBackgroundColor).toHaveBeenLastCalledWith('#121316')

  await expect(invoke('window:state')).resolves.toEqual({ maximized: false })
  await invoke('window:toggleMaximize')
  expect(state.maximize).toHaveBeenCalledTimes(1)
  expect(state.sendToRenderer).toHaveBeenLastCalledWith('window:state', { maximized: true })
  await expect(invoke('window:state')).resolves.toEqual({ maximized: true })

  await invoke('window:toggleMaximize')
  expect(state.unmaximize).toHaveBeenCalledTimes(1)
  expect(state.sendToRenderer).toHaveBeenLastCalledWith('window:state', { maximized: false })

  await invoke('window:minimize')
  expect(state.minimize).toHaveBeenCalledTimes(1)
  await invoke('window:close')
  expect(state.close).toHaveBeenCalledTimes(1)
})

it('rejects workspace actions during jobs, live sessions, authentication, variants, reviews and runtime installation', async () => {
  const preview = { source: 'D:/source', destination: 'D:/destination', assets: true }
  state.jobs = [{ state: 'running' }]
  await expect(invoke('workspace:preview', preview)).rejects.toThrow('Stop running')
  state.jobs = []
  state.agent = 'running'
  await expect(invoke('workspace:bootstrap')).rejects.toThrow('Stop running')
  state.agent = 'off'
  state.auth = true
  await expect(invoke('workspace:bootstrap')).rejects.toThrow('Stop running')
  state.auth = false
  state.variants = [{ build: 'starter', lane: 'A', data: { status: 'running' } }]
  await expect(invoke('workspace:recover', 'D:/destination')).rejects.toThrow('Stop running')
  await expect(
    invoke('settings:set', { ...state.settings, codex: 'other-codex.exe' })
  ).rejects.toThrow('provider programs')
  expect(state.park).not.toHaveBeenCalled()
  state.variants = []
  state.reviews = [{}]
  await expect(invoke('workspace:preview', preview)).rejects.toThrow('Stop running')
  state.reviews = []
  state.runtimeBusy = true
  await expect(invoke('builds:create', 'starter')).rejects.toThrow('runtime installation')
  await expect(invoke('builds:list')).resolves.toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'starter' })])
  )
  expect(state.preview).not.toHaveBeenCalled()
  expect(state.create).not.toHaveBeenCalled()
})

it('parks finished variants instead of refusing workspace, tool, program and engine changes', async () => {
  state.variants = [{ build: 'starter', lane: 'A', data: { status: 'idle' } }]
  const parks = async (change: () => unknown): Promise<void> => {
    state.park.mockClear()
    await change()
    expect(state.park).toHaveBeenCalled()
    expect(state.park.mock.calls[0][0]('starter')).toBe(true)
  }
  await parks(() => invoke('workspace:recover', 'D:/destination'))
  await parks(() => invoke('settings:set', { ...state.settings, git: 'D:/git.exe' }))
  await parks(() => invoke('settings:set', { ...state.settings, codex: 'other-codex.exe' }))
  await parks(() => state.runtimeSave!({ ...state.settings!, runtime: 'D:/new-engine' }))
})

it('creates builds while other builds work, one at a time, without closing their sessions', async () => {
  state.jobs = [{ state: 'running', spec: { build: 'castle' } }]
  state.agent = 'running'
  state.busyBuild = 'castle'
  state.variants = [{ build: 'castle', lane: 'A', data: { status: 'running' } }]
  state.reviews = [{ build: 'castle' }]
  let finish!: (name: string) => void
  state.create.mockReturnValueOnce(new Promise<string>((done) => (finish = done)))
  const first = invoke('builds:create', 'lego')
  const second = invoke('builds:create', 'harbor')
  await vi.waitFor(() => expect(state.create).toHaveBeenCalledTimes(1))
  await expect(invoke('builds:list')).resolves.toBeDefined()
  // the workspace itself can't change under a build being created
  await expect(invoke('workspace:bootstrap')).rejects.toThrow('build change in progress')
  expect(state.create).toHaveBeenCalledTimes(1)
  finish('lego')
  await expect(first).resolves.toBe('lego')
  await expect(second).resolves.toBe('starter')
  expect(state.closeAll).not.toHaveBeenCalled()
  expect(state.dispose).not.toHaveBeenCalled()

  // a failed one doesn't hold up the queue
  state.create.mockRejectedValueOnce(new Error('taken'))
  await expect(invoke('builds:create', 'lego')).rejects.toThrow('taken')
  await expect(invoke('builds:create', 'mill')).resolves.toBe('starter')

  await expect(
    invoke('builds:upgrade', { name: 'starter', patchline: 'pre-release' })
  ).resolves.toBe(undefined)
  expect(state.closeBuild).toHaveBeenCalledExactlyOnceWith('starter')
  state.busyBuild = 'starter'
  await expect(
    invoke('builds:upgrade', { name: 'starter', patchline: 'pre-release' })
  ).rejects.toThrow('on starter to finish')
  await expect(invoke('builds:archive', 'starter')).rejects.toThrow('on starter to finish')
})

it('refuses changes to a build while its variants, agent, review or job work', async () => {
  const changes = [
    ['builds:upgrade', { name: 'starter', patchline: 'pre-release' }],
    ['builds:archive', 'starter'],
    ['schematic:commit', { id: '56efb773-4f9a-4af1-aa28-2deacb1e58c6' }]
  ] as const
  const refused = async (message: string): Promise<void> => {
    for (const [channel, arg] of changes)
      await expect(invoke(channel, arg)).rejects.toThrow(message)
  }
  state.variants = [{ build: 'starter', lane: 'A', data: { status: 'running' } }]
  await refused('on starter to finish')
  state.variants = []
  state.busyBuild = 'starter'
  await refused('on starter to finish')
  state.busyBuild = ''
  state.reviews = [{ build: 'starter' }]
  await refused('on starter to finish')
  state.reviews = []
  state.jobs = [{ state: 'running', spec: { build: 'starter' } }]
  await refused('a job is running on starter')
  expect(state.schematicCommit).not.toHaveBeenCalled()
  expect(state.writeAtomic).not.toHaveBeenCalled()
  expect(state.dispose).not.toHaveBeenCalled()
  state.jobs = []
  await invoke(...changes[2])
  expect(state.schematicCommit).toHaveBeenCalled()
})

it('guards concurrent IPC and companion requests, permits cancellation, then activates through existing settings lifecycle', async () => {
  let finish!: (destination: string) => void
  state.run.mockReturnValueOnce(
    new Promise((done) => {
      finish = done
    })
  )
  const pending = invoke('workspace:import', '56efb773-4f9a-4af1-aa28-2deacb1e58c6')
  await vi.waitFor(() => expect(state.run).toHaveBeenCalled())
  for (const [channel, arg] of [
    ['jobs:run', {}],
    ['agent:send', {}],
    ['agent:login', undefined],
    ['runtime:install', 'git'],
    ['settings:set', state.settings],
    ['builds:create', 'starter']
  ])
    await expect(invoke(channel as string, arg)).rejects.toThrow('workspace operation')
  expect(() =>
    state.tools!.ask({ build: 'starter', question: '?', variants: [], parts: [] })
  ).toThrow('workspace operation')
  await invoke('workspace:cancel')
  expect(state.cancel).toHaveBeenCalled()
  finish('D:/new workspace')
  await pending
  expect(state.settings).toMatchObject({
    workspace: 'D:/new workspace',
    provider: 'ollama',
    codex: 'codex.exe',
    ollamaModel: 'existing-model',
    agentAllow: {}
  })
  expect(state.bootstrap).toHaveBeenCalledWith('D:/new workspace', '')
  expect(state.watch).toHaveBeenLastCalledWith('D:/new workspace')
  expect(state.reset).toHaveBeenCalled()
  expect(state.clear).toHaveBeenCalled()
})

it('keeps settings on import failure and releases the operation lock for retry', async () => {
  state.run.mockRejectedValueOnce(new Error('copy failed'))
  await expect(invoke('workspace:import', '56efb773-4f9a-4af1-aa28-2deacb1e58c6')).rejects.toThrow(
    'copy failed'
  )
  expect(state.settings!.workspace).toBe('D:/old workspace')
  expect(state.bootstrap).not.toHaveBeenCalled()
  expect(state.watch).toHaveBeenLastCalledWith('D:/old workspace')
  await expect(invoke('builds:create', 'starter')).resolves.toBe('starter')
  await expect(invoke('builds:create', 'Castle #2 (v1)')).resolves.toBe('starter')
  expect(state.create).toHaveBeenLastCalledWith(
    expect.anything(),
    'Castle #2 (v1)',
    expect.anything()
  )
  await expect(invoke('builds:create', 'a'.repeat(101))).rejects.toThrow()
  await expect(invoke('builds:create', 'line\nbreak')).rejects.toThrow()
})

it('requires usable tools, permits setup without textures or AI, and reopens without resetting configuration', async () => {
  state.settings!.prefabs = process.cwd()
  state.unavailable = new Set(['engine', 'pack', 'browser', 'git', 'ai'])
  const original = { ...state.settings! }
  await invoke('setup:progress', { step: 'hytale', completed: false })
  expect(state.settings!.setup).toEqual({ step: 'hytale', completed: false })
  await expect(invoke('setup:progress', { step: 'verify', completed: true })).rejects.toThrow(
    'Install engine'
  )
  expect(state.settings!.setup.completed).toBe(false)
  await expect(invoke('setup:progress', { step: 'ai', completed: false })).resolves.toBeDefined()
  state.unavailable = new Set(['ai', 'pack'])
  await invoke('setup:progress', { step: 'verify', completed: true })
  expect(state.settings!.setup.completed).toBe(true)
  await invoke('setup:progress', { step: 'welcome', completed: false })
  expect(state.settings).toMatchObject({
    ...original,
    setup: { step: 'welcome', completed: false }
  })
  expect(state.run).not.toHaveBeenCalled()
  expect(state.bootstrap).not.toHaveBeenCalled()
  state.unavailable.add('workspace')
  await expect(invoke('setup:progress', { step: 'verify', completed: true })).rejects.toThrow(
    'writable workspace'
  )
  expect(state.settings!.setup.completed).toBe(false)
  state.unavailable.clear()
  state.bootstrap.mockRejectedValueOnce(new Error('Git can be repaired later'))
  await expect(
    invoke('settings:set', { ...state.settings, workspace: 'D:/new workspace' })
  ).resolves.toMatchObject({ workspace: 'D:/new workspace' })
  state.settings!.workspace = ''
  await expect(
    invoke('settings:set', { ...state.settings, setup: { step: 'verify', completed: true } })
  ).rejects.toThrow('Ready step')
})

it('deduplicates automatic preparation, blocks mutations, and releases the lock after cancellation', async () => {
  let finish!: () => void
  state.prepareFolders.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = done
      })
  )
  const first = invoke('setup:prepare')
  const second = invoke('setup:prepare')
  await vi.waitFor(() => expect(state.prepareFolders).toHaveBeenCalledTimes(1))
  await expect(invoke('settings:set', state.settings)).rejects.toThrow('runtime installation')
  await invoke('runtime:cancel')
  finish()
  await expect(first).rejects.toThrow()
  await expect(second).rejects.toThrow()
  expect(state.bootstrap).not.toHaveBeenCalled()
  await expect(invoke('setup:prepare')).resolves.toBeUndefined()
  expect(state.bootstrap).toHaveBeenCalledTimes(1)
})

it('saves installed tools without converting automatic folders and Hytale detection into overrides', () => {
  const before = { ...state.settings! }
  state.runtimeSave!({
    ...before,
    runtime: 'D:/new-engine',
    python: '',
    assets: 'D:/detected-assets',
    assetsZip: 'D:/detected-Assets.zip',
    prefabs: 'D:/detected-exports'
  })
  expect(state.settings).toEqual({ ...before, runtime: 'D:/new-engine', python: '' })
})

it.each([NaN, 0, 2.5, 7, '3'])(
  'rejects variantCap %s in plain words without saving',
  async (cap) => {
    const original = state.settings
    await expect(invoke('settings:set', { ...state.settings, variantCap: cap })).rejects.toThrow(
      'Parallel variants must be a whole number from 2 to 6.'
    )
    expect(state.settings).toBe(original)
    await expect(
      invoke('settings:set', { ...state.settings, variantCap: 5 })
    ).resolves.toMatchObject({ variantCap: 5 })
  }
)

it.each(['resources', 'runtime', 'runtimeHome', 'cache'] as const)(
  'rejects moving %s into the current workspace without changing saved settings',
  async (key) => {
    const original = state.settings
    await expect(
      invoke('settings:set', { ...state.settings, [key]: join(state.settings!.workspace, key) })
    ).rejects.toThrow('separate')
    expect(state.settings).toBe(original)
    expect(state.bootstrap).not.toHaveBeenCalled()
  }
)

it('enforces engine, rendering, provider and export prerequisites through IPC', async () => {
  state.unavailable = new Set(['engine', 'pack', 'browser', 'ai'])
  await expect(invoke('jobs:run', { build: 'starter', part: 'check' })).rejects.toThrow(
    'Install engine'
  )
  await expect(
    invoke('bridge:call', {
      method: 'lint',
      params: { path: 'builds/starter/out/proto.prefab.json' }
    })
  ).rejects.toThrow('Install engine')
  await expect(invoke('builds:create', 'starter')).rejects.toThrow('Install engine')
  await expect(
    invoke('agent:send', {
      thread: '56efb773-4f9a-4af1-aa28-2deacb1e58c6',
      send: {
        provider: 'ollama',
        build: 'starter',
        text: 'hello',
        resume: null,
        model: null,
        effort: null
      }
    })
  ).rejects.toThrow('provider login needed')
  await expect(invoke('ship:finalize', { job: 1 })).rejects.toThrow('export folder')
  expect(state.jobRun).not.toHaveBeenCalled()
  expect(state.bridgeCall).not.toHaveBeenCalled()
  expect(state.send).not.toHaveBeenCalled()
  state.unavailable.delete('engine')
  state.unavailable.delete('ai')
  await invoke('availability:get', true)
  await expect(invoke('jobs:run', { build: 'starter', part: 'proto' })).rejects.toThrow(
    'render pack'
  )
  await expect(
    invoke('bridge:call', {
      method: 'render',
      params: { path: 'builds/starter/out/proto.prefab.json' }
    })
  ).rejects.toThrow('render pack')
  await expect(
    invoke('jobs:run', { build: 'starter', part: 'proto', noRender: true })
  ).resolves.toBe(1)
  expect(state.jobRun).toHaveBeenCalledWith(
    expect.objectContaining({ noRender: true }),
    state.settings
  )
  await expect(
    invoke('variants:start', {
      build: 'starter',
      lanes: [{ lane: 'A', text: 'hello' }],
      from: null,
      model: null,
      effort: null
    })
  ).resolves.toBeUndefined()
  expect(state.variantStart).toHaveBeenCalled()
  state.gitRoot = 'D:/parent repository'
  await invoke('availability:get', true)
  await expect(invoke('ship:commit', { build: 'starter', message: 'save' })).rejects.toThrow(
    'parent repository'
  )
})

it('gates companion and application viewer tools while keeping existing sheets available without Python', async () => {
  state.unavailable = new Set(['engine', 'pack', 'browser'])
  const root = mkdtempSync(join(tmpdir(), 'studio companion '))
  try {
    state.settings!.workspace = root
    mkdirSync(join(root, 'builds/starter/out'), { recursive: true })
    writeFileSync(join(root, 'builds/starter/out/sheet.png'), 'existing sheet')
    const call = (name: string, args: Record<string, unknown>): Promise<unknown> =>
      STUDIO_TOOLS.find((t) => t.name === name)!.run(state.tools!, args)
    await expect(
      call('show_in_viewer', { path: 'builds/starter/out/draft.prefab.json' })
    ).rejects.toThrow('render pack')
    await expect(
      call('request_review', { build: 'starter', question: '?', variants: ['draft'] })
    ).rejects.toThrow('render pack')
    await expect(
      call('show_sheet', { paths: ['builds/starter/out/sheet.png'] })
    ).resolves.toMatchObject({
      content: [{ type: 'text', text: expect.stringContaining('showing') }]
    })
    await expect(
      call('show_sheet', { paths: ['builds/starter/out/sheet.png', 'builds/starter/out/gone.png'] })
    ).rejects.toThrow('no such file: builds/starter/out/gone.png')
    expect(state.bridgeCall).not.toHaveBeenCalled()
    expect(state.tools!.status()).toMatchObject({ jobs: [], reviews: [] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('finalizes into a custom targetDir while enforcing workspace checks and scopes ship:reveal to exported files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-ship-ipc-'))
  const staging = join(root, 'staging')
  const customOut = join(root, 'custom-out')
  const outside = join(root, 'secret.txt')
  try {
    mkdirSync(join(staging, 'Starter'), { recursive: true })
    mkdirSync(customOut, { recursive: true })
    const stagedFile = join(staging, 'Starter', 'starter.prefab.json')
    writeFileSync(stagedFile, 'payload')
    writeFileSync(outside, 'secret')

    state.settings!.workspace = root
    state.settings!.prefabs = ''
    state.settings!.patchline = 'release'
    state.jobs = [
      {
        id: 7,
        state: 'done',
        staging,
        patchline: 'release',
        spec: { build: 'starter', part: 'full', ship: true },
        events: [{ event: 'copied', path: stagedFile }]
      }
    ]
    state.showItemInFolder.mockReset()

    // Even with targetDir, workspace availability must still be enforced
    state.validate.mockRejectedValueOnce(new Error('workspace invalid'))
    await invoke('availability:get', true)
    await expect(invoke('ship:finalize', { job: 7, targetDir: customOut })).rejects.toThrow(
      'workspace invalid'
    )

    // With a valid workspace, custom targetDir bypasses missing default prefabs folder
    state.validate.mockResolvedValue(undefined)
    await invoke('availability:get', true)
    const exported = (await invoke('ship:finalize', { job: 7, targetDir: customOut })) as string
    expect(exported).toBe(join(customOut, 'Starter', 'starter.prefab.json'))

    // ship:reveal allows the finalized file and rejects arbitrary or relative paths
    await expect(invoke('ship:reveal', exported)).resolves.toBeUndefined()
    expect(state.showItemInFolder).toHaveBeenCalledWith(exported)
    await expect(invoke('ship:reveal', outside)).rejects.toThrow('Only exported prefab files')
    await expect(invoke('ship:reveal', 'relative/file.prefab.json')).rejects.toThrow('absolute')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('validates dump job target paths and blocks escaping workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-dump-ipc-'))
  try {
    mkdirSync(join(root, 'builds/starter/out'), { recursive: true })
    writeFileSync(join(root, 'builds/starter/out/v1.prefab.json'), '{}')
    state.settings!.workspace = root

    await expect(
      invoke('jobs:run', {
        part: 'dump',
        build: 'starter',
        path: '../outside.prefab.json',
        axis: 'y',
        index: 0
      })
    ).rejects.toThrow('workspace')

    await expect(
      invoke('jobs:run', {
        part: 'dump',
        build: 'starter',
        path: 'builds/starter/build.py',
        axis: 'y',
        index: 0
      })
    ).rejects.toThrow('.prefab.json or .lpf')

    await expect(
      invoke('jobs:run', {
        part: 'dump',
        build: 'starter',
        path: 'builds/starter/out/v1.prefab.json',
        axis: 'y',
        index: 0
      })
    ).resolves.toBe(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
