import { describe, expect, it } from 'vitest'
import { COMMAND_CATALOG } from '@/features/shortcuts/model/catalog'
import type { Item } from '@/features/agent-chat/model/transcript'
import { screenCommandId } from '@/shared/lib/commands'
import { BUILD_SCREENS, hasChatDock, rendersInChat, type BuildScreen } from './screens'

it('leaves out the renders toast only on the build whose chat shows them', () => {
  const call: Item = { kind: 'tool', id: 't', name: 'show_sheet', input: {}, parent: null }
  const threads = [{ build: 'my keep', items: [call] }]
  expect(rendersInChat('/build/my%20keep/review', 'my keep', threads)).toBe(true)
  // no build open: no chat either
  expect(rendersInChat('/settings', 'my keep', threads)).toBe(false)
  expect(rendersInChat('/build/tower', 'my keep', threads)).toBe(false)
  expect(rendersInChat('/build/my%20keep', 'my keep', [])).toBe(false)
})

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

  it('places Export (ship) at the end and lists Location (site) among the support tabs', () => {
    expect(BUILD_SCREENS.at(-1)).toEqual({
      id: 'ship',
      label: 'Export',
      group: 'export',
      chat: true
    })
    expect(BUILD_SCREENS.map((s) => s.id)).toEqual([
      'workspace',
      'review',
      'variants',
      'site',
      'refs',
      'log',
      'ship'
    ])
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
    expect(BUILD_SCREENS.filter((s) => s.group === 'support').map((s) => s.id)).toEqual([
      'site',
      'refs',
      'log'
    ])
    expect(BUILD_SCREENS.filter((s) => s.group === 'export').map((s) => s.id)).toEqual(['ship'])
  })
})

it('lists the keys each tab is bound to by position in Settings → Keyboard shortcuts', () => {
  const listed = BUILD_SCREENS.map(
    (s) => COMMAND_CATALOG.find((c) => c.id === screenCommandId(s.id))?.defaultKeys
  )
  expect(listed).toEqual(BUILD_SCREENS.map((_, i) => `Ctrl+${i + 1}`))
})
