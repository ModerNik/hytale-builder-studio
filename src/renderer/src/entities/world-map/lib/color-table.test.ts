import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  loadResources,
  type AtlasSprite,
  type HytaleBlockDef,
  type HytaleCatalog,
  type HytaleResources
} from '@/entities/viewer/lib/render/resources'
import type { BlockyModel } from '@/entities/viewer/lib/render/blockymodel'
import { buildBlockAtlasMap, clearWorldColorsCache, loadWorldColors } from './color-table'

function blockDef(id: string, overrides: Partial<HytaleBlockDef> = {}): HytaleBlockDef {
  return {
    id,
    baseId: id,
    stateName: null,
    drawType: 'Cube',
    opacity: 'Solid',
    material: 'Solid',
    requiresAlphaBlending: false,
    variantRotation: 'None',
    flipType: 'Symmetric',
    hitboxType: 'Full',
    customModel: null,
    customModelScale: 1,
    customModelTexture: [],
    textures: [],
    textureSideMask: null,
    tint: null,
    tintUp: null,
    biomeTint: null,
    light: null,
    support: null,
    connectedRuleSet: null,
    categories: [],
    set: null,
    group: null,
    icon: null,
    states: [],
    ...overrides
  }
}

function makeFakeResources(
  catalog: HytaleCatalog,
  sprites: Record<string, AtlasSprite>,
  sideMasks: Record<string, string> = {},
  models: Record<string, BlockyModel> = {}
): HytaleResources {
  const missingUv: [number, number, number, number] = [0, 0, 0.01, 0.01]
  return {
    texture: {} as HytaleResources['texture'],
    catalog,
    getBlockDef: (id) => catalog.blocks[id] ?? null,
    getFluidDef: (id) => catalog.fluids[id] ?? null,
    getTextureUV: (p) => sprites[p]?.uv ?? missingUv,
    getSprite: (p) => sprites[p] ?? null,
    getSideMaskSpriteKey: (id, vIdx) => sideMasks[`${id}:${vIdx}`] ?? null,
    getBlockyModel: (p) => models[p] ?? null,
    spriteAt: () => ({ uv: missingUv, kind: OPAQUE }),
    dispose: () => {}
  }
}

