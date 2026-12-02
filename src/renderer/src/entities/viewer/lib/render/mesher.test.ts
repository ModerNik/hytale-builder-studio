import * as THREE from 'three'
import { strToU8, zipSync, zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { chunksAround, HytaleMesher } from './mesher'
import { packFiller, type HytaleVolume } from './prefab'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  loadResources,
  type HytaleCatalog,
  type HytaleResources
} from './resources'
import { rotationIndex } from './rotations'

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

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, width, false)
  iv.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1)
  }
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', zlibSync(raw))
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

async function createSyntheticResources(): Promise<HytaleResources> {
  const cutoutRgba = solidRgba(32, 32, 80, 180, 60, 255)
  cutoutRgba[3] = 0

  const simpleBoxModel = {
    nodes: [
      {
        position: { x: 0, y: 8, z: 0 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        shape: {
          type: 'box',
          settings: { size: { x: 32, y: 16, z: 32 } },
          textureLayout: {
            top: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
            front: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 }
          }
        }
      }
    ]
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
        variantRotation: 'NESW',
        flipType: 'Symmetric',
        hitboxType: 'Full',
        customModel: null,
        customModelScale: 1,
        customModelTexture: [],
        textures: [
          { up: 'BlockTextures/Top.png', sides: 'BlockTextures/SideA.png', weight: 1 },
          { up: 'BlockTextures/Top.png', sides: 'BlockTextures/SideB.png', weight: 1 }
        ],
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
      },
      Furniture_Bench: {
        id: 'Furniture_Bench',
        baseId: 'Furniture_Bench',
        stateName: null,
        drawType: 'Model',
        // Critical Hytale behavior: Opacity="Transparent" + requiresAlphaBlending=false -> NOT TRANSLUCENT
        opacity: 'Transparent',
        material: 'Solid',
        requiresAlphaBlending: false,
        variantRotation: 'NESW',
        flipType: 'Symmetric',
        hitboxType: 'Full',
        customModel: 'Blocks/Bench.blockymodel',
        customModelScale: 1,
        customModelTexture: [{ texture: 'Blocks/Bench.png', weight: 1 }],
        textures: [],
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
      },
      Plant_Cutout: {
        id: 'Plant_Cutout',
        baseId: 'Plant_Cutout',
        stateName: null,
        drawType: 'Model',
        opacity: 'Transparent',
        material: 'Solid',
        requiresAlphaBlending: false,
        variantRotation: 'None',
        flipType: 'Symmetric',
        hitboxType: 'Full',
        customModel: 'Blocks/Bench.blockymodel',
        customModelScale: 1,
        customModelTexture: [{ texture: 'Blocks/Plant.png', weight: 1 }],
        textures: [],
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
      },
      Ore_Hybrid: {
        id: 'Ore_Hybrid',
        baseId: 'Ore_Hybrid',
        stateName: null,
        drawType: 'CubeWithModel',
        opacity: 'Solid',
        material: 'Solid',
        requiresAlphaBlending: false,
        variantRotation: 'None',
        flipType: 'Symmetric',
        hitboxType: 'Full',
        customModel: 'Blocks/Bench.blockymodel',
        customModelScale: 1,
        customModelTexture: [{ texture: 'Blocks/Bench.png', weight: 1 }],
        textures: [{ all: 'BlockTextures/SideA.png', weight: 1 }],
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
      },
      Glass_Pane: {
        id: 'Glass_Pane',
        baseId: 'Glass_Pane',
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
        textures: [{ all: 'BlockTextures/Glass.png', weight: 1 }],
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
      },
      Fire: {
        id: 'Fire',
        maxLevel: 8,
        opacity: 'Transparent',
        drawType: 'None',
        requiresAlphaBlending: true,
        textures: [],
        light: null
      }
    },
    hitboxes: { Full: [[0, 0, 0, 1, 1, 1]] }
  }

  const zip = zipSync({
    'catalog.json': strToU8(JSON.stringify(catalog)),
    'BlockTextures/Top.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 200, 200, 200, 255)),
    'BlockTextures/SideA.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 120, 120, 120, 255)),
    'BlockTextures/SideB.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 150, 150, 150, 255)),
    'BlockTextures/Glass.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 100, 180, 255, 120)),
    'BlockTextures/Fluid_Water.png': encodeRgbaPng(16, 16, solidRgba(16, 16, 40, 120, 220, 224)),
    'Blocks/Bench.png': encodeRgbaPng(32, 32, solidRgba(32, 32, 160, 110, 70, 255)),
    'Blocks/Plant.png': encodeRgbaPng(32, 32, cutoutRgba),
    'Blocks/Bench.blockymodel': strToU8(JSON.stringify(simpleBoxModel))
  })
  return loadResources(zip)
}

