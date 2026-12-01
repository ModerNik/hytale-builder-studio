import { describe, expect, it } from 'vitest'
import { ENABLE_HYTALE_WORLD_SITE } from '@shared/features'
import { ALL_BUILD_SCREENS, BUILD_SCREENS, hasChatDock, type BuildScreen } from './screens'

describe('hasChatDock', () => {
  it('disables Chat on app pages (no open build)', () => {
    for (const s of BUILD_SCREENS) {
      expect(hasChatDock(null, s.id)).toBe(false)
    }
  })

  it('enables Chat on every active build tab by default', () => {
    for (const s of BUILD_SCREENS) {
      expect(hasChatDock('district', s.id)).toBe(true)
    }
  })

  it('places Export (ship) at the end and gates Location (site) behind ENABLE_HYTALE_WORLD_SITE', () => {
    expect(BUILD_SCREENS.at(-1)).toEqual({
      id: 'ship',
      label: 'Export',
      group: 'export',
      chat: true
    })
    expect(ALL_BUILD_SCREENS.map((s) => s.id)).toContain('site')
    expect(BUILD_SCREENS.map((s) => s.id)).toEqual(
      ENABLE_HYTALE_WORLD_SITE
        ? ['workspace', 'review', 'variants', 'site', 'refs', 'log', 'ship']
        : ['workspace', 'review', 'variants', 'refs', 'log', 'ship']
    )
  })

  it('respects per-tab chat flags when a tab opts out', () => {
    const custom: BuildScreen[] = BUILD_SCREENS.map((s) =>
      s.id === 'log' || s.id === 'ship' ? { ...s, chat: false } : s
    )
    expect(hasChatDock('district', 'workspace', custom)).toBe(true)
    expect(hasChatDock('district', 'review', custom)).toBe(true)
    expect(hasChatDock('district', 'log', custom)).toBe(false)
    expect(hasChatDock('district', 'ship', custom)).toBe(false)
    expect(hasChatDock(null, 'workspace', custom)).toBe(false)
  })

  it('groups core build tabs, supporting context tabs, and Export in workflow order', () => {
    expect(BUILD_SCREENS.filter((s) => s.group === 'core').map((s) => s.id)).toEqual([
      'workspace',
      'review',
      'variants'
    ])
    expect(BUILD_SCREENS.filter((s) => s.group === 'support').map((s) => s.id)).toEqual(
      ENABLE_HYTALE_WORLD_SITE ? ['site', 'refs', 'log'] : ['refs', 'log']
    )
    expect(BUILD_SCREENS.filter((s) => s.group === 'export').map((s) => s.id)).toEqual(['ship'])
  })
})
