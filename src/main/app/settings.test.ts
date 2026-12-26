import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dir: '', packaged: false }))
vi.mock('electron', () => ({
  app: {
    getPath: () => state.dir,
    getAppPath: () => process.cwd(),
    get isPackaged() {
      return state.packaged
    }
  }
}))
afterEach(() => {
  state.packaged = false
  vi.unstubAllEnvs()
  vi.useRealTimers()
  vi.doUnmock('../runtime/detect')
  if (state.dir) rmSync(state.dir, { recursive: true, force: true })
})

describe('loading settings', () => {
  it('adds provider defaults without resetting existing version 2 settings or credentials', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio provider settings '))
    const raw = {
      version: 2,
      workspace: 'workspace',
      claude: 'my-claude.exe',
      agentAllow: { tower: ['Read'] },
      variantCap: 4
    }
    // versions up to 1.2.1 could store API key billing; the setting no longer exists
    const old = { ...raw, claudeAuth: 'apiKey' }
    const file = join(state.dir, 'settings.json')
    writeFileSync(file, JSON.stringify(old))
    const { getSettings, setSettings } = await import('./settings')
    const s = getSettings()
    expect(s).toMatchObject({
      ...raw,
      provider: 'claude',
      codex: '',
      gitBash: '',
      ollamaEndpoint: 'http://127.0.0.1:11434',
      ollamaModel: ''
    })
    setSettings({ ...s, provider: 'codex' })
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.agentAllow).toEqual(raw.agentAllow)
    expect(saved).not.toHaveProperty('claudeAuth')
    expect(existsSync(file + '.v1.bak')).toBe(false)
  })
  it('loads a version 1 file as is: compatible fields kept, unknown keys ignored, file untouched', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings сборка '))
    const file = join(state.dir, 'settings.json')
    const legacy = JSON.stringify({
      repo: 'old checkout',
      python: 'D:/old checkout/.venv/Scripts/python.exe',
      pack: 'D:/old checkout/pack.zip',
      jar: 'client.jar',
      schematics: '',
      claude: ''
    })
    writeFileSync(file, legacy)
    const { getSettings } = await import('./settings')
    const s = getSettings()
    expect(s).toMatchObject({
      version: 2,
      workspace: '',
      importSource: '',
      python: 'D:/old checkout/.venv/Scripts/python.exe',
      pack: 'D:/old checkout/pack.zip',
      patchline: 'release',
      exportMode: 'folder',
      variantCap: 3
    })
    expect(s).not.toHaveProperty('repo')
    expect(s).not.toHaveProperty('jar')
    expect(readFileSync(file, 'utf8')).toBe(legacy)
    expect(readdirSync(state.dir)).toEqual(['settings.json'])
  })

  it('falls back per field instead of failing to start on an invalid value', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings invalid '))
    const file = join(state.dir, 'settings.json')
    const raw = JSON.stringify({ version: 1, workspace: 'kept', claude: 7, variantCap: 9 })
    writeFileSync(file, raw)
    const { getSettings } = await import('./settings')
    expect(getSettings()).toMatchObject({
      version: 2,
      workspace: 'kept',
      claude: '',
      variantCap: 3
    })
    expect(readFileSync(file, 'utf8')).toBe(raw)
  })

  it('backs up corrupt JSON settings.json to .bak and recovers with defaults', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings corrupt '))
    const file = join(state.dir, 'settings.json')
    writeFileSync(file, '{not valid json')
    const { getSettings } = await import('./settings')
    expect(getSettings()).toMatchObject({ version: 2, workspace: '', variantCap: 3 })
    const backups = readdirSync(state.dir).filter((f) => f.startsWith('settings.json.corrupt-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(state.dir, backups[0]), 'utf8')).toBe('{not valid json')
  })

  it('fills Hytale linter defaults on legacy and partial settings and saves rule toggles', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings linter '))
    const file = join(state.dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        workspace: 'workspace',
        // Includes legacy Minecraft keys (`floating`, `gravity`) which must be ignored cleanly
        linter: { enabled: false, rules: { dark: false, floating: true, gravity: false } }
      })
    )
    const { getSettings, setSettings } = await import('./settings')
    const s = getSettings()
    expect(s.linter).toEqual({
      enabled: false,
      rules: {
        invalid: true,
        filler_broken: true,
        filler_overlap: true,
        support: true,
        dark: false,
        gap: true,
        clip: true
      }
    })
    setSettings({
      ...s,
      linter: { enabled: true, rules: { ...s.linter.rules, support: false } }
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).linter.rules.support).toBe(false)
  })

  it('defaults shortcuts to {} and persists command overrides including explicit unbinds', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings shortcuts '))
    const file = join(state.dir, 'settings.json')
    const { getSettings, setSettings } = await import('./settings')
    const initial = getSettings()
    expect(initial.shortcuts).toEqual({})

    setSettings({
      ...initial,
      shortcuts: { 'workspace.isolatePart': 'Alt+I', 'help.shortcuts': null }
    })
    expect(JSON.parse(readFileSync(file, 'utf8')).shortcuts).toEqual({
      'workspace.isolatePart': 'Alt+I',
      'help.shortcuts': null
    })

    vi.resetModules()
    const reloaded = await import('./settings')
    expect(reloaded.getSettings().shortcuts).toEqual({
      'workspace.isolatePart': 'Alt+I',
      'help.shortcuts': null
    })
  })

  it('applies BS_* env overrides in development and ignores them when packaged', async () => {
    vi.resetModules()
    state.dir = mkdtempSync(join(tmpdir(), 'studio settings env '))
    vi.stubEnv('BS_WORKSPACE', 'D:\\Dev\\Workspace')
    vi.stubEnv('BS_PROVIDER', 'codex')
    vi.stubEnv('BS_SETUP_COMPLETED', 'true')
    const devSettings = await import('./settings')
    expect(devSettings.getSettings()).toMatchObject({
      workspace: 'D:\\Dev\\Workspace',
      provider: 'codex',
      setup: { step: 'verify', completed: true }
    })

    vi.resetModules()
    state.packaged = true
    const packagedSettings = await import('./settings')
    expect(packagedSettings.getSettings()).toMatchObject({
      workspace: '',
      provider: 'claude',
      setup: { step: 'welcome', completed: false }
    })
  })

  it('inherits default profile settings into an empty isolated dev profile unless BS_CLEAN_PROFILE is set', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'studio base profile '))
    try {
      writeFileSync(
        join(baseDir, 'settings.json'),
        JSON.stringify({
          version: 2,
          workspace: 'D:\\Real\\Workspace',
          runtime: 'C:\\Runtime\\engine-1',
          prefabs: 'D:\\Prefabs',
          setup: { step: 'verify', completed: true }
        })
      )

      vi.resetModules()
      state.dir = mkdtempSync(join(tmpdir(), 'studio isolated profile '))
      vi.stubEnv('BS_PROVIDER', 'codex')
      const dev = await import('./settings')
      dev.setDevBaseUserData(baseDir)
      expect(dev.getSettings()).toMatchObject({
        workspace: 'D:\\Real\\Workspace',
        runtime: 'C:\\Runtime\\engine-1',
        prefabs: 'D:\\Prefabs',
        provider: 'codex',
        setup: { step: 'verify', completed: true }
      })

      vi.resetModules()
      vi.stubEnv('BS_CLEAN_PROFILE', '1')
      const clean = await import('./settings')
      clean.setDevBaseUserData(baseDir)
      expect(clean.getSettings()).toMatchObject({
        workspace: '',
        runtime: '',
        prefabs: '',
        provider: 'codex',
        setup: { step: 'welcome', completed: false }
      })
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })
})

