import { describe, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings } from '@shared/api'

const BASE_SETTINGS: Settings = SettingsSchema.parse({ workspace: '', python: '', claude: '' })

vi.mock('@/shared/api/studio', () => ({
  queryClient: { invalidateQueries: vi.fn(), getQueryData: vi.fn(), setQueryData: vi.fn() },
  studio: {
    settings: {
      get: async () => BASE_SETTINGS,
      set: async (s: Settings) => s,
      checkPaths: async () => [],
      onChanged: () => () => {}
    }
  }
}))

import { affectedQueryKeys } from './save'

describe('affectedQueryKeys', () => {
  it('invalidates no queries when only appearance settings change', () => {
    const next: Settings = {
      ...BASE_SETTINGS,
      appearance: { ...BASE_SETTINGS.appearance, theme: 'dark', scale: 1.1 }
    }
    expect(affectedQueryKeys(BASE_SETTINGS, next)).toEqual([])
  })

  it('invalidates Hytale asset, pack, and block queries when extraPacks or patchline change', () => {
    const next: Settings = {
      ...BASE_SETTINGS,
      extraPacks: ['D:/Mods/MyPack.zip']
    }
    const keys = affectedQueryKeys(BASE_SETTINGS, next).map((k) => k[0])
    expect(keys).toContain('availability')
    expect(keys).toContain('hytale-pack')
    expect(keys).toContain('blocks-catalog')
    expect(keys).toContain('hytale-mods')
    expect(keys).not.toContain('builds')
  })

  it('invalidates only lint queries when linter settings change', () => {
    const next: Settings = {
      ...BASE_SETTINGS,
      linter: {
        ...BASE_SETTINGS.linter,
        rules: { ...BASE_SETTINGS.linter.rules, dark: false }
      }
    }
    expect(affectedQueryKeys(BASE_SETTINGS, next)).toEqual([['lint']])
  })

  it('invalidates export/world discovery queries without touching builds or pack queries', () => {
    const next: Settings = {
      ...BASE_SETTINGS,
      exportMode: 'folder',
      prefabs: 'D:/Prefabs'
    }
    const keys = affectedQueryKeys(BASE_SETTINGS, next).map((k) => k[0])
    expect(keys).toContain('availability')
    expect(keys).toContain('paths')
    expect(keys).toContain('hytale-worlds')
    expect(keys).not.toContain('hytale-pack')
    expect(keys).not.toContain('builds')
  })
})