describe('buildBlockAtlasMap (catalog-driven Hytale atlas)', () => {
  it('maps cubes, TextureSideMask grass, cutout leaves, cross plants, slabs/thin models, and fluids from catalog metadata', () => {
    const catalog: HytaleCatalog = {
      schemaVersion: 1,
      hytaleVersion: '0.7.7',
      patchline: 'release',
      blockIdVersion: 11,
      blocks: {
        Empty: blockDef('Empty', { drawType: 'Empty', opacity: 'Transparent', material: 'Empty' }),
        Soil_Grass: blockDef('Soil_Grass', {
          textures: [
            {
              up: 'BlockTextures/Soil_Grass_GS.png',
              down: 'BlockTextures/Soil_Dirt.png',
              sides: 'BlockTextures/Soil_Grass_Side.png'
            }
          ],
          textureSideMask: 'BlockTextures/Soil_grass_Side_Mask_GS.png',
          tintUp: ['#67b62d'],
          biomeTint: 100,
          tintFaces: { up: ['#67b62d'] },
          biomeTintFaces: { up: 100 }
        }),
        Soil_Leaves: blockDef('Soil_Leaves', {
          opacity: 'Cutout',
          material: 'Solid',
          group: 'LeavesGround',
          textures: [
            {
              up: 'BlockTextures/Soil_Leaves_Top_GS.png',
              down: 'BlockTextures/Soil_Dirt.png',
              sides: 'BlockTextures/Soil_Leaves_Side.png'
            }
          ]
        }),
        Glass_Test_Blue: blockDef('Glass_Test_Blue', {
          opacity: 'Transparent',
          requiresAlphaBlending: true,
          textures: [{ all: 'BlockTextures/Glass_Blue.png' }]
        }),
        Plant_Leaves_Fir: blockDef('Plant_Leaves_Fir', {
          drawType: 'Model',
          opacity: 'Cutout',
          material: 'Empty',
          group: 'Leaves',
          customModel: 'Blocks/Foliage/Leaves/PineShape_NSEW.blockymodel',
          customModelTexture: [{ texture: 'Blocks/Foliage/Leaves/Pine.png' }]
        }),
        Plant_Leaves_Autumn_Floor: blockDef('Plant_Leaves_Autumn_Floor', {
          drawType: 'Model',
          opacity: 'Cutout',
          material: 'Empty',
          hitboxType: 'Plant_Small',
          customModelTexture: [{ texture: 'Blocks/Foliage/Plants/Leaves_Floor.png' }]
        }),
        Plant_Grass_Sharp: blockDef('Plant_Grass_Sharp', {
          drawType: 'Model',
          opacity: 'Transparent',
          material: 'Empty',
          hitboxType: 'Block_Half',
          tint: ['#67b62d'],
          biomeTint: 100,
          customModelTexture: [{ texture: 'Blocks/Foliage/Grass/Sharp.png' }]
        }),
        Rubble_Stone: blockDef('Rubble_Stone', {
          drawType: 'Model',
          opacity: 'Transparent',
          material: 'Solid',
          hitboxType: 'Rubble',
          customModelTexture: [{ texture: 'Items/Rubble/Stone.png' }]
        }),
        Wood_Softwood_Half: blockDef('Wood_Softwood_Half', {
          drawType: 'Model',
          opacity: 'Solid',
          material: 'Solid',
          hitboxType: 'Block_Half',
          customModelTexture: [{ texture: 'BlockTextures/Wood_Softwood.png' }]
        })
      },
      fluids: {
        Water_Source: {
          id: 'Water_Source',
          maxLevel: 1,
          opacity: 'Transparent',
          drawType: 'Liquid',
          requiresAlphaBlending: true,
          textures: [{ all: 'BlockTextures/Fluid_Water.png' }],
          light: null
        },
        Lava_Source: {
          id: 'Lava_Source',
          maxLevel: 1,
          opacity: 'Transparent',
          drawType: 'Liquid',
          requiresAlphaBlending: true,
          textures: [{ all: 'BlockTextures/Fluid_Lava.png' }],
          light: null
        },
        Fire: {
          id: 'Fire',
          maxLevel: 1,
          opacity: 'Transparent',
          drawType: 'None',
          requiresAlphaBlending: true,
          textures: [],
          light: null
        }
      },
      hitboxes: {
        Full: [[0, 0, 0, 1, 1, 1]],
        Block_Half: [[0, 0, 0, 1, 0.5, 1]],
        Plant_Small: [[0.15, 0, 0.15, 0.85, 0.25, 0.85]],
        Rubble: [[0.15, 0, 0.15, 0.85, 0.25, 0.85]]
      }
    }

    const sprites: Record<string, AtlasSprite> = {
      'BlockTextures/Soil_Grass_GS.png': {
        uv: [0.1, 0.1, 0.2, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Soil_Dirt.png': {
        uv: [0.2, 0.1, 0.3, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Soil_Grass_Side.png': {
        uv: [0.3, 0.1, 0.4, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      '__side_mask__:Soil_Grass:0': {
        uv: [0.4, 0.1, 0.5, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Soil_Leaves_Top_GS.png': {
        uv: [0.5, 0.1, 0.6, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Soil_Leaves_Side.png': {
        uv: [0.6, 0.1, 0.7, 0.2],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Glass_Blue.png': {
        uv: [0.7, 0.1, 0.8, 0.2],
        width: 32,
        height: 32,
        kind: TRANSLUCENT
      },
      'Blocks/Foliage/Leaves/Pine.png': {
        uv: [0.0, 0.5, 0.96, 1.0],
        width: 96,
        height: 64,
        kind: CUTOUT
      },
      'Blocks/Foliage/Plants/Leaves_Floor.png': {
        uv: [0.1, 0.2, 0.2, 0.3],
        width: 32,
        height: 64,
        kind: CUTOUT
      },
      'Blocks/Foliage/Grass/Sharp.png': {
        uv: [0.2, 0.2, 0.3, 0.3],
        width: 32,
        height: 32,
        kind: CUTOUT
      },
      'Items/Rubble/Stone.png': { uv: [0.3, 0.2, 0.4, 0.3], width: 32, height: 32, kind: CUTOUT },
      'BlockTextures/Wood_Softwood.png': {
        uv: [0.4, 0.2, 0.5, 0.3],
        width: 32,
        height: 32,
        kind: OPAQUE
      },
      'BlockTextures/Fluid_Water.png': {
        uv: [0.5, 0.2, 0.6, 0.3],
        width: 32,
        height: 32,
        kind: LIQUID
      },
      'BlockTextures/Fluid_Lava.png': {
        uv: [0.6, 0.2, 0.7, 0.3],
        width: 32,
        height: 32,
        kind: LIQUID
      }
    }

    const models: Record<string, BlockyModel> = {
      'Blocks/Foliage/Leaves/PineShape_NSEW.blockymodel': {
        nodes: [
          {
            shape: {
              type: 'quad',
              settings: { size: { x: 47, y: 51 } },
              textureLayout: {
                front: { offset: { x: 96, y: 8 }, mirror: { x: true, y: true }, angle: 270 }
              }
            }
          }
        ]
      }
    }

    const res = makeFakeResources(
      catalog,
      sprites,
      { 'Soil_Grass:0': '__side_mask__:Soil_Grass:0' },
      models
    )

    const map = buildBlockAtlasMap(res)!
    expect(map.Empty).toBeUndefined()
    expect(map.Fire).toBeUndefined()

    // Soil_Grass: composited side-mask sprite, top tinted, side & bottom untinted
    expect(map.Soil_Grass.top).toEqual([0.1, 0.1, 0.2, 0.2])
    expect(map.Soil_Grass.side).toEqual([0.4, 0.1, 0.5, 0.2])
    expect(map.Soil_Grass.bottom).toEqual([0.2, 0.1, 0.3, 0.2])
    expect(map.Soil_Grass.bucket).toBe(OPAQUE)
    expect(map.Soil_Grass.opaque).toBe(true)
    expect(map.Soil_Grass.tintTop).toBeDefined()
    expect(map.Soil_Grass.tintSide).toBeUndefined()
    expect(map.Soil_Grass.tintBottom).toBeUndefined()

    // Soil_Leaves: solid cube ground block with opaque textures stays OPAQUE (not cutout leaves)
    expect(map.Soil_Leaves.bucket).toBe(OPAQUE)
    expect(map.Soil_Leaves.leaves).toBe(false)

    // Glass: TRANSLUCENT + selfCull
    expect(map.Glass_Test_Blue.bucket).toBe(TRANSLUCENT)
    expect(map.Glass_Test_Blue.opaque).toBe(false)
    expect(map.Glass_Test_Blue.selfCull).toBe(true)

    // Plant_Leaves_Fir: CUTOUT, leaves=true, extracted sub-UV from 96x64 pine sheet (x=45..96 -> u=0.45..0.96)
    expect(map.Plant_Leaves_Fir.bucket).toBe(CUTOUT)
    expect(map.Plant_Leaves_Fir.leaves).toBe(true)
    expect(map.Plant_Leaves_Fir.opaque).toBe(false)
    expect(map.Plant_Leaves_Fir.shape).toBe('cube')
    expect(map.Plant_Leaves_Fir.top[0]).toBeCloseTo(0.45, 4)
    expect(map.Plant_Leaves_Fir.top[2]).toBeCloseTo(0.96, 4)

    // Thin ground leaves: CUTOUT + thin shape, not canopy leaves
    expect(map.Plant_Leaves_Autumn_Floor.bucket).toBe(CUTOUT)
    expect(map.Plant_Leaves_Autumn_Floor.shape).toBe('thin')
    expect(map.Plant_Leaves_Autumn_Floor.leaves).toBe(false)

    // Cross plants: CUTOUT + cross shape + grass tint
    expect(map.Plant_Grass_Sharp.bucket).toBe(CUTOUT)
    expect(map.Plant_Grass_Sharp.shape).toBe('cross')
    expect(map.Plant_Grass_Sharp.tintTop).toBeDefined()

    // Solid models: hitbox-derived thin / slab shapes
    expect(map.Rubble_Stone.shape).toBe('thin')
    expect(map.Wood_Softwood_Half.shape).toBe('slab')

    // Fluids: Water gets LIQUID + blue tint; Lava gets OPAQUE + liquid flag without tint
    expect(map.Water_Source.bucket).toBe(LIQUID)
    expect(map.Water_Source.liquid).toBe(true)
    expect(map.Water_Source.tintTop).toEqual([0.24, 0.5, 0.9])
    expect(map.Lava_Source.bucket).toBe(OPAQUE)
    expect(map.Lava_Source.liquid).toBe(true)
    expect(map.Lava_Source.tintTop).toBeUndefined()
  })

  it('populates real Hytale terrain, leaves, plants, and fluids from a cached pack when present locally', async () => {
    const packPath = join(
      process.cwd(),
      'out',
      'cache',
      'packs',
      'vanilla-release-5cb7afc43c77.zip'
    )
    if (!existsSync(packPath)) return
    const res = await loadResources(readFileSync(packPath))
    try {
      const map = buildBlockAtlasMap(res)!
      expect(map.Soil_Grass.bucket).toBe(OPAQUE)
      expect(map.Soil_Grass.tintTop).toBeDefined()
      expect(map.Soil_Grass.tintSide).toBeUndefined()
      expect(map.Soil_Grass.tintBottom).toBeUndefined()
      expect(map.Plant_Leaves_Cedar.bucket).toBe(CUTOUT)
      expect(map.Plant_Leaves_Cedar.leaves).toBe(true)
      expect(map.Plant_Leaves_Fir.bucket).toBe(CUTOUT)
      expect(map.Plant_Leaves_Fir.leaves).toBe(true)
      expect(map.Plant_Grass_Sharp.shape).toBe('cross')
      expect(map.Plant_Grass_Sharp.bucket).toBe(CUTOUT)
      expect(map.Water_Source.bucket).toBe(LIQUID)
      expect(map.Water_Source.liquid).toBe(true)
    } finally {
      res.dispose()
    }
  }, 20_000)
})

describe('loadWorldColors', () => {
  afterEach(() => {
    clearWorldColorsCache()
    vi.unstubAllGlobals()
  })

  it('requests patchline-specific colors first and falls back to release when absent', async () => {
    const requested: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url)
        if (url === 'hypack://colors/pre-release.json') {
          return {
            ok: true,
            json: async () => ({ info: { Rock_Stone: { top: [0.11, 0.22, 0.33] } } })
          }
        }
        return { ok: false, json: async () => ({}) }
      })
    )

    const preColors = await loadWorldColors('pre-release')
    expect(requested).toEqual(['hypack://colors/pre-release.json'])
    expect(preColors.Rock_Stone).toEqual([0.11, 0.22, 0.33])

    clearWorldColorsCache()
    requested.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url)
        if (url === 'hypack://colors/release.json') {
          return {
            ok: true,
            json: async () => ({ info: { Rock_Stone: { top: [0.44, 0.55, 0.66] } } })
          }
        }
        return { ok: false, json: async () => ({}) }
      })
    )

    const fallbackColors = await loadWorldColors('pre-release')
    expect(requested).toEqual(['hypack://colors/pre-release.json', 'hypack://colors/release.json'])
    expect(fallbackColors.Rock_Stone).toEqual([0.44, 0.55, 0.66])
  })
})
