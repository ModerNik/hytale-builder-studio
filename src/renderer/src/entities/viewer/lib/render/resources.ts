// Hytale render resources: slim cached pack zip (catalog.json + textures + .blockymodel) and atlas builder.
// Nothing from the game ships with the app; this only reads the cached pack zip handed at runtime.
// Full zip/catalog/atlas loading is implemented in Session 5.
import type * as THREE from 'three'

export const OPAQUE = 0
export const CUTOUT = 1
export const TRANSLUCENT = 2
export const LIQUID = 3 // translucent water: its own material, so a look can keep it see-through

// Base mip tile cell size; mip levels stop before adjacent sprites merge across tile boundaries.
export const ATLAS_CELL = 16
export const ATLAS_MAX_MIP_LEVEL = 4

export type UV = [number, number, number, number]

export interface AtlasMipLevel {
  data: Uint8Array
  width: number
  height: number
}

/** Build alpha-weighted 2x2 mip levels up to `maxLevel`, stopping before unrelated tiles merge. */
export function buildAtlasMipmaps(
  base: Uint8Array,
  width: number,
  height: number,
  maxLevel = ATLAS_MAX_MIP_LEVEL
): AtlasMipLevel[] {
  const levels: AtlasMipLevel[] = [{ data: base, width, height }]
  let prev = base
  let pw = width
  let ph = height
  for (let level = 1; level <= maxLevel && pw >= 2 && ph >= 2; level++) {
    const nw = pw >> 1
    const nh = ph >> 1
    const next = new Uint8Array(nw * nh * 4)
    for (let y = 0; y < nh; y++) {
      const sy = y << 1
      const row0 = sy * pw
      const row1 = (sy + 1) * pw
      const dstRow = y * nw
      for (let x = 0; x < nw; x++) {
        const sx = x << 1
        const i0 = (row0 + sx) << 2
        const i1 = (row0 + sx + 1) << 2
        const i2 = (row1 + sx) << 2
        const i3 = (row1 + sx + 1) << 2
        const a0 = prev[i0 + 3]
        const a1 = prev[i1 + 3]
        const a2 = prev[i2 + 3]
        const a3 = prev[i3 + 3]
        const aSum = a0 + a1 + a2 + a3
        const dst = (dstRow + x) << 2
        if (aSum > 0) {
          // Weight RGB by alpha so transparent pixels never darken cutout edges (foliage, bars, props).
          next[dst] = Math.round(
            (prev[i0] * a0 + prev[i1] * a1 + prev[i2] * a2 + prev[i3] * a3) / aSum
          )
          next[dst + 1] = Math.round(
            (prev[i0 + 1] * a0 + prev[i1 + 1] * a1 + prev[i2 + 1] * a2 + prev[i3 + 1] * a3) / aSum
          )
          next[dst + 2] = Math.round(
            (prev[i0 + 2] * a0 + prev[i1 + 2] * a1 + prev[i2 + 2] * a2 + prev[i3 + 2] * a3) / aSum
          )
          next[dst + 3] = Math.round(aSum / 4)
        }
      }
    }
    levels.push({ data: next, width: nw, height: nh })
    prev = next
    pw = nw
    ph = nh
  }
  return levels
}

export interface Sprite {
  uv: UV
  kind: number // OPAQUE, CUTOUT, TRANSLUCENT or LIQUID
}

export interface HytaleTextureEntry {
  all?: string
  up?: string
  down?: string
  sides?: string
  north?: string
  south?: string
  east?: string
  west?: string
  weight?: number
}

export interface HytaleColorLight {
  radius: number
  red: number
  green: number
  blue: number
}

export interface HytaleBlockDef {
  id: string
  baseId: string
  stateName: string | null
  drawType: 'Cube' | 'Model' | 'CubeWithModel' | 'Empty' | string
  opacity: 'Solid' | 'Cutout' | 'Semitransparent' | 'Transparent' | string
  material: string
  requiresAlphaBlending: boolean
  variantRotation: string
  flipType: string
  hitboxType: string
  customModel: string | null
  customModelScale: number
  customModelTexture: { texture: string; weight?: number }[]
  textures: HytaleTextureEntry[]
  tint: string[] | null
  tintUp: string[] | null
  biomeTint: string | null
  light: HytaleColorLight | null
  support: unknown | null
  connectedRuleSet: unknown | null
  categories: string[]
  set: string | null
  group: string | null
  icon: string | null
  states: string[]
}

export interface HytaleFluidDef {
  id: string
  maxLevel: number
  opacity: string
  textures: HytaleTextureEntry[]
  light: HytaleColorLight | null
}

/** Canonical Section 2.2 catalog.json schema produced by Session 3 and consumed by Sessions 4–9. */
export interface HytaleCatalog {
  schemaVersion: 1
  hytaleVersion: string
  patchline: string
  blockIdVersion: number
  blocks: Record<string, HytaleBlockDef>
  fluids: Record<string, HytaleFluidDef>
  hitboxes: Record<string, [number, number, number, number, number, number][]>
}

export interface HytaleResources {
  texture: THREE.Texture
  catalog: HytaleCatalog
  getBlockDef(id: string): HytaleBlockDef | null
  /** Atlas UV rect for a texture path relative to Common/ (e.g. "BlockTextures/Rock_Stone.png"). */
  getTextureUV(texturePath: string): UV
  /** The sprite under an atlas uv: its rect and render bucket. */
  spriteAt(u: number, v: number): Sprite
  dispose(): void
}

/** Parse a slim Hytale render pack zip (`hypack://pack/<id>.zip`). */
export async function loadResources(_zip: ArrayBuffer | Uint8Array): Promise<HytaleResources> {
  void _zip
  throw new Error('Hytale pack resource loader is implemented in Session 5')
}

/** Parse each pack once for active viewers and keep the two most recent idle packs warm. */
const cache = new Map<string, { refs: number; res: Promise<HytaleResources> }>()
export function acquireResources(
  key: string,
  load: () => Promise<HytaleResources>
): Promise<HytaleResources> {
  let e = cache.get(key)
  if (!e) cache.set(key, (e = { refs: 0, res: load() }))
  e.refs++
  e.res.catch(() => cache.get(key) === e && cache.delete(key)) // a failed parse is retried next time
  return e.res
}
export function releaseResources(key: string): void {
  const e = cache.get(key)
  if (!e || !e.refs) return
  if (--e.refs) return
  cache.delete(key)
  cache.set(key, e)
  const idle = [...cache].filter(([, entry]) => !entry.refs)
  for (const [id, entry] of idle.slice(0, Math.max(0, idle.length - 2))) {
    cache.delete(id)
    void entry.res.then(
      (res) => res.dispose(),
      () => {}
    )
  }
}
