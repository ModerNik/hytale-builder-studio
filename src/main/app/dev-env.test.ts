import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import {
  applyDevEnvSettings,
  devResourcesDir,
  isCleanProfile,
  loadDevEnv,
  readDevBaseSettings,
  resolveGitMainWorktree
} from './dev-env'

const dirs: string[] = []
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('loadDevEnv', () => {
  it('loads .env files in precedence order without overwriting shell variables', () => {
    const dir = makeTemp('studio-dev-env-')
    writeFileSync(
      join(dir, '.env'),
      '\uFEFFBS_WORKSPACE=D:\\Files\\Games\\Hytale\\new\\tab\nBS_PROVIDER=claude\nBS_SAVES=D:\\Saves\n'
    )
    writeFileSync(join(dir, '.env.local'), 'BS_PROVIDER=codex\nBS_CACHE=C:\\Cache\\local\n')
    writeFileSync(join(dir, '.env.development'), 'BS_CACHE=C:\\Cache\\dev\n')
    writeFileSync(join(dir, '.env.development.local'), 'BS_SAVES=D:\\Saves\\dev-local\n')

    const env: NodeJS.ProcessEnv = { BS_WORKSPACE: 'D:\\Shell\\Workspace' }
    const loaded = loadDevEnv(dir, env)

    expect(loaded).toHaveLength(4)
    expect(env.BS_WORKSPACE).toBe('D:\\Shell\\Workspace')
    expect(env.BS_PROVIDER).toBe('codex')
    expect(env.BS_CACHE).toBe('C:\\Cache\\dev')
    expect(env.BS_SAVES).toBe('D:\\Saves\\dev-local')
  })

  it('preserves Windows backslashes and ignores missing files', () => {
    const dir = makeTemp('studio-dev-env-win-')
    writeFileSync(
      join(dir, '.env'),
      "BS_WORKSPACE=D:\\Files\\new\\test\\repo\nBS_PACK='C:\\Users\\name\\packs\\vanilla.zip'\n"
    )

    const env: NodeJS.ProcessEnv = {}
    const loaded = loadDevEnv(dir, env)

    expect(loaded).toEqual([join(dir, '.env')])
    expect(env.BS_WORKSPACE).toBe('D:\\Files\\new\\test\\repo')
    expect(env.BS_PACK).toBe('C:\\Users\\name\\packs\\vanilla.zip')
  })

  it('falls back to the primary git checkout .env from a linked worktree while preferring worktree overrides', () => {
    const mainRepo = makeTemp('studio-main-repo-')
    const worktree = makeTemp('studio-worktree-')
    const wtGitDir = join(mainRepo, '.git', 'worktrees', 'feat-test')
    mkdirSync(wtGitDir, { recursive: true })
    writeFileSync(join(wtGitDir, 'commondir'), '../..\n')
    writeFileSync(join(worktree, '.git'), `gitdir: ${wtGitDir.replace(/\\/g, '/')}\n`)

    writeFileSync(
      join(mainRepo, '.env'),
      'BS_WORKSPACE=D:\\Main\\Workspace\nBS_PROVIDER=claude\nBS_CACHE=C:\\Main\\Cache\n'
    )
    writeFileSync(join(worktree, '.env.local'), 'BS_PROVIDER=codex\n')

    expect(resolveGitMainWorktree(worktree)).toBe(mainRepo)
    expect(resolveGitMainWorktree(mainRepo)).toBeNull()

    const env: NodeJS.ProcessEnv = { BS_CACHE: 'C:\\Shell\\Cache' }
    expect(loadDevEnv(worktree, env)).toEqual([
      join(worktree, '.env.local'),
      join(mainRepo, '.env')
    ])
    expect(env).toMatchObject({
      BS_WORKSPACE: 'D:\\Main\\Workspace',
      BS_PROVIDER: 'codex',
      BS_CACHE: 'C:\\Shell\\Cache'
    })
  })

  it('takes only the profile folder from .env files for a clean profile', () => {
    const dir = makeTemp('studio-dev-env-clean-')
    writeFileSync(
      join(dir, '.env'),
      'BS_USER_DATA=out/dev-profile\nBS_WORKSPACE=D:\\Ignored\\Workspace\n'
    )
    const env: NodeJS.ProcessEnv = { BS_CLEAN_PROFILE: '1' }
    loadDevEnv(dir, env)
    expect(env).toEqual({ BS_CLEAN_PROFILE: '1', BS_USER_DATA: 'out/dev-profile' })
  })

  it('honors BS_CLEAN_PROFILE set in a .env file', () => {
    const dir = makeTemp('studio-dev-env-clean-file-')
    writeFileSync(join(dir, '.env'), 'BS_CLEAN_PROFILE=1\n')
    writeFileSync(join(dir, '.env.local'), 'BS_WORKSPACE=D:\\Ignored\\Workspace\n')
    const env: NodeJS.ProcessEnv = {}
    loadDevEnv(dir, env)
    expect(isCleanProfile(env)).toBe(true)
    expect(env.BS_WORKSPACE).toBeUndefined()
  })
})

