import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  buildEmissiveLayer,
  colorLightToEmissive,
  emissiveFluidInfo,
  emissiveInfo
} from './emissive'
import { createStudioBackdrop, skyPalette } from './shaders'
import {
  defaultStudioSettings,
  PRESET_GROUPS,
  RENDER_PRESETS,
  resolveExportSize,
  STUDIO_CAMERA_PRESETS
} from './presets'
import { findCropRect } from './compose'
import { createVolume, packFiller, setBlock } from '../render/prefab'
import type { HytaleBlockDef, HytaleCatalog, HytaleResources } from '../render/resources'

function makeBlockDef(id: string, light: HytaleBlockDef['light']): HytaleBlockDef {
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
    tint: null,
    tintUp: null,
    biomeTint: null,
    light,
    support: null,
    connectedRuleSet: null,
    categories: [],
    set: null,
    group: null,
    icon: null,
    states: []
  }
}

function makeTestCatalog(): HytaleCatalog {
  return {
    schemaVersion: 1,
    hytaleVersion: '0.7.7',
    patchline: 'release',
    blockIdVersion: 11,
    blocks: {
      Rock_Stone: makeBlockDef('Rock_Stone', null),
      Deco_Lantern: makeBlockDef('Deco_Lantern', { radius: 0, red: 13, green: 12, blue: 10 }),
      '*Bench_Campfire_State_Definitions_Processing': makeBlockDef(
        '*Bench_Campfire_State_Definitions_Processing',
        { radius: 0, red: 14, green: 12, blue: 11 }
      ),
      '*Bench_Campfire_State_Definitions_Off': makeBlockDef(
        '*Bench_Campfire_State_Definitions_Off',
        null
      ),
      Rock_Crystal_Cyan_Block: makeBlockDef('Rock_Crystal_Cyan_Block', {
        radius: 0,
        red: 0,
        green: 11,
        blue: 13
      }),
      Rock_Crystal_Iridescent_Large: makeBlockDef('Rock_Crystal_Iridescent_Large', {
        radius: 18,
        red: 12,
        green: 13,
        blue: 14
      }),
      Bandage_Potion_Test: makeBlockDef('Bandage_Potion_Test', {
        radius: 0,
        red: 5,
        green: 2,
        blue: 2
      })
    },
    fluids: {
      Water_Source: {
        id: 'Water_Source',
        maxLevel: 1,
        opacity: 'Transparent',
        drawType: 'Liquid',
        requiresAlphaBlending: true,
        textures: [],
        light: null
      },
      Lava_Source: {
        id: 'Lava_Source',
        maxLevel: 1,
        opacity: 'Transparent',
        drawType: 'Liquid',
        requiresAlphaBlending: true,
        textures: [],
        light: { radius: 0, red: 14, green: 9, blue: 0 }
      },
      Fire: {
        id: 'Fire',
        maxLevel: 1,
        opacity: 'Transparent',
        drawType: 'Liquid',
        requiresAlphaBlending: true,
        textures: [],
        light: { radius: 0, red: 14, green: 9, blue: 0 }
      }
    },
    hitboxes: { Full: [[0, 0, 0, 1, 1, 1]] }
  }
}

function makeStubResources(catalog: HytaleCatalog): HytaleResources {
  return {
    texture: new THREE.Texture(),
    catalog,
    getBlockDef: (id) => catalog.blocks[id] ?? null,
    getFluidDef: (id) => catalog.fluids[id] ?? null,
    getTextureUV: () => [0, 0, 1, 1],
    getSprite: () => null,
    getSideMaskSpriteKey: () => null,
    getBlockyModel: () => null,
    spriteAt: () => ({ uv: [0, 0, 1, 1], kind: 0 }),
    dispose: () => {}
  }
}

