import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync } from 'zlib'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  blocksFromCatalog,
  catalogSidecarPath,
  catalogSourcePath,
  findCachedPack,
  readHytaleCatalog,
  type HytaleCatalog
} from './blocks'
import { clearZipCache } from './zip-reader'

const temps: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'hy-blocks-'))
  temps.push(d)
  return d
}

const SAMPLE_CATALOG: HytaleCatalog = {
  schemaVersion: 1,
  hytaleVersion: '0.7.7',
  patchline: 'release',
  blockIdVersion: 11,
  blocks: {
    Empty: {
      id: 'Empty',
      baseId: 'Empty',
      stateName: null,
      drawType: 'Empty',
      opacity: 'Transparent',
      material: 'Empty'
    },
    Rock_Stone: {
      id: 'Rock_Stone',
      baseId: 'Rock_Stone',
      stateName: null,
      drawType: 'Cube',
      opacity: 'Solid',
      material: 'Solid',
      variantRotation: 'None',
      flipType: 'Symmetric',
      hitboxType: 'Full',
      categories: ['Blocks.Rocks'],
      set: 'Rock_Stone',
      group: 'Stone',
      icon: 'Icons/ItemsGenerated/Rock_Stone.png',
      states: []
    },
    Wood_Oak_Stairs: {
      id: 'Wood_Oak_Stairs',
      baseId: 'Wood_Oak_Stairs',
      stateName: null,
      drawType: 'Model',
      opacity: 'Transparent',
      material: 'Solid',
      variantRotation: 'UpDownNESW',
      flipType: 'Orthogonal',
      hitboxType: 'Stairs',
      categories: ['Blocks.Wood'],
      set: 'Wood_Oak',
      group: 'Wood',
      icon: 'Icons/ItemsGenerated/Wood_Oak_Stairs.png',
      states: ['Corner_Left', 'Corner_Right'],
      light: { red: 12, green: 10, blue: 6, radius: 8 }
    },
    '*Wood_Oak_Stairs_State_Definitions_Corner_Left': {
      id: '*Wood_Oak_Stairs_State_Definitions_Corner_Left',
      baseId: 'Wood_Oak_Stairs',
      stateName: 'Corner_Left',
      drawType: 'Model',
      opacity: 'Transparent',
      material: 'Solid',
      states: []
    }
  }
}

afterEach(() => {
  clearZipCache()
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('Hytale block catalog loader', () => {
  it('reads Session 3 .catalog.json.z sidecars and converts base blocks with Hytale metadata', () => {
    const cacheDir = tempDir()
    const packsDir = join(cacheDir, 'packs')
    mkdirSync(packsDir, { recursive: true })
    const packZip = join(packsDir, 'vanilla-release-a1b2c3d4e5f6.zip')
    const sidecar = catalogSidecarPath(packZip)
    writeFileSync(packZip, zipSync({ 'catalog.json': Buffer.from(JSON.stringify(SAMPLE_CATALOG)) }))
    writeFileSync(sidecar, deflateSync(Buffer.from(JSON.stringify(SAMPLE_CATALOG))))

    expect(findCachedPack(cacheDir, 'release')).toBe(packZip)
    expect(catalogSourcePath(cacheDir, 'release')).toBe(sidecar)

    const catalog = readHytaleCatalog(sidecar)
    expect(catalog.blockIdVersion).toBe(11)
    const blocks = blocksFromCatalog(catalog)
    // Excludes Empty and synthesized *..._State_Definitions_* entries
    expect(blocks.map((b) => b.id)).toEqual(['Rock_Stone', 'Wood_Oak_Stairs'])

    const stairs = blocks.find((b) => b.id === 'Wood_Oak_Stairs')!
    expect(stairs.label).toBe('Wood Oak Stairs')
    expect(stairs.props).toEqual([
      { name: 'state', type: 'enum', values: ['default', 'Corner_Left', 'Corner_Right'] }
    ])
    expect(stairs.defaults).toEqual({ state: 'default' })
    expect(stairs.variantRotation).toBe('UpDownNESW')
    expect(stairs.categories).toEqual(['Blocks.Wood'])
    expect(stairs.set).toBe('Wood_Oak')
    expect(stairs.light).toEqual({ red: 12, green: 10, blue: 6, radius: 8 })
  })

  it('falls back to reading catalog.json directly inside the slim pack zip when sidecar is absent', () => {
    const cacheDir = tempDir()
    const packsDir = join(cacheDir, 'packs')
    mkdirSync(packsDir, { recursive: true })
    const packZip = join(packsDir, 'custom-pre-release-112233445566.zip')
    writeFileSync(packZip, zipSync({ 'catalog.json': Buffer.from(JSON.stringify(SAMPLE_CATALOG)) }))

    expect(catalogSourcePath(cacheDir, 'pre-release')).toBe(packZip)
    const blocks = blocksFromCatalog(readHytaleCatalog(packZip))
    expect(blocks.map((b) => b.id)).toEqual(['Rock_Stone', 'Wood_Oak_Stairs'])
  })
})