describe('readDevBaseSettings', () => {
  it('inherits the default profile settings and materializes implicit default folders', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    mkdirSync(join(defaultUserData, 'runtime', 'current'), { recursive: true })
    mkdirSync(join(defaultUserData, 'cache'))
    mkdirSync(join(defaultUserData, 'prefabs'))
    writeFileSync(
      join(defaultUserData, 'settings.json'),
      JSON.stringify({
        version: 2,
        workspace: 'D:\\Real\\Workspace',
        setup: { step: 'verify', completed: true },
        runtimeHome: '',
        cache: '',
        prefabs: ''
      })
    )

    const base = readDevBaseSettings(defaultUserData, isolatedUserData, { env: {} })
    expect(base).toMatchObject({
      workspace: 'D:\\Real\\Workspace',
      setup: { step: 'verify', completed: true },
      runtime: join(defaultUserData, 'runtime', 'current'),
      runtimeHome: '',
      cache: join(defaultUserData, 'cache'),
      prefabs: join(defaultUserData, 'prefabs')
    })
  })

  it('uses the runtime of a custom runtimeHome but never installs into it', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    const read = (settings: object): Record<string, unknown> | null => {
      writeFileSync(join(defaultUserData, 'settings.json'), JSON.stringify(settings))
      return readDevBaseSettings(defaultUserData, isolatedUserData, { env: {} })
    }
    expect(read({ runtimeHome: 'D:\\Tools' })).toMatchObject({
      runtime: join('D:\\Tools', 'current'),
      runtimeHome: ''
    })
    expect(read({ runtimeHome: 'D:\\Tools', runtime: 'D:\\Tools\\engine-1' })).toMatchObject({
      runtime: 'D:\\Tools\\engine-1',
      runtimeHome: ''
    })
  })

  it('returns null when userData is unchanged, missing, or BS_CLEAN_PROFILE is set', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    writeFileSync(join(defaultUserData, 'settings.json'), JSON.stringify({ workspace: 'D:\\W' }))

    expect(readDevBaseSettings(defaultUserData, defaultUserData, { env: {} })).toBeNull()
    expect(
      readDevBaseSettings(defaultUserData, isolatedUserData, { env: { BS_CLEAN_PROFILE: 'true' } })
    ).toBeNull()
    expect(
      readDevBaseSettings(join(defaultUserData, 'missing'), isolatedUserData, { env: {} })
    ).toBeNull()
  })
})

describe('devResourcesDir', () => {
  it('prefers local repo resources, falls back to installed resources, and respects BS_CLEAN_PROFILE', () => {
    const appPath = makeTemp('studio-app-')
    const localAppData = makeTemp('studio-localappdata-')
    const installed = join(localAppData, 'Programs', 'hytale-builder-studio', 'resources', 'engine')
    mkdirSync(installed, { recursive: true })

    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData })).toBe(installed)
    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData, BS_CLEAN_PROFILE: '1' })).toBe(
      join(appPath, 'out/runtime/engine/resources')
    )

    const local = join(appPath, 'out/runtime/engine/resources')
    mkdirSync(local, { recursive: true })
    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData })).toBe(local)
  })
})