describe('cinematic render helpers', () => {
  it('converts Hytale ColorLight RGB channels and radius into emissive specs', () => {
    expect(colorLightToEmissive(null)).toBeNull()
    expect(colorLightToEmissive({ radius: 0, red: 0, green: 0, blue: 0 })).toBeNull()

    const lava = colorLightToEmissive({ radius: 0, red: 14, green: 9, blue: 0 })!
    expect(lava).not.toBeNull()
    expect((lava.color >> 16) & 0xff).toBe(255)
    expect((lava.color >> 8) & 0xff).toBeGreaterThan(150)
    expect(lava.color & 0xff).toBe(0)
    expect(lava.radius).toBe(14)
    expect(lava.strength).toBeCloseTo(14 / 15, 5)

    const cyan = colorLightToEmissive({ radius: 0, red: 0, green: 11, blue: 13 })!
    expect((cyan.color >> 16) & 0xff).toBe(0)
    expect(cyan.color & 0xff).toBe(255)

    const dim = colorLightToEmissive({ radius: 0, red: 5, green: 2, blue: 2 })!
    expect(dim.intensity).toBeLessThan(lava.intensity)
    expect(dim.rgbScale[0]).toBeLessThan(lava.rgbScale[0])

    const iri = colorLightToEmissive({ radius: 18, red: 12, green: 13, blue: 14 })!
    expect(iri.radius).toBe(18)
  })

  it('classifies Hytale emissive blocks, synthesized states, and glowing fluids from catalog', () => {
    const catalog = makeTestCatalog()
    expect(emissiveInfo('Deco_Lantern', catalog)).not.toBeNull()
    expect(emissiveInfo('*Bench_Campfire_State_Definitions_Processing', catalog)).not.toBeNull()
    expect(emissiveInfo('*Bench_Campfire_State_Definitions_Off', catalog)).toBeNull()
    expect(emissiveInfo('Rock_Crystal_Cyan_Block', catalog)).not.toBeNull()
    expect(emissiveInfo('Rock_Stone', catalog)).toBeNull()
    expect(emissiveInfo('Empty', catalog)).toBeNull()
    expect(emissiveInfo('Deco_Lantern', null)).toBeNull()

    expect(emissiveFluidInfo('Lava_Source', catalog)).not.toBeNull()
    expect(emissiveFluidInfo('Fire', catalog)).not.toBeNull()
    expect(emissiveFluidInfo('Water_Source', catalog)).toBeNull()
    expect(emissiveFluidInfo('Empty', catalog)).toBeNull()
  })

  it('builds HDR emissive meshes and RGB point-light clusters for glowing blocks and fluids', async () => {
    const catalog = makeTestCatalog()
    const resources = makeStubResources(catalog)
    const vol = createVolume([12, 4, 4])
    setBlock(vol, 0, 0, 0, 'Rock_Stone')
    // Origin + filler for a multi-block glowing crystal: only the origin should count
    setBlock(vol, 1, 0, 0, 'Rock_Crystal_Cyan_Block', 0, 0)
    setBlock(vol, 1, 1, 0, 'Rock_Crystal_Cyan_Block', 0, packFiller(0, 1, 0))
    // Separate cluster (>8 blocks away) with a glowing Fire fluid
    vol.fluidPalette = ['Empty', 'Fire', 'Water_Source']
    vol.fluidIds = new Uint8Array(vol.blocks.length)
    vol.fluidLevels = new Uint8Array(vol.blocks.length)
    const fireIdx = (0 * 4 + 1) * 12 + 10
    vol.fluidIds[fireIdx] = 1
    vol.fluidLevels[fireIdx] = 1
    const waterIdx = (0 * 4 + 2) * 12 + 10
    vol.fluidIds[waterIdx] = 2
    vol.fluidLevels[waterIdx] = 1

    const layer = await buildEmissiveLayer(vol, resources, null)
    try {
      expect(layer.blockCount).toBe(2) // 1 crystal origin + 1 Fire fluid (filler & Water excluded)
      expect(layer.clusters).toHaveLength(2)
      const fireCluster = layer.clusters.find((c) => c.position.x > 8)!
      const cyanCluster = layer.clusters.find((c) => c.position.x < 4)!
      expect(fireCluster.radius).toBe(14)
      expect((fireCluster.color >> 16) & 0xff).toBeGreaterThan(200)
      expect(cyanCluster.color & 0xff).toBeGreaterThan(200)
      expect(layer.group.children.length).toBeGreaterThan(0)
    } finally {
      layer.dispose()
    }
  })

  it('transitions sky palette cleanly from midday through golden hour to night', () => {
    const noon = skyPalette(60)
    const sunset = skyPalette(12)
    const night = skyPalette(-10)
    expect(noon.stars).toBe(0)
    expect(night.stars).toBeGreaterThan(0.8)
    expect(sunset.horizon.r).toBeGreaterThan(sunset.horizon.b)
    expect(noon.zenith.b).toBeGreaterThan(noon.zenith.r)
    // Output renderer uses LinearSRGBColorSpace: hex literals must not be ~2.2 gamma-darkened
    expect(noon.horizon.r).toBeCloseTo(0x9e / 255, 2)
    expect(noon.horizon.g).toBeCloseTo(0xcb / 255, 2)
  })

  it('parses studio backdrop hex colors in LinearSRGBColorSpace without sRGB gamma darkening', () => {
    const backdrop = createStudioBackdrop()
    try {
      backdrop.update('#808080')
      const mid = backdrop.mesh.material.uniforms.uMid.value as THREE.Color
      expect(mid.r).toBeCloseTo(0x80 / 255, 2)
      expect(mid.g).toBeCloseTo(0x80 / 255, 2)
      expect(mid.b).toBeCloseTo(0x80 / 255, 2)
    } finally {
      backdrop.dispose()
    }
  })

  it('honors stale cancellation when building an emissive layer', async () => {
    const catalog = makeTestCatalog()
    const resources = makeStubResources(catalog)
    const vol = createVolume([4, 4, 4])
    setBlock(vol, 1, 1, 1, 'Deco_Lantern')
    const layer = await buildEmissiveLayer(vol, resources, null, 6, () => true)
    try {
      expect(layer.blockCount).toBe(0)
      expect(layer.clusters).toHaveLength(0)
      expect(layer.group.children).toHaveLength(0)
    } finally {
      layer.dispose()
    }
  })

  it('shows every preset under exactly one group', () => {
    const groups = PRESET_GROUPS.map(([id]) => id)
    expect(RENDER_PRESETS.every((p) => groups.includes(p.group))).toBe(true)
    expect(new Set(RENDER_PRESETS.map((p) => p.id)).size).toBe(RENDER_PRESETS.length)
  })

  it('resolves export pixel dimensions for fixed and free aspect ratios', () => {
    expect(resolveExportSize('1920x1080', '16:9')).toEqual({ width: 1920, height: 1080 })
    expect(resolveExportSize('1920x1080', '1:1')).toEqual({ width: 1920, height: 1920 })
    expect(resolveExportSize('1920x1080', '9:16')).toEqual({ width: 1080, height: 1920 })
    expect(resolveExportSize('3840x2160', '4:3')).toEqual({ width: 3840, height: 2880 })
    expect(resolveExportSize('1920x1080', 'free', 2)).toEqual({ width: 1920, height: 960 })
  })

  it('crops transparent and solid margins cleanly with padding', () => {
    const w = 10
    const h = 10
    const rgba = new Uint8ClampedArray(w * h * 4)
    // Put one opaque pixel at (5, 4)
    const i = (4 * w + 5) * 4
    rgba[i] = 255
    rgba[i + 1] = 128
    rgba[i + 2] = 64
    rgba[i + 3] = 255
    expect(findCropRect(rgba, w, h, true, 1)).toEqual({ x: 4, y: 3, width: 3, height: 3 })
    expect(findCropRect(rgba, w, h, false, 1)).toEqual({ x: 4, y: 3, width: 3, height: 3 })
  })

  it('provides coherent default studio settings backed by a preset', () => {
    const d = defaultStudioSettings()
    expect(RENDER_PRESETS.some((p) => p.id === d.preset)).toBe(true)
    expect(d.sheetViews.length).toBeGreaterThan(0)
  })

  it('uses direction-only camera position names without an Iso prefix', () => {
    const byId = Object.fromEntries(STUDIO_CAMERA_PRESETS.map((p) => [p.id, p]))
    expect(byId.iso_se.short).toBe('SE')
    expect(byId.iso_ne.short).toBe('NE')
    expect(byId.iso_nw.short).toBe('NW')
    expect(byId.iso_sw.short).toBe('SW')
    for (const preset of STUDIO_CAMERA_PRESETS) {
      expect(preset.short).not.toMatch(/\bIso\b/i)
      expect(preset.label).not.toMatch(/\bIsometric\b/i)
    }
  })
})