describe('chunksAround', () => {
  it('re-meshes only the chunk of a cell inside it', () => {
    expect([...chunksAround([40, 20, 40], [[5, 5, 5]])]).toEqual([0])
  })

  it('adds the chunks beside a cell on a chunk face', () => {
    expect([...chunksAround([40, 20, 40], [[15, 16, 0]])].sort((a, b) => a - b)).toEqual([0, 9, 10])
  })

  it('ignores neighbours outside the grid', () => {
    expect([...chunksAround([16, 16, 16], [[0, 0, 0]])]).toEqual([0])
  })
})

describe('HytaleMesher', () => {
  it('culls buried emissive faces against cullData and skips non-zero filler cells', async () => {
    const palette = ['Empty', 'Rock_Stone', 'Furniture_Lantern']
    const full = new Uint16Array(27).fill(1)
    const center = (1 * 3 + 1) * 3 + 1
    full[center] = 2
    const onlyEmissive = new Uint16Array(27)
    onlyEmissive[center] = 2

    const sub: HytaleVolume = {
      min: [0, 0, 0],
      size: [3, 3, 3],
      anchor: [0, 0, 0],
      palette,
      blocks: onlyEmissive,
      rotations: new Uint8Array(27),
      fillers: new Uint16Array(27)
    }
    const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
    const group = new THREE.Group()

    await new HytaleMesher(sub, null, null, full).build(group, mats)
    expect(group.children).toHaveLength(0)

    full[(2 * 3 + 1) * 3 + 1] = 0
    await new HytaleMesher(sub, null, null, full).build(group, mats)
    expect(group.children).toHaveLength(1)
    const mesh = group.children[0] as THREE.Mesh
    expect(mesh.geometry.getAttribute('position').count).toBe(4)

    sub.fillers[center] = packFiller(0, 1, 0)
    const fillerGroup = new THREE.Group()
    await new HytaleMesher(sub, null, null, full).build(fillerGroup, mats)
    expect(fillerGroup.children).toHaveLength(0)

    mats.forEach((m) => m.dispose())
    mesh.geometry.dispose()
  })

  it('meshes Cube, Model (with RotationTuple & OPAQUE/CUTOUT buckets), CubeWithModel, and Fluids', async () => {
    const res = await createSyntheticResources()
    const mats = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID].map((k) => {
      const m = new THREE.MeshBasicMaterial()
      m.userData = { bucket: k }
      return m
    })

    // 1. Model with Opacity="Transparent" & opaque PNG lands in OPAQUE (NOT TRANSLUCENT), rotated by 90 deg yaw
    const modelVol: HytaleVolume = {
      min: [0, 0, 0],
      size: [1, 1, 1],
      anchor: [0, 0, 0],
      palette: ['Empty', 'Furniture_Bench'],
      blocks: Uint16Array.of(1),
      rotations: Uint8Array.of(rotationIndex(1, 0, 0)),
      fillers: Uint16Array.of(0)
    }
    const gModel = new THREE.Group()
    await new HytaleMesher(modelVol, res, null).build(gModel, mats)
    expect(gModel.children).toHaveLength(1)
    const mBench = gModel.children[0] as THREE.Mesh
    expect(mBench.material).toBe(mats[OPAQUE])
    // 2 quads in simpleBoxModel (quad 0 = front, quad 1 = top); front (+Z) rotated 90 deg yaw -> +X
    expect(mBench.geometry.getAttribute('position').count).toBe(8)
    const normAttr = mBench.geometry.getAttribute('normal')
    expect([normAttr.getX(0), normAttr.getY(0), normAttr.getZ(0)]).toEqual([1, 0, 0])
    expect([normAttr.getX(4), normAttr.getY(4), normAttr.getZ(4)]).toEqual([0, 1, 0])

    // 2. Cutout model lands in CUTOUT bucket; Glass lands in TRANSLUCENT bucket
    const multiVol: HytaleVolume = {
      min: [0, 0, 0],
      size: [3, 1, 1],
      anchor: [0, 0, 0],
      palette: ['Empty', 'Plant_Cutout', 'Glass_Pane', 'Ore_Hybrid'],
      blocks: Uint16Array.of(1, 2, 3),
      rotations: new Uint8Array(3),
      fillers: new Uint16Array(3)
    }
    const gMulti = new THREE.Group()
    await new HytaleMesher(multiVol, res, null).build(gMulti, mats)
    const byBucket = new Map(
      (gMulti.children as THREE.Mesh[]).map((m) => [
        (m.material as THREE.Material).userData.bucket as number,
        m
      ])
    )
    expect(byBucket.has(CUTOUT)).toBe(true)
    expect(byBucket.has(TRANSLUCENT)).toBe(true)
    expect(byBucket.has(OPAQUE)).toBe(true)
    // Ore_Hybrid (CubeWithModel): 6 cube quads (none culled by glass!) + 2 model quads = 8 quads = 32 verts
    expect(byBucket.get(OPAQUE)!.geometry.getAttribute('position').count).toBe(32)

    // 3. Fluid pass: 2 adjacent Water_Source cells + 1 Fire cell (drawType="None" skipped)
    const fluidVol: HytaleVolume = {
      min: [0, 0, 0],
      size: [3, 1, 1],
      anchor: [0, 0, 0],
      palette: ['Empty'],
      blocks: new Uint16Array(3),
      rotations: new Uint8Array(3),
      fillers: new Uint16Array(3),
      fluidPalette: ['Empty', 'Water_Source', 'Fire'],
      fluidIds: Uint8Array.of(1, 1, 2),
      fluidLevels: Uint8Array.of(1, 1, 8)
    }
    const gFluid = new THREE.Group()
    await new HytaleMesher(fluidVol, res, null).build(gFluid, mats)
    expect(gFluid.children).toHaveLength(1)
    const mWater = gFluid.children[0] as THREE.Mesh
    expect(mWater.material).toBe(mats[LIQUID])
    // 2 adjacent water cells: 2*6 - 2 shared internal faces = 10 quads = 40 vertices
    expect(mWater.geometry.getAttribute('position').count).toBe(40)

    // Cleanup
    for (const grp of [gModel, gMulti, gFluid]) {
      grp.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose()
      })
    }
    mats.forEach((m) => m.dispose())
    res.dispose()
  })

  it('deterministically varies weighted cube textures across cells via spatial hash', async () => {
    const res = await createSyntheticResources()
    const mats = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID].map(() => new THREE.MeshBasicMaterial())
    const vol: HytaleVolume = {
      min: [0, 0, 0],
      size: [8, 1, 1],
      anchor: [0, 0, 0],
      palette: ['Empty', 'Rock_Stone'],
      blocks: new Uint16Array(8).fill(1),
      rotations: new Uint8Array(8),
      fillers: new Uint16Array(8)
    }
    const group = new THREE.Group()
    await new HytaleMesher(vol, res, null).build(group, mats)
    const mesh = group.children[0] as THREE.Mesh
    const uvAttr = mesh.geometry.getAttribute('uv')
    const sideA = res.getTextureUV('BlockTextures/SideA.png')[0]
    const sideB = res.getTextureUV('BlockTextures/SideB.png')[0]
    let sawA = false
    let sawB = false
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i)
      if (Math.abs(u - sideA) < 1e-5) sawA = true
      if (Math.abs(u - sideB) < 1e-5) sawB = true
    }
    expect(sawA).toBe(true)
    expect(sawB).toBe(true)

    mesh.geometry.dispose()
    mats.forEach((m) => m.dispose())
    res.dispose()
  })
})
