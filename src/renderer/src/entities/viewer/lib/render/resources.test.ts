import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync, zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  ATLAS_CELL,
  ATLAS_MAX_MIP_LEVEL,
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  buildAtlasMipmaps,
  loadResources,
  parseHexRgb,
  resolveFaceTint,
  type HytaleCatalog
} from './resources'

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

/** Encode a minimal RGBA8 PNG for offline synthetic pack tests. */
function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, width, false)
  iv.setUint32(4, height, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0 // filter None
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1)
  }
  const idat = zlibSync(raw)
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', idat)
  const c3 = pngChunk('IEND', new Uint8Array(0))
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let off = 0
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off)
    off += part.length
  }
  return out
}

function solidRgba(w: number, h: number, r: number, g: number, b: number, a: number): Uint8Array {
  const buf = new Uint8Array(w * h * 4)
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r
    buf[i + 1] = g
    buf[i + 2] = b
    buf[i + 3] = a
  }
  return buf
}

function findLocalSlimPack(): string | null {
  // BS_CACHE is the app cache folder; slim packs live in its packs/ subfolder.
  const cache = process.env.BS_CACHE
  if (!cache) return null
  const dir = join(cache, 'packs')
  if (!existsSync(dir)) return null
  const hit = readdirSync(dir).find((f) => f.startsWith('vanilla-') && f.endsWith('.zip'))
  return hit ? join(dir, hit) : null
}

describe('buildAtlasMipmaps', () => {
  it('caps mip levels so adjacent 16x16 sprites never bleed into each other', () => {
    const W = 64
    const H = 64
    const base = new Uint8Array(W * H * 4)
    for (let y = 0; y < ATLAS_CELL; y++) {
      for (let x = 0; x < ATLAS_CELL; x++) {
        const red = (y * W + x) * 4
        base[red] = 255
        base[red + 1] = 0
        base[red + 2] = 0
        base[red + 3] = 255

        const gray = (y * W + (x + ATLAS_CELL)) * 4
        base[gray] = 128
        base[gray + 1] = 128
        base[gray + 2] = 128
        base[gray + 3] = 255
      }
    }

    const mips = buildAtlasMipmaps(base, W, H)
    expect(mips).toHaveLength(ATLAS_MAX_MIP_LEVEL + 1)

    const deepest = mips[ATLAS_MAX_MIP_LEVEL]
    expect(deepest.width).toBe(W / ATLAS_CELL)
    expect(deepest.height).toBe(H / ATLAS_CELL)

    expect([...deepest.data.slice(0, 4)]).toEqual([255, 0, 0, 255])
    expect([...deepest.data.slice(4, 8)]).toEqual([128, 128, 128, 255])
  })

  it('weights RGB by alpha so transparent cutout pixels do not darken foliage or bars', () => {
    const base = new Uint8Array([80, 200, 60, 255, 0, 0, 0, 0, 0, 0, 0, 0, 80, 200, 60, 255])
    const mips = buildAtlasMipmaps(base, 2, 2)
    expect(mips).toHaveLength(2)
    expect([...mips[1].data]).toEqual([80, 200, 60, 128])
  })
})