it('looks for Hytale Assets.zip once per patchline in 5 seconds, not on every resolved() call', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubEnv('BS_ASSETS_ZIP', '')
  vi.stubEnv('BS_HYTALE_HOME', '')
  vi.stubEnv('BS_PACK', '')
  state.dir = mkdtempSync(join(tmpdir(), 'studio settings hytale '))
  const findAssetsZip = vi.fn(
    (_home: string | null, patchline = 'release') => `${patchline}-Assets.zip`
  )
  vi.doMock('../runtime/detect', () => ({
    findClaude: () => null,
    findHytaleHome: () => 'D:\\Games\\Hytale',
    findAssetsZip,
    hytaleModsDirs: () => []
  }))
  const { getSettings, resolved } = await import('./settings')
  const assets = (patchline?: 'release' | 'pre-release'): string =>
    resolved(getSettings(), patchline).assetsZip
  expect([assets(), assets(), assets()].every((p) => p.endsWith('release-Assets.zip'))).toBe(true)
  expect(findAssetsZip).toHaveBeenCalledTimes(1)
  expect(assets('pre-release')).toMatch(/pre-release-Assets\.zip$/)
  expect(assets('pre-release')).toMatch(/pre-release-Assets\.zip$/)
  expect(findAssetsZip).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(5001)
  assets()
  expect(findAssetsZip).toHaveBeenCalledTimes(3)
})