describe('applyDevEnvSettings', () => {
  const base = (): Record<string, unknown> => ({
    version: 2,
    workspace: '',
    setup: { step: 'welcome', completed: false },
    saves: '',
    resources: '',
    runtime: '',
    runtimeHome: '',
    previousRuntime: '',
    browser: '',
    git: '',
    cache: '',
    assets: '',
    importSource: '',
    python: '',
    schematics: '',
    jar: '',
    claude: '',
    provider: 'claude',
    codex: '',
    gitBash: '',
    ollamaEndpoint: 'http://127.0.0.1:11434',
    ollamaModel: '',
    pack: '',
    agentAllow: {},
    variantCap: 3,
    appearance: { theme: 'dark', scale: 1 }
  })

  it('applies all supported setup settings and skips blank values', () => {
    const merged = applyDevEnvSettings(base(), {
      BS_SETUP_COMPLETED: 'true',
      BS_WORKSPACE: 'D:\\Files\\Games\\Hytale\\builder-studio',
      BS_ASSETS: 'D:\\Files\\Games\\Hytale\\builder-studio\\assets',
      BS_RESOURCES: 'C:\\Programs\\builder-studio\\resources\\engine',
      BS_RUNTIME_HOME: 'C:\\AppData\\builder-studio\\runtime',
      BS_RUNTIME: 'C:\\AppData\\builder-studio\\runtime\\engine-1',
      BS_PREVIOUS_RUNTIME: 'C:\\AppData\\builder-studio\\runtime\\engine-0',
      BS_CACHE: 'C:\\AppData\\builder-studio\\cache',
      BS_IMPORT_SOURCE: 'D:\\Code\\ai-builder',
      BS_HYTALE_HOME: 'D:\\Games\\Hytale',
      BS_PATCHLINE: 'pre-release',
      BS_ASSETS_ZIP: 'D:\\Games\\Hytale\\Assets.zip',
      BS_PREFABS: 'D:\\Files\\prefabs',
      BS_SAVES: 'D:\\Files\\saves',
      BS_EXPORT_MODE: 'asset-pack',
      BS_EXPORT_ASSET_PACK: 'MyPack',
      BS_EXPORT_MODS_DIR: 'D:\\Games\\Hytale\\UserData\\Mods',
      BS_EXTRA_PACKS: '["D:\\\\Mods\\\\A.zip","D:\\\\Mods\\\\B"]',
      BS_PACK: 'C:\\AppData\\cache\\packs\\vanilla.zip',
      BS_CLAUDE: 'C:\\Users\\me\\.local\\bin\\claude.exe',
      BS_PROVIDER: 'codex',
      BS_CODEX: '',
      BS_OLLAMA_ENDPOINT: 'http://127.0.0.1:11434',
      BS_OLLAMA_MODEL: 'qwen3:14b',
      BS_VARIANT_CAP: '4',
      BS_THEME: 'light',
      BS_SCALE: '1.25'
    })

    const parsed = SettingsSchema.parse(merged)
    expect(parsed).toMatchObject({
      workspace: 'D:\\Files\\Games\\Hytale\\builder-studio',
      assets: 'D:\\Files\\Games\\Hytale\\builder-studio\\assets',
      resources: 'C:\\Programs\\builder-studio\\resources\\engine',
      runtimeHome: 'C:\\AppData\\builder-studio\\runtime',
      runtime: 'C:\\AppData\\builder-studio\\runtime\\engine-1',
      previousRuntime: 'C:\\AppData\\builder-studio\\runtime\\engine-0',
      cache: 'C:\\AppData\\builder-studio\\cache',
      importSource: 'D:\\Code\\ai-builder',
      hytaleHome: 'D:\\Games\\Hytale',
      patchline: 'pre-release',
      assetsZip: 'D:\\Games\\Hytale\\Assets.zip',
      prefabs: 'D:\\Files\\prefabs',
      saves: 'D:\\Files\\saves',
      exportMode: 'asset-pack',
      exportAssetPack: 'MyPack',
      exportModsDir: 'D:\\Games\\Hytale\\UserData\\Mods',
      extraPacks: ['D:\\Mods\\A.zip', 'D:\\Mods\\B'],
      pack: 'C:\\AppData\\cache\\packs\\vanilla.zip',
      claude: 'C:\\Users\\me\\.local\\bin\\claude.exe',
      provider: 'codex',
      codex: '',
      ollamaModel: 'qwen3:14b',
      variantCap: 4,
      setup: { step: 'verify', completed: true },
      appearance: { theme: 'light', scale: 1.25 }
    })
  })

  it('clears workspace-scoped assets and agentAllow when BS_WORKSPACE switches workspaces', () => {
    const inherited = {
      ...base(),
      workspace: 'D:\\Real\\Workspace',
      assets: 'D:\\Real\\Workspace\\assets',
      agentAllow: { tower: ['Read'] }
    }
    const parsed = SettingsSchema.parse(
      applyDevEnvSettings(inherited, { BS_WORKSPACE: 'D:\\Dev\\Workspace' })
    )
    expect(parsed.workspace).toBe('D:\\Dev\\Workspace')
    expect(parsed.assets).toBe('')
    expect(parsed.agentAllow).toEqual({})

    const keptCustomAssets = SettingsSchema.parse(
      applyDevEnvSettings(
        { ...inherited, assets: 'D:\\Shared\\Assets' },
        { BS_WORKSPACE: 'D:\\Dev\\Workspace' }
      )
    )
    expect(keptCustomAssets.assets).toBe('D:\\Shared\\Assets')
  })

  it('ignores invalid enum, boolean and numeric values instead of failing', () => {
    const merged = applyDevEnvSettings(base(), {
      BS_SETUP_COMPLETED: 'maybe',
      BS_SETUP_STEP: 'bogus',
      BS_PATCHLINE: 'not-a-patchline',
      BS_EXPORT_MODE: 'invalid-mode',
      BS_PROVIDER: 'unknown',
      BS_VARIANT_CAP: '99',
      BS_THEME: 'neon',
      BS_SCALE: '9'
    })
    const parsed = SettingsSchema.parse(merged)
    expect(parsed.setup).toEqual({ step: 'welcome', completed: false })
    expect(parsed.patchline).toBe('release')
    expect(parsed.exportMode).toBe('folder')
    expect(parsed.provider).toBe('claude')
    expect(parsed.variantCap).toBe(3)
    expect(parsed.appearance).toEqual({ theme: 'dark', scale: 1 })
  })
})
