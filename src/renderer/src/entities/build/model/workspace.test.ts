import { describe, expect, it, vi } from 'vitest'

// every window.studio call resolves to [] (lib/studio reads window.studio on import)
vi.hoisted(() => {
  const api: object = new Proxy(() => Promise.resolve([]), { get: () => api })
  Object.assign(globalThis, { window: { studio: api, location: {} } })
})
const { groupMaterials, locatableChecks, partCentre, shiftedChecks, versionName } =
  await import('./workspace')

describe('workspace helpers', () => {
  it('groups Hytale block states under their base id, biggest first', () => {
    expect(
      groupMaterials([
        ['Rock_Stone', 5],
        ['*Wood_Oak_Stairs_State_Definitions_Corner_Left', 2],
        ['*Wood_Oak_Stairs_State_Definitions_Corner_Right', 4]
      ])
    ).toEqual([
      [
        'Wood_Oak_Stairs',
        {
          n: 6,
          states: [
            ['Corner_Left', 2],
            ['Corner_Right', 4]
          ]
        }
      ],
      ['Rock_Stone', { n: 5, states: [] }]
    ])
  })

  it('locates only checks the saved file agrees with and respects Hytale rule toggles', () => {
    const where = { filler_broken: [], dark: [], support: [], palette: [] }
    expect(
      locatableChecks(where, { filler_broken: 1, dark: 2, support: 1 }).map(([k]) => k)
    ).toEqual(['filler_broken', 'dark', 'support'])
    expect(
      locatableChecks(where, { filler_broken: 1, dark: 2, support: 1 }, undefined, {
        filler_broken: true,
        dark: false
      }).map(([k]) => k)
    ).toEqual(['filler_broken', 'support'])
    expect(
      locatableChecks(where, { dark: 2, support: 1 }, { dark: 2, support: 3 }).map(([k]) => k)
    ).toEqual(['dark'])
    expect(shiftedChecks({ dark: 2, support: 1 }, { dark: 2, support: 3, palette: 9 })).toEqual([
      'support'
    ])
    expect(
      shiftedChecks(
        { dark: 2, support: 1 },
        { dark: 2, support: 3, palette: 9 },
        { support: false }
      )
    ).toEqual([])
  })

  it('names Hytale prefab versions and centres parts', () => {
    expect(versionName('builds/a/out/v4_arch.prefab.json')).toBe('v4_arch')
    expect(versionName('builds/a/out/v4_arch.lpf')).toBe('v4_arch')
    expect(
      partCentre({
        name: 'deck',
        blocks: 1,
        box: [
          [0, 0, 0],
          [4, 2, 7]
        ],
        sources: []
      })
    ).toEqual([2, 1, 4])
  })
})
