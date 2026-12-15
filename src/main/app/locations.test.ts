import { join, resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings } from '@shared/api'
import {
  configuredExportDestination,
  resolveActiveExportDir,
  resolveLocations,
  runtimeEnv
} from './locations'

const settings = (): Settings =>
  SettingsSchema.parse({
    workspace: 'workspace проекты',
    python: '',
    claude: ''
  })
const defaults = {
  resources: resolve('installed ресурсы'),
  runtime: resolve('runtime среда'),
  cache: resolve('cache кэш'),
  claude: 'claude.exe'
}

describe('resolved locations', () => {
  it('resolves Hytale home, patchline, extra packs, and export destinations into HYB_* env vars', () => {
    const profile = resolve('profile')
    const automatic = {
      ...defaults,
      workspace: join(profile, 'workspace'),
      prefabs: join(profile, 'prefabs'),
      hytaleHome: join(profile, 'Hytale'),
      assetsZip: join(
        profile,
        'Hytale',
        'install',
        'release',
        'package',
        'game',
        'latest',
        'Assets.zip'
      ),
      modsDir: join(profile, 'Hytale', 'UserData', 'Mods')
    }
    const s = resolveLocations({ ...settings(), workspace: '' }, automatic)
    expect(s.workspace).toBe(automatic.workspace)
    expect(s.hytaleHome).toBe(automatic.hytaleHome)
    expect(s.assetsZip).toBe(automatic.assetsZip)
    expect(s.exportModsDir).toBe(automatic.modsDir)
    expect(s.assets).toBe(join(s.workspace, 'assets'))
    const env = runtimeEnv(s)
    expect(env.HYB_HYTALE_HOME).toBe(automatic.hytaleHome)
    expect(env.HYB_PATCHLINE).toBe('release')
    expect(env.HYB_PREFABS).toBe(automatic.prefabs)
    expect(env.HYB_SCHEMATICS).toBe(automatic.prefabs)

    const worldExport = resolveLocations(
      {
        ...settings(),
        exportMode: 'world',
        exportWorld: join(profile, 'Hytale', 'UserData', 'Saves', 'Orbis')
      },
      automatic
    )
    expect(resolveActiveExportDir(worldExport)).toBe(
      join(profile, 'Hytale', 'UserData', 'Saves', 'Orbis', 'prefabs')
    )

    const assetPackExport = resolveLocations(
      {
        ...settings(),
        exportMode: 'asset-pack',
        exportAssetPack: 'StudioPack'
      },
      automatic
    )
    expect(resolveActiveExportDir(assetPackExport)).toBe(
      join(automatic.modsDir, 'StudioPack', 'Server', 'Prefabs')
    )
  })

  it('separates resources, runtime, cache and workspace without deriving code from user data', () => {
    const s = resolveLocations(settings(), defaults)
    expect(s.workspace).toBe(resolve('workspace проекты'))
    expect(s.resources).toBe(defaults.resources)
    expect(s.python).toBe(join(defaults.runtime, 'python.exe'))
    expect(s.assets).toBe(join(s.workspace, 'assets'))
    expect(new Set([s.workspace, s.resources, s.runtime, s.cache]).size).toBe(4)
    const env = runtimeEnv(s)
    expect(env.HYB_EVENTS).toBe('1')
    expect(env.HYB_WORKSPACE).toBe(s.workspace)
    expect(env.HYB_RESOURCES).toBe(s.resources)
    expect(env.HYB_RUNTIME).toBe(s.runtime)
    expect(env.HYB_CACHE).toBe(s.cache)
    expect(env.HYB_ASSETS).toBe(s.assets)
    expect(env.HYB_PYTHON).toBe(s.python)
  })

  it('honors explicit locations and drops inherited checkout paths and machine destinations', () => {
    vi.stubEnv('PYTHONPATH', 'old checkout/lib')
    vi.stubEnv('HYB_PREFABS', 'old finals')
    vi.stubEnv('HYB_SCHEMATICS', 'old finals')
    try {
      const s = resolveLocations(
        {
          ...settings(),
          resources: resolve('other resources'),
          cache: resolve('other cache'),
          runtime: resolve('other runtime'),
          assets: resolve('external assets'),
          python: 'custom python.exe',
          pack: 'custom pack.zip',
          extraPacks: ['mods/packA.zip']
        },
        defaults
      )
      const env = runtimeEnv(s)
      expect(env.PYTHONPATH).toBe(s.workspace)
      expect(env.HYB_PREFABS).toBe('')
      expect(env.HYB_SCHEMATICS).toBe('')
      expect(s.python).toBe('custom python.exe')
      expect(env.HYB_PACK).toBe(join(s.workspace, 'custom pack.zip'))
      expect(env.HYB_EXTRA_PACKS).toBe(JSON.stringify([join(s.workspace, 'mods', 'packA.zip')]))
      expect(s.assets).toBe(resolve('external assets'))
      expect(env.PYTHONUTF8).toBe('1')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects path-traversal exportAssetPack names in SettingsSchema and export resolution', () => {
    expect(() =>
      SettingsSchema.parse({
        workspace: 'ws',
        python: '',
        claude: '',
        exportAssetPack: '../escape'
      })
    ).toThrow('Asset pack name')
    expect(() =>
      SettingsSchema.parse({
        workspace: 'ws',
        python: '',
        claude: '',
        exportAssetPack: 'a..b'
      })
    ).toThrow('Asset pack name')

    const tampered = {
      ...settings(),
      exportMode: 'asset-pack' as const,
      exportModsDir: resolve('mods'),
      exportAssetPack: '../escape'
    }
    expect(configuredExportDestination(tampered)).toBeNull()
    expect(resolveActiveExportDir(tampered)).toBe('')
  })
})
