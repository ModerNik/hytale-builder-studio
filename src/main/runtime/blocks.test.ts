import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync } from 'zlib'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  blockCatalogFromCatalog,
  blocksFromCatalog,
  catalogSidecarPath,
  catalogSourcePath,
  findCachedPack,
  readBlockColorsFromPack,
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
  },
  fluids: {
    Empty: { id: 'Empty', maxLevel: 0 },
    Water_Source: { id: 'Water_Source', maxLevel: 1 },
    Water: { id: 'Water', maxLevel: 8 }
  },
  hitboxes: {
    Full: [[0, 0, 0, 1, 1, 1]],
    Door_1x2: [[0, 0, 0, 1, 2, 0.25]]
  }
}

afterEach(() => {
  clearZipCache()
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('Hytale block catalog loader', () => {
  it('reads .catalog.json.z sidecars and converts base blocks with Hytale metadata', () => {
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

    const full = blockCatalogFromCatalog(catalog)
    expect(full.fluids).toEqual([
      { id: 'Water', label: 'Water', maxLevel: 8 },
      { id: 'Water_Source', label: 'Water Source', maxLevel: 1 }
    ])
    expect(full.hitboxes).toEqual({
      Full: [[0, 0, 0, 1, 1, 1]],
      Door_1x2: [[0, 0, 0, 1, 2, 0.25]]
    })
  })

  it('reads block_colors.json directly from the cached slim pack zip', () => {
    const cacheDir = tempDir()
    const packsDir = join(cacheDir, 'packs')
    mkdirSync(packsDir, { recursive: true })
    const packZip = join(packsDir, 'vanilla-release-a1b2c3d4e5f6.zip')
    const colorsPayload = JSON.stringify({ colors: { Rock_Stone: [0.5, 0.5, 0.5] } })
    writeFileSync(
      packZip,
      zipSync({
        'catalog.json': Buffer.from(JSON.stringify(SAMPLE_CATALOG)),
        'block_colors.json': Buffer.from(colorsPayload)
      })
    )
    const raw = readBlockColorsFromPack(cacheDir, 'release')
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!.toString('utf8'))).toEqual({ colors: { Rock_Stone: [0.5, 0.5, 0.5] } })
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

  it('enforces maxOutputLength cap when inflating .catalog.json.z sidecars', () => {
    const dir = tempDir()
    const sidecar = join(dir, 'bomb.catalog.json.z')
    const bigJson = JSON.stringify({ pad: 'A'.repeat(16 * 1024) })
    writeFileSync(sidecar, deflateSync(Buffer.from(bigJson)))
    expect(() => readHytaleCatalog(sidecar, 1024)).toThrow()
  })
})
