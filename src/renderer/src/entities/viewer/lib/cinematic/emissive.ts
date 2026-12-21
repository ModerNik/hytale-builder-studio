// Classifies Hytale light-emitting blocks and fluids directly from catalog ColorLight (RGB 0..15 + radius)
// for selective HDR emissive bloom and colored localized bounce point lights.
import * as THREE from 'three'
import { HytaleMesher, disposeChunkGeometry, type BlockColorMap } from '../render/mesher'
import type { HytaleCatalog, HytaleColorLight, HytaleResources } from '../render/resources'
import { isAir, type HytaleVolume } from '../render/prefab'

export interface EmissiveSpec {
  /** 24-bit RGB hex derived from normalized Hytale ColorLight channels. */
  color: number
  /** Point-light intensity weight (~0.78..1.90) scaled by ColorLight peak brightness. */
  intensity: number
  /** Effective light reach in blocks: max(radius, red, green, blue). */
  radius: number
  /** Normalized strength in (0, 1] derived from ColorLight peak/15. */
  strength: number
  /** Per-channel vertex color scale for HDR emissive overlay meshes. */
  rgbScale: readonly [number, number, number]
}

const MAX_CHANNEL = 15

function clampChannel(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(MAX_CHANNEL, value)
}

/** Convert a Hytale ColorLight `{ radius, red, green, blue }` (4-bit 0..15 channels) into an EmissiveSpec. */
export function colorLightToEmissive(
  light: HytaleColorLight | null | undefined
): EmissiveSpec | null {
  if (!light) return null
  const r = clampChannel(light.red)
  const g = clampChannel(light.green)
  const b = clampChannel(light.blue)
  const rawRadius =
    typeof light.radius === 'number' && Number.isFinite(light.radius) && light.radius > 0
      ? light.radius
      : 0
  const peak = Math.max(r, g, b)
  const radius = Math.max(rawRadius, peak)
  if (peak <= 0 && radius <= 0) return null

  const nr = peak > 0 ? r / peak : 1
  const ng = peak > 0 ? g / peak : 1
  const nb = peak > 0 ? b / peak : 1

  const color =
    ((Math.round(nr * 255) & 0xff) << 16) |
    ((Math.round(ng * 255) & 0xff) << 8) |
    (Math.round(nb * 255) & 0xff)

  const strength = Math.min(
    1,
    Math.max(peak / MAX_CHANNEL, Math.min(1, radius / MAX_CHANNEL) * 0.5)
  )
  const intensity = 0.7 + strength * 1.2
  // Scale HDR overlay gently by emission strength so dim lights glow softly while lamps/lava bloom strongly.
  const glowScale = 0.65 + strength * 0.65
  const tintMix = 0.25
  const rgbScale: readonly [number, number, number] = [
    (1 - tintMix + nr * tintMix) * glowScale,
    (1 - tintMix + ng * tintMix) * glowScale,
    (1 - tintMix + nb * tintMix) * glowScale
  ]

  return { color, intensity, radius, strength, rgbScale }
}

function resolveCatalog(
  source: HytaleResources | HytaleCatalog | null | undefined
): HytaleCatalog | null {
  if (!source) return null
  if ('catalog' in source) return source.catalog
  return source
}

/** Return the EmissiveSpec for a Hytale block ID (including synthesized `*..._State_Definitions_*` states). */
export function emissiveInfo(
  blockId: string,
  source?: HytaleResources | HytaleCatalog | null
): EmissiveSpec | null {
  if (isAir(blockId)) return null
  const catalog = resolveCatalog(source)
  if (!catalog) return null
  const def = catalog.blocks[blockId]
  return def ? colorLightToEmissive(def.light) : null
}

/** Return the EmissiveSpec for a Hytale fluid ID (`Fire`, `Lava`, `Poison`, `Slime`, etc.). */
export function emissiveFluidInfo(
  fluidId: string,
  source?: HytaleResources | HytaleCatalog | null
): EmissiveSpec | null {
  if (isAir(fluidId)) return null
  const catalog = resolveCatalog(source)
  if (!catalog) return null
  const def = catalog.fluids[fluidId]
  return def ? colorLightToEmissive(def.light) : null
}

export interface EmissiveLightCluster {
  position: THREE.Vector3
  color: number
  intensity: number
  radius: number
  count: number
}

export interface EmissiveLayer {
  group: THREE.Group
  materials: THREE.MeshBasicMaterial[]
  clusters: EmissiveLightCluster[]
  blockCount: number
  dispose: () => void
}

interface LightBucket {
  x: number
  y: number
  z: number
  r: number
  g: number
  b: number
  weight: number
  maxRadius: number
  count: number
}

