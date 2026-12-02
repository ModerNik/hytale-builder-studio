import { describe, expect, it, vi } from 'vitest'
import { defaultExportFormat, supportedExportFormats } from '@shared/hytale'
import { destinationSummary, exportResultsRows, lintText, resolvePickerDestination } from './ship'
vi.mock('@/entities/job/model/jobs', () => ({ useJobs: {} }))

describe('ship', () => {
  it('returns Hytale export formats with .prefab.json default', () => {
    expect(supportedExportFormats()).toEqual(['prefab.json', 'lpf'])
    expect(defaultExportFormat()).toBe('prefab.json')
  })

  it('says lint in words, leaving out info counts and disabled rules', () => {
    expect(lintText(undefined)).toBe('not run')
    expect(lintText({ palette: 4, floating: 1 })).toBe('clean')
    expect(lintText({ palette: 4, floating: 1 }, { floating: true })).toBe('floating 1')
    expect(lintText({ gravity: 3, palette: 1 })).toBe('falls (gravity) 3')
    expect(lintText({ gravity: 3, dark: 2, palette: 1 }, { gravity: false })).toBe('dark 2')
    expect(lintText({ gravity: 3, dark: 2 }, { gravity: false, dark: false })).toBe('clean')
  })

  it('resolves World Save, Asset Pack, and Custom folder destinations cleanly', () => {
    const worldDest = resolvePickerDestination({
      mode: 'world',
      worldPath: 'D:\\Games\\Hytale\\UserData\\Saves\\Orbis',
      modsDir: '',
      packName: '',
      folderDir: ''
    })
    expect(worldDest).toEqual({
      mode: 'world',
      worldPath: 'D:\\Games\\Hytale\\UserData\\Saves\\Orbis'
    })
    expect(destinationSummary(worldDest)).toBe('D:\\Games\\Hytale\\UserData\\Saves\\Orbis\\prefabs')

    const packDest = resolvePickerDestination(
      {
        mode: 'asset-pack',
        worldPath: '',
        modsDir: '',
        packName: 'MyPrefabs',
        folderDir: ''
      },
      'D:\\Games\\Hytale\\UserData\\Mods'
    )
    expect(packDest).toEqual({
      mode: 'asset-pack',
      modsDir: 'D:\\Games\\Hytale\\UserData\\Mods',
      packName: 'MyPrefabs'
    })
    expect(destinationSummary(packDest)).toBe(
      'D:\\Games\\Hytale\\UserData\\Mods\\MyPrefabs\\Server\\Prefabs'
    )

    const folderDest = resolvePickerDestination(
      {
        mode: 'folder',
        worldPath: '',
        modsDir: '',
        packName: '',
        folderDir: ''
      },
      '',
      'C:\\Users\\me\\prefabs'
    )
    expect(folderDest).toEqual({ mode: 'folder', dir: 'C:\\Users\\me\\prefabs' })
  })

  it('builds DESIGN.md export summary rows for Hytale prefabs', () => {
    const rows = exportResultsRows({
      file: 'builds/tower/out/tower.prefab.json',
      format: 'prefab.json',
      shape: [32, 48, 32],
      paste: [-10, 64, 20],
      lintSummary: 'clean',
      verifySummary: 'bill and shape match',
      exportedTo: 'D:/Games/Hytale/UserData/Saves/Orbis/prefabs/Tower/tower.prefab.json'
    })
    expect(rows).toEqual([
      ['File', 'builds/tower/out/tower.prefab.json'],
      ['Format', '.prefab.json (Prefab JSON)'],
      ['Shape', '32 × 48 × 32'],
      ['Paste at', '-10, 64, 20'],
      ['Lint', 'clean'],
      ['Verify', 'bill and shape match'],
      ['Exported to', 'D:/Games/Hytale/UserData/Saves/Orbis/prefabs/Tower/tower.prefab.json']
    ])
  })
})
