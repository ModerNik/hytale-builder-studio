import { describe, expect, it, vi } from 'vitest'

// every window.studio call resolves to [] (lib/studio reads window.studio on import)
vi.hoisted(() => {
  const api: object = new Proxy(() => Promise.resolve([]), { get: () => api })
  Object.assign(globalThis, { window: { studio: api, location: {} } })
})
const {
  groupMaterials,
  latestRenderOf,
  locatableChecks,
  partCenter,
  renderLabel,
  renderLabels,
  shiftedChecks,
  versionName
} = await import('./workspace')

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

  it('names Hytale prefab versions and centers parts', () => {
    expect(versionName('builds/a/out/v4_arch.prefab.json')).toBe('v4_arch')
    expect(versionName('builds/a/out/v4_arch.lpf')).toBe('v4_arch')
    expect(
      partCenter({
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

  it('names a render by the view the engine wrote it for', () => {
    expect(
      ['v1_3d/iso_se.png', 'v1_3d/eye_s.png', 'v1_3d/sheet.png', 'shots/roof_detail.png'].map(
        renderLabel
      )
    ).toEqual(['Southeast', 'Eye (south)', 'All views', 'Roof detail'])
    expect(['elev_s.png', 'front_s.png', 'elev_se.png'].map(renderLabel)).toEqual([
      'Front (south)',
      'Facade (south)',
      'Elevation (southeast)'
    ])
  })

  it('adds the folder to renders shown together that share a view', () => {
    expect(
      renderLabels([
        'builds/a/out/v4_3d/iso_se.png',
        'builds/a/out/v4_close/iso_se.png',
        'builds/a/out/v4_3d/top.png'
      ])
    ).toEqual(['Southeast · v4_3d', 'Southeast · v4_close', 'Top'])
  })

  it('resolves the latest available render image in priority order', () => {
    const build = {
      sheet: 'builds/castle/out/v2_3d/sheet.png',
      preview: 'builds/castle/out/v2_preview.png',
      previewMtime: 200,
      mtime: 150
    }
    expect(
      latestRenderOf(build, { sheet: 'builds/castle/out/v1_3d/sheet.png', mtime: 100.4 })
    ).toEqual({
      path: 'builds/castle/out/v1_3d/sheet.png',
      mtime: 100
    })
    expect(latestRenderOf(build, { mtime: 100 })).toEqual({
      path: 'builds/castle/out/v2_3d/sheet.png',
      mtime: 150
    })
    expect(latestRenderOf({ preview: build.preview, previewMtime: 200, mtime: 150 })).toEqual({
      path: 'builds/castle/out/v2_preview.png',
      mtime: 200
    })
    expect(latestRenderOf({ mtime: 150 })).toBeNull()
  })
})