/** Build a lightweight HDR emissive overlay mesh + spatial RGB light clusters from a loaded HytaleVolume. */
export async function buildEmissiveLayer(
  volume: HytaleVolume,
  resources: HytaleResources | null,
  colors: BlockColorMap | null,
  maxClusters = 6,
  stale?: () => boolean,
  signal?: AbortSignal
): Promise<EmissiveLayer> {
  const blockSpecs = volume.palette.map((id) => emissiveInfo(id, resources))
  const fluidSpecs = (volume.fluidPalette ?? []).map((id) => emissiveFluidInfo(id, resources))
  const hasAnyBlock = blockSpecs.some(Boolean)
  const hasAnyFluid = Boolean(volume.fluidIds && volume.fluidLevels) && fluidSpecs.some(Boolean)

  const group = new THREE.Group()
  group.name = 'cinematic-emissive'

  const map = resources?.texture ?? null
  const makeMat = (opts: {
    alphaTest: number
    transparent: boolean
    depthWrite: boolean
  }): THREE.MeshBasicMaterial =>
    new THREE.MeshBasicMaterial({
      map,
      vertexColors: true,
      alphaTest: opts.alphaTest,
      transparent: opts.transparent,
      depthWrite: opts.depthWrite,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2
    })

  // Indexed by render bucket: [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID]
  const materials = [
    makeMat({ alphaTest: 0, transparent: false, depthWrite: true }),
    makeMat({ alphaTest: 0.5, transparent: false, depthWrite: true }),
    makeMat({ alphaTest: 0.01, transparent: true, depthWrite: false }),
    makeMat({ alphaTest: 0.01, transparent: true, depthWrite: false })
  ]

  if (!hasAnyBlock && !hasAnyFluid) {
    return {
      group,
      materials,
      clusters: [],
      blockCount: 0,
      dispose: () => materials.forEach((m) => m.dispose())
    }
  }

  const [sx, sy, sz] = volume.size
  const [mx, my, mz] = volume.min
  const filteredBlocks = new Uint16Array(volume.blocks.length)
  const filteredFluids = hasAnyFluid ? new Uint8Array(volume.fluidIds!.length) : undefined
  const bucketMap = new Map<string, LightBucket>()
  const scratchColor = new THREE.Color()
  let blockCount = 0

  const addSample = (x: number, y: number, z: number, spec: EmissiveSpec): void => {
    blockCount++
    const key = `${Math.floor(x / 8)}:${Math.floor(y / 8)}:${Math.floor(z / 8)}`
    let existing = bucketMap.get(key)
    if (!existing) {
      existing = { x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, weight: 0, maxRadius: 0, count: 0 }
      bucketMap.set(key, existing)
    }
    scratchColor.setHex(spec.color)
    existing.x += x + mx
    existing.y += y + my
    existing.z += z + mz
    existing.r += scratchColor.r * spec.intensity
    existing.g += scratchColor.g * spec.intensity
    existing.b += scratchColor.b * spec.intensity
    existing.weight += spec.intensity
    if (spec.radius > existing.maxRadius) existing.maxRadius = spec.radius
    existing.count += 1
  }

  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      const row = (y * sz + z) * sx
      for (let x = 0; x < sx; x++) {
        const idx = row + x
        if (hasAnyBlock) {
          const p = volume.blocks[idx]
          const spec = p > 0 && volume.fillers[idx] === 0 ? blockSpecs[p] : null
          if (spec) {
            filteredBlocks[idx] = p
            addSample(x, y, z, spec)
          }
        }
        if (filteredFluids) {
          const fid = volume.fluidIds![idx]
          const level = volume.fluidLevels![idx]
          const fspec = fid > 0 && level > 0 ? fluidSpecs[fid] : null
          if (fspec) {
            filteredFluids[idx] = fid
            addSample(x, y, z, fspec)
          }
        }
      }
    }
  }

  if (blockCount > 0) {
    const subVolume: HytaleVolume = {
      size: [...volume.size],
      min: [...volume.min],
      anchor: [...volume.anchor],
      palette: volume.palette,
      blocks: filteredBlocks,
      rotations: volume.rotations,
      fillers: volume.fillers,
      ...(filteredFluids
        ? {
            fluidPalette: volume.fluidPalette,
            fluidIds: filteredFluids,
            fluidLevels: volume.fluidLevels
          }
        : {})
    }
    const blockScaleMap = new Map<string, readonly [number, number, number]>()
    for (let i = 0; i < volume.palette.length; i++) {
      const s = blockSpecs[i]
      if (s) blockScaleMap.set(volume.palette[i], s.rgbScale)
    }
    const fluidScaleMap = new Map<string, readonly [number, number, number]>()
    if (volume.fluidPalette) {
      for (let i = 0; i < volume.fluidPalette.length; i++) {
        const s = fluidSpecs[i]
        if (s) fluidScaleMap.set(volume.fluidPalette[i], s.rgbScale)
      }
    }
    // Cull emissive faces against the full volume so buried glow faces never bleed through solid walls.
    const mesher = new HytaleMesher(subVolume, resources, colors, volume.blocks, (id, isFluid) =>
      isFluid ? (fluidScaleMap.get(id) ?? null) : (blockScaleMap.get(id) ?? null)
    )
    const built = await mesher.build(group, materials, undefined, stale, {
      signal,
      tier: 2
    })
    if (!built || stale?.() || signal?.aborted) {
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) disposeChunkGeometry(o.geometry)
      })
      group.clear()
      return {
        group,
        materials,
        clusters: [],
        blockCount: 0,
        dispose: () => materials.forEach((m) => m.dispose())
      }
    }
    group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = false
        o.receiveShadow = false
      }
    })
  }

  const clusters: EmissiveLightCluster[] = [...bucketMap.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, maxClusters)
    .map((b) => {
      const avgColor = new THREE.Color(b.r / b.weight, b.g / b.weight, b.b / b.weight)
      const avgIntensity = b.weight / b.count
      return {
        position: new THREE.Vector3(b.x / b.count, b.y / b.count, b.z / b.count),
        color: avgColor.getHex(),
        intensity: Math.min(2.4, avgIntensity * (0.55 + Math.log2(1 + b.count) * 0.35)),
        radius: b.maxRadius,
        count: b.count
      }
    })

  return {
    group,
    materials,
    clusters,
    blockCount,
    dispose: () => {
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) disposeChunkGeometry(o.geometry)
      })
      group.removeFromParent()
      materials.forEach((m) => m.dispose())
    }
  }
}