describe('loadResources', () => {
  it('parses a synthetic Hytale pack, composites TextureSideMask, and classifies sprite buckets', async () => {
    const cutoutRgba = solidRgba(16, 16, 40, 200, 40, 255)
    cutoutRgba[3] = 0 // single transparent pixel -> CUTOUT

    const maskRgba = new Uint8Array(16 * 16 * 4)
    // Top half of mask is opaque white (255,255,255,255), bottom half transparent
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 4
        maskRgba[i] = 255
        maskRgba[i + 1] = 255
        maskRgba[i + 2] = 255
        maskRgba[i + 3] = 255
      }
    }

    const catalog: HytaleCatalog = {
      schemaVersion: 1,
      hytaleVersion: '0.7.7',
      patchline: 'release',
      blockIdVersion: 11,
      blocks: {
        Rock_Stone: {
          id: 'Rock_Stone',
          baseId: 'Rock_Stone',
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
          textures: [{ all: 'BlockTextures/Rock_Stone.png', weight: 1 }],
          tint: null,
          tintUp: null,
          biomeTint: null,
          light: null,
          support: null,
          connectedRuleSet: null,
          categories: ['Blocks.Rocks'],
          set: 'Rock_Stone',
          group: 'Stone',
          icon: null,
          states: []
        },
        Soil_Grass: {
          id: 'Soil_Grass',
          baseId: 'Soil_Grass',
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
          textures: [
            {
              up: 'BlockTextures/Soil_Grass.png',
              down: 'BlockTextures/Soil_Dirt.png',
              sides: 'BlockTextures/Soil_Dirt.png',
              weight: 1
            }
          ],
          textureSideMask: 'BlockTextures/Soil_Grass_Mask.png',
          tint: null,
          tintUp: ['#00ff00'],
          biomeTint: null,
          light: null,
          support: null,
          connectedRuleSet: null,
          categories: ['Blocks.Soils'],
          set: null,
          group: null,
          icon: null,
          states: []
        },
        Plant_Leaf: {
          id: 'Plant_Leaf',
          baseId: 'Plant_Leaf',
          stateName: null,
          drawType: 'Model',
          opacity: 'Cutout',
          material: 'Solid',
          requiresAlphaBlending: false,
          variantRotation: 'None',
          flipType: 'Symmetric',
          hitboxType: 'Full',
          customModel: 'Blocks/Leaf.blockymodel',
          customModelScale: 1,
          customModelTexture: [{ texture: 'Blocks/Leaf.png', weight: 1 }],
          textures: [],
          tint: null,
          tintUp: null,
          biomeTint: 100,
          light: null,
          support: null,
          connectedRuleSet: null,
          categories: [],
          set: null,
          group: null,
          icon: null,
          states: []
        },
        Glass_Blue: {
          id: 'Glass_Blue',
          baseId: 'Glass_Blue',
          stateName: null,
          drawType: 'Cube',
          opacity: 'Transparent',
          material: 'Solid',
          requiresAlphaBlending: true,
          variantRotation: 'None',
          flipType: 'Symmetric',
          hitboxType: 'Full',
          customModel: null,
          customModelScale: 1,
          customModelTexture: [],
          textures: [{ all: 'BlockTextures/Glass_Blue.png', weight: 1 }],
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
          states: []
        }
      },
      fluids: {
        Water_Source: {
          id: 'Water_Source',
          maxLevel: 1,
          opacity: 'Transparent',
          drawType: 'Liquid',
          requiresAlphaBlending: true,
          textures: [{ all: 'BlockTextures/Fluid_Water.png', weight: 1 }],
          light: null
        }
      },
      hitboxes: { Full: [[0, 0, 0, 1, 1, 1]] }
    }

    const zip = zipSync({
      'catalog.json': strToU8(JSON.stringify(catalog)),
      'BlockTextures/Rock_Stone.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 128, 128, 128, 255)),
      'BlockTextures/Soil_Grass.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 200, 200, 200, 255)),
      'BlockTextures/Soil_Dirt.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 120, 80, 40, 255)),
      'BlockTextures/Soil_Grass_Mask.png': encodeRgbaPng(16, 16, maskRgba),
      'BlockTextures/Glass_Blue.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 80, 140, 255, 128)),
      'BlockTextures/Fluid_Water.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 40, 120, 220, 224)),
      'Blocks/Leaf.png': encodeRgbaPng(16, 16, cutoutRgba),
      'Blocks/Leaf.blockymodel': strToU8(JSON.stringify({ nodes: [] }))
    })

    const res = await loadResources(zip)
    expect(res.texture.flipY).toBe(false)
    expect(res.texture.mipmaps.length).toBeGreaterThan(1)
    expect(res.getSprite('BlockTextures/Rock_Stone.png')?.kind).toBe(OPAQUE)
    expect(res.getSprite('Blocks/Leaf.png')?.kind).toBe(CUTOUT)
    expect(res.getSprite('BlockTextures/Glass_Blue.png')?.kind).toBe(TRANSLUCENT)
    expect(res.getSprite('BlockTextures/Fluid_Water.png')?.kind).toBe(LIQUID)

    // Pre-composited TextureSideMask sprite exists and is registered in atlas
    const maskKey = res.getSideMaskSpriteKey('Soil_Grass', 0)
    expect(maskKey).toBe('__side_mask__:Soil_Grass:0')
    const maskSprite = res.getSprite(maskKey!)
    expect(maskSprite).not.toBeNull()
    expect(maskSprite!.width).toBe(16)

    // spriteAt resolves packed stone sprite cleanly
    const stoneUV = res.getTextureUV('BlockTextures/Rock_Stone.png')
    const hit = res.spriteAt((stoneUV[0] + stoneUV[2]) / 2, (stoneUV[1] + stoneUV[3]) / 2)
    expect(hit.kind).toBe(OPAQUE)
    expect(hit.uv).toEqual(stoneUV)

    expect(res.getBlockyModel('Blocks/Leaf.blockymodel')).toEqual({ nodes: [] })
    expect(parseHexRgb('#67b62d')?.[1]).toBeCloseTo(0xb6 / 255, 4)
    expect(resolveFaceTint(catalog.blocks.Plant_Leaf, 'up')).not.toBeNull()
    res.dispose()
  })

  it('does not leak block-wide tint or biomeTint onto faces omitted from per-face tint maps', () => {
    const grass = {
      id: 'Soil_Grass',
      baseId: 'Soil_Grass',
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
      tint: ['#00ff00'],
      tintUp: ['#00ff00'],
      tintFaces: { up: ['#67b62d'] },
      biomeTint: 100,
      biomeTintFaces: { up: 100 },
      light: null,
      support: null,
      connectedRuleSet: null,
      categories: [],
      set: null,
      group: null,
      icon: null,
      states: []
    }
    expect(resolveFaceTint(grass, 'up')).not.toBeNull()
    expect(resolveFaceTint(grass, 'down')).toBeNull()
    expect(resolveFaceTint(grass, 'north')).toBeNull()
    expect(resolveFaceTint(grass, 'side')).toBeNull()

    const sideOnly = {
      ...grass,
      tintFaces: { side: ['#ff0000'] },
      biomeTint: null,
      biomeTintFaces: undefined
    }
    expect(resolveFaceTint(sideOnly, 'north')).toEqual([1, 0, 0])
    expect(resolveFaceTint(sideOnly, 'side')).toEqual([1, 0, 0])
    expect(resolveFaceTint(sideOnly, 'down')).toBeNull()
  })

  const slimPackPath = findLocalSlimPack()
  describe.skipIf(!slimPackPath)('local slim pack integration', () => {
    it('packs all 2,400 vanilla referenced textures into a single <= 4096^2 atlas', async () => {
      const res = await loadResources(new Uint8Array(readFileSync(slimPackPath!)))
      const img = res.texture.image as { width: number; height: number }
      expect(img.width).toBeLessThanOrEqual(4096)
      expect(img.height).toBeLessThanOrEqual(4096)
      expect(res.getBlockDef('Rock_Stone')?.drawType).toBe('Cube')
      expect(res.getBlockDef('Furniture_Crude_Door')?.drawType).toBe('Model')
      expect(res.getSideMaskSpriteKey('Soil_Grass', 0)).toBe('__side_mask__:Soil_Grass:0')
      expect(res.getBlockyModel('Blocks/Structures/Stairs/Stairs.blockymodel')).not.toBeNull()
      res.dispose()
    }, 30_000)
  })
})
