// Hytale render resources: slim cached pack zip (catalog.json + textures + .blockymodel) and atlas builder.
// Nothing from the game ships with the app; this only reads the cached pack zip handed at runtime.
import * as THREE from 'three'
import { unzipSync } from 'fflate'
import type { BlockyModel } from './blockymodel'
import { decodePng } from './png'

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

/** The atlas texture of `width`x`height` RGBA pixels, with its mip levels. */
export function atlasTexture(pixels: Uint8Array, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(pixels, width, height)
  texture.mipmaps = buildAtlasMipmaps(pixels, width, height, ATLAS_MAX_MIP_LEVEL)
  texture.flipY = false // atlas v grows downward, matching .blockymodel pixel-space UVs
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestMipmapLinearFilter
  texture.generateMipmaps = false
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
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

export interface AtlasSprite extends Sprite {
  width: number
  height: number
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
  textureSideMask?: string | null
  tint: string[] | null
  tintUp: string[] | null
  tintFaces?: Record<string, string[]>
  biomeTint: number | null
  biomeTintFaces?: Record<string, number>
  light: HytaleColorLight | null
  support: unknown | null
  connectedRuleSet: unknown | null
  categories: string[]
  set: string | null
  group: string | null
  icon: string | null
  variant?: boolean
  states: string[]
}

export interface HytaleFluidDef {
  id: string
  maxLevel: number
  opacity: string
  drawType?: string
  requiresAlphaBlending?: boolean
  textures: HytaleTextureEntry[]
  light: HytaleColorLight | null
}

/** Canonical `catalog.json` schema produced by `tools/hytale_pack.py`. */
export interface HytaleCatalog {
  schemaVersion: 1
  hytaleVersion: string
  patchline: string
  blockIdVersion: number
  blocks: Record<string, HytaleBlockDef>
  fluids: Record<string, HytaleFluidDef>
  hitboxes: Record<string, [number, number, number, number, number, number][]>
  connectedTemplates?: Record<string, unknown>
}

/** Pure Three.js-free resource interface needed by Hytale chunk meshers (main thread or Web Worker). */
export interface HytaleMeshResources {
  catalog: HytaleCatalog
  getBlockDef(id: string): HytaleBlockDef | null
  getFluidDef(id: string): HytaleFluidDef | null
  /** Atlas UV rect for a texture path relative to Common/ (e.g. "BlockTextures/Rock_Stone.png"). */
  getTextureUV(texturePath: string): UV
  /** Full sprite metadata (UV rect, pixel size, render bucket) for a normalized texture path. */
  getSprite(texturePath: string): AtlasSprite | null
  /** Pre-composited TextureSideMask sprite key for `(blockId, variantIdx)`, or null. */
  getSideMaskSpriteKey(blockId: string, variantIdx: number): string | null
  /** Lazily parsed `.blockymodel` JSON for a normalized path relative to Common/. */
  getBlockyModel(modelPath: string): BlockyModel | null
  /** The sprite under an atlas uv: its rect and render bucket. */
  spriteAt(u: number, v: number): Sprite
}

/** Structured-cloneable Hytale pack snapshot transferred once per pack to mesher workers. */
export interface SerializedHytaleResources {
  packId: string
  catalog: HytaleCatalog
  sprites: [string, AtlasSprite][]
  sideMaskKeys: [string, string][]
  missing: Sprite
  cols: number
  rows: number
  cell: Int32Array
  rects: Sprite[]
  rawModels: Record<string, Uint8Array>
  parsedModels: Record<string, BlockyModel | null>
}

export interface HytaleResources extends HytaleMeshResources {
  texture: THREE.Texture
  readonly packId?: string
  toWorkerResources?(): SerializedHytaleResources
  dispose(): void
}

let nextPackSeq = 1

/** Rebuild a lightweight Three.js-free `HytaleMeshResources` inside a Web Worker. */
export function createWorkerResources(data: SerializedHytaleResources): HytaleMeshResources {
  const { catalog, missing, cols, rows, cell, rects, rawModels, parsedModels } = data
  const spriteMap = new Map<string, AtlasSprite>(data.sprites)
  const sideMaskKeys = new Map<string, string>(data.sideMaskKeys)
  const modelCache = new Map<string, BlockyModel | null>(Object.entries(parsedModels))
  const textDecoder = new TextDecoder()

  return {
    catalog,
    getBlockDef(id: string): HytaleBlockDef | null {
      return catalog.blocks[id] ?? null
    },
    getFluidDef(id: string): HytaleFluidDef | null {
      return catalog.fluids[id] ?? null
    },
    getTextureUV(texturePath: string): UV {
      return spriteMap.get(normPath(texturePath))?.uv ?? missing.uv
    },
    getSprite(texturePath: string): AtlasSprite | null {
      return spriteMap.get(normPath(texturePath)) ?? null
    },
    getSideMaskSpriteKey(blockId: string, variantIdx: number): string | null {
      return sideMaskKeys.get(`${blockId}:${variantIdx}`) ?? null
    },
    getBlockyModel(modelPath: string): BlockyModel | null {
      const key = normPath(modelPath)
      if (!modelCache.has(key)) {
        const raw = rawModels[key]
        if (!raw) {
          modelCache.set(key, null)
        } else {
          try {
            modelCache.set(key, JSON.parse(textDecoder.decode(raw)) as BlockyModel)
          } catch {
            modelCache.set(key, null)
          }
          delete rawModels[key]
        }
      }
      return modelCache.get(key) ?? null
    },
    spriteAt(u: number, v: number): Sprite {
      const cx = Math.max(0, Math.min(cols - 1, Math.floor(u * cols)))
      const cy = Math.max(0, Math.min(rows - 1, Math.floor(v * rows)))
      const idx = cell[cy * cols + cx]
      return idx >= 0 ? rects[idx] : missing
    }
  }
}

// Temperate grass/foliage default matching tools/block_colors.py (#67b62d)
const DEFAULT_BIOME_TINT: readonly [number, number, number] = [0x67 / 255, 0xb6 / 255, 0x2d / 255]

/** Parse '#rgb' or '#rrggbb' into normalized 0..1 RGB tuple. */
export function parseHexRgb(hex: string | null | undefined): [number, number, number] | null {
  if (!hex || typeof hex !== 'string') return null
  const s = hex.trim()
  if (!s.startsWith('#')) return null
  const h = s.slice(1)
  if (h.length === 3) {
    const r = parseInt(h[0] + h[0], 16)
    const g = parseInt(h[1] + h[1], 16)
    const b = parseInt(h[2] + h[2], 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
    return [r / 255, g / 255, b / 255]
  }
  if (h.length === 6) {
    const r = parseInt(h.slice(0, 2), 16)
    const g = parseInt(h.slice(2, 4), 16)
    const b = parseInt(h.slice(4, 6), 16)
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
    return [r / 255, g / 255, b / 255]
  }
  return null
}

/** Resolve multiplicative RGB tint (0..1) for a block face ('up'|'down'|'north'|'south'|'west'|'east'|'side'). */
export function resolveFaceTint(
  def: HytaleBlockDef,
  face: string
): [number, number, number] | null {
  const isCardinalSide = face === 'north' || face === 'south' || face === 'east' || face === 'west'
  let tintList: string[] | null | undefined
  if (def.tintFaces && Object.keys(def.tintFaces).length > 0) {
    tintList =
      face === 'side'
        ? (def.tintFaces.side ??
          def.tintFaces.north ??
          def.tintFaces.south ??
          def.tintFaces.east ??
          def.tintFaces.west)
        : (def.tintFaces[face] ?? (isCardinalSide ? def.tintFaces.side : undefined))
  } else if (face === 'up' && def.tintUp) {
    tintList = def.tintUp
  } else if (def.tint) {
    tintList = def.tint
  }
  const explicit = tintList?.length ? parseHexRgb(tintList[0]) : null

  let biomePct: number | null | undefined
  if (def.biomeTintFaces && Object.keys(def.biomeTintFaces).length > 0) {
    biomePct =
      face === 'side'
        ? (def.biomeTintFaces.side ??
          def.biomeTintFaces.north ??
          def.biomeTintFaces.south ??
          def.biomeTintFaces.east ??
          def.biomeTintFaces.west)
        : (def.biomeTintFaces[face] ?? (isCardinalSide ? def.biomeTintFaces.side : undefined))
  } else if (def.biomeTint !== null && def.biomeTint !== undefined) {
    biomePct = def.biomeTint
  }

  if (explicit) {
    // Neutral gray tint paired with BiomeTint modulates the biome gradient color.
    if (
      typeof biomePct === 'number' &&
      biomePct > 0 &&
      Math.max(...explicit) - Math.min(...explicit) < 0.03
    ) {
      const w = Math.max(0, Math.min(1, biomePct / 100))
      return [
        explicit[0] * (1 - w + w * DEFAULT_BIOME_TINT[0]),
        explicit[1] * (1 - w + w * DEFAULT_BIOME_TINT[1]),
        explicit[2] * (1 - w + w * DEFAULT_BIOME_TINT[2])
      ]
    }
    return explicit
  }

  if (typeof biomePct === 'number' && biomePct > 0) {
    const w = Math.max(0, Math.min(1, biomePct / 100))
    return [
      1 - w + w * DEFAULT_BIOME_TINT[0],
      1 - w + w * DEFAULT_BIOME_TINT[1],
      1 - w + w * DEFAULT_BIOME_TINT[2]
    ]
  }
  return null
}

function normPath(path: string): string {
  const p = path.replaceAll('\\', '/').replace(/^\/+/, '')
  return p.startsWith('Common/') ? p.slice(7) : p
}

interface DecodedSprite {
  id: string
  width: number
  height: number
  rgba?: Uint8Array
  bitmap?: ImageBitmap
  isFluid?: boolean
}

function canUseBrowserImageDecoder(): boolean {
  return (
    typeof createImageBitmap === 'function' &&
    typeof Blob === 'function' &&
    (typeof OffscreenCanvas === 'function' || typeof document !== 'undefined')
  )
}

function extractBitmapRgba(img: ImageBitmap): Uint8Array {
  const w = img.width
  const h = img.height
  const canvas =
    typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h })
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
    OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(img, 0, 0)
  const d = ctx.getImageData(0, 0, w, h).data
  return new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
}

function compositeSideMask(
  side: Uint8Array,
  mask: Uint8Array,
  tint: [number, number, number]
): Uint8Array {
  const out = new Uint8Array(side)
  for (let i = 0; i < side.length; i += 4) {
    const ma = mask[i + 3] / 255
    if (ma <= 0) continue
    const inv = 1 - ma
    out[i] = Math.min(255, Math.round(side[i] * inv + mask[i] * tint[0] * ma))
    out[i + 1] = Math.min(255, Math.round(side[i + 1] * inv + mask[i + 1] * tint[1] * ma))
    out[i + 2] = Math.min(255, Math.round(side[i + 2] * inv + mask[i + 2] * tint[2] * ma))
  }
  return out
}

function collectReferencedTextures(catalog: HytaleCatalog): {
  paths: Set<string>
  fluidPaths: Set<string>
} {
  const paths = new Set<string>()
  const fluidPaths = new Set<string>()
  for (const block of Object.values(catalog.blocks)) {
    if (block.textureSideMask) paths.add(normPath(block.textureSideMask))
    for (const cmt of block.customModelTexture ?? []) {
      if (cmt.texture) paths.add(normPath(cmt.texture))
    }
    for (const tex of block.textures ?? []) {
      for (const [k, v] of Object.entries(tex)) {
        if (k !== 'weight' && typeof v === 'string' && v) paths.add(normPath(v))
      }
    }
  }
  for (const fl of Object.values(catalog.fluids)) {
    for (const tex of fl.textures ?? []) {
      for (const [k, v] of Object.entries(tex)) {
        if (k !== 'weight' && typeof v === 'string' && v) {
          const p = normPath(v)
          paths.add(p)
          fluidPaths.add(p)
        }
      }
    }
  }
  return { paths, fluidPaths }
}

function shelfPack(sprites: DecodedSprite[]): {
  width: number
  height: number
  positions: { x: number; y: number }[]
} {
  sprites.sort((a, b) => b.height - a.height || b.width - a.width || a.id.localeCompare(b.id))
  const area = sprites.reduce(
    (s, x) =>
      s +
      Math.ceil(x.width / ATLAS_CELL) * ATLAS_CELL * Math.ceil(x.height / ATLAS_CELL) * ATLAS_CELL,
    ATLAS_CELL * ATLAS_CELL
  )
  let width = 256
  while (width * width < area * 1.25 && width < 8192) width *= 2
  const maxSpriteW = sprites.reduce((m, s) => Math.max(m, s.width), ATLAS_CELL)
  while (width < maxSpriteW) width *= 2

  for (let attempt = 0; attempt < 3; attempt++) {
    const positions: { x: number; y: number }[] = []
    let x = ATLAS_CELL // (0, 0) reserved for 16x16 missing-texture checker tile
    let y = 0
    let row = ATLAS_CELL
    for (const s of sprites) {
      const aw = Math.ceil(s.width / ATLAS_CELL) * ATLAS_CELL
      const ah = Math.ceil(s.height / ATLAS_CELL) * ATLAS_CELL
      if (x + aw > width) {
        x = 0
        y += row
        row = ah
      }
      positions.push({ x, y })
      x += aw
      row = Math.max(row, ah)
    }
    let height = ATLAS_CELL
    while (height < y + row) height *= 2
    if (height <= width || width >= 8192 || attempt === 2) {
      return { width, height, positions }
    }
    width *= 2
  }
  return { width, height: ATLAS_CELL, positions: [] }
}

function blitMissingTile(atlas: Uint8Array, atlasWidth: number): void {
  for (let y = 0; y < ATLAS_CELL; y++) {
    for (let x = 0; x < ATLAS_CELL; x++) {
      const i = (y * atlasWidth + x) * 4
      const magenta = x < 8 === y < 8
      atlas[i] = magenta ? 255 : 0
      atlas[i + 1] = 0
      atlas[i + 2] = magenta ? 255 : 0
      atlas[i + 3] = 255
    }
  }
}

function blitRgba(
  dst: Uint8Array,
  dstWidth: number,
  src: Uint8Array,
  sw: number,
  sh: number,
  dx: number,
  dy: number
): void {
  for (let y = 0; y < sh; y++) {
    const srcOff = y * sw * 4
    const dstOff = ((dy + y) * dstWidth + dx) * 4
    dst.set(src.subarray(srcOff, srcOff + sw * 4), dstOff)
  }
}

/** Parse a slim Hytale render pack zip (`hypack://pack/<id>.zip`). */
export async function loadResources(zip: ArrayBuffer | Uint8Array): Promise<HytaleResources> {
  const bytes = zip instanceof Uint8Array ? zip : new Uint8Array(zip)
  const files = unzipSync(bytes, {
    filter: (f) => {
      const lower = f.name.toLowerCase()
      return (
        f.name === 'catalog.json' ||
        lower.endsWith('.blockymodel') ||
        (lower.endsWith('.png') &&
          !f.name.startsWith('TintGradients/') &&
          !f.name.startsWith('Icons/'))
      )
    }
  })

  const catBytes = files['catalog.json']
  if (!catBytes) throw new Error('Hytale render pack is missing catalog.json')

  const textDecoder = new TextDecoder()
  const catalog = JSON.parse(textDecoder.decode(catBytes)) as HytaleCatalog
  if (!catalog || typeof catalog !== 'object' || !catalog.blocks) {
    throw new Error('Hytale render pack has invalid catalog.json')
  }
  delete files['catalog.json']

  const { paths: refPaths, fluidPaths } = collectReferencedTextures(catalog)

  // Determine which PNGs are needed for TextureSideMask compositing
  const sideMaskNeedRaw = new Set<string>()
  const sideMaskJobs: {
    blockId: string
    variantIdx: number
    sidePath: string
    maskPath: string
    tint: [number, number, number]
  }[] = []
  for (const [blockId, def] of Object.entries(catalog.blocks)) {
    if (!def.textureSideMask || !def.textures?.length) continue
    const tint = resolveFaceTint(def, 'up')
    if (!tint) continue
    const maskPath = normPath(def.textureSideMask)
    for (let vIdx = 0; vIdx < def.textures.length; vIdx++) {
      const t = def.textures[vIdx]
      const rawSide = t.sides ?? t.north ?? t.south ?? t.east ?? t.west ?? t.all
      if (!rawSide) continue
      const sidePath = normPath(rawSide)
      sideMaskNeedRaw.add(sidePath)
      sideMaskNeedRaw.add(maskPath)
      sideMaskJobs.push({ blockId, variantIdx: vIdx, sidePath, maskPath, tint })
    }
  }

  const useBrowser = canUseBrowserImageDecoder()
  const sprites: DecodedSprite[] = []
  const rawRgbaByPath = new Map<string, { width: number; height: number; rgba: Uint8Array }>()

  const pngPaths = [...refPaths].filter((p) => Boolean(files[p]))
  if (useBrowser) {
    await Promise.all(
      pngPaths.map(async (path) => {
        const pngBytes = files[path]
        if (!pngBytes) return
        try {
          const bitmap = await createImageBitmap(
            new Blob([pngBytes as BlobPart], { type: 'image/png' }),
            { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }
          )
          if (sideMaskNeedRaw.has(path)) {
            rawRgbaByPath.set(path, {
              width: bitmap.width,
              height: bitmap.height,
              rgba: extractBitmapRgba(bitmap)
            })
          }
          sprites.push({
            id: path,
            width: bitmap.width,
            height: bitmap.height,
            bitmap,
            isFluid: fluidPaths.has(path)
          })
        } catch {
          // Unreadable texture falls back to missing tile
        }
      })
    )
  } else {
    for (const path of pngPaths) {
      const pngBytes = files[path]
      if (!pngBytes) continue
      try {
        const decoded = decodePng(pngBytes)
        if (sideMaskNeedRaw.has(path)) {
          rawRgbaByPath.set(path, {
            width: decoded.width,
            height: decoded.height,
            rgba: decoded.data
          })
        }
        sprites.push({
          id: path,
          width: decoded.width,
          height: decoded.height,
          rgba: decoded.data,
          isFluid: fluidPaths.has(path)
        })
      } catch {
        // Unreadable texture falls back to missing tile
      }
    }
  }

  // Release raw PNG bytes now that textures are decoded
  for (const name of Object.keys(files)) {
    if (name.toLowerCase().endsWith('.png')) delete files[name]
  }

  // Generate composited TextureSideMask sprites (e.g. Soil_Grass side + tinted grass overlay)
  const sideMaskKeys = new Map<string, string>()
  for (const job of sideMaskJobs) {
    const side = rawRgbaByPath.get(job.sidePath)
    const mask = rawRgbaByPath.get(job.maskPath)
    if (!side || !mask || side.width !== mask.width || side.height !== mask.height) continue
    const spriteKey = `__side_mask__:${job.blockId}:${job.variantIdx}`
    sideMaskKeys.set(`${job.blockId}:${job.variantIdx}`, spriteKey)
    sprites.push({
      id: spriteKey,
      width: side.width,
      height: side.height,
      rgba: compositeSideMask(side.rgba, mask.rgba, job.tint)
    })
  }
  rawRgbaByPath.clear()

  const { width: W, height: H, positions } = shelfPack(sprites)

  let basePixels: Uint8Array
  if (useBrowser) {
    const canvas =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(W, H)
        : Object.assign(document.createElement('canvas'), { width: W, height: H })
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, ATLAS_CELL, ATLAS_CELL)
    ctx.fillStyle = '#f0f'
    ctx.fillRect(0, 0, 8, 8)
    ctx.fillRect(8, 8, 8, 8)
    for (let i = 0; i < sprites.length; i++) {
      const s = sprites[i]
      const pos = positions[i]
      if (s.bitmap) {
        ctx.drawImage(s.bitmap, 0, 0, s.width, s.height, pos.x, pos.y, s.width, s.height)
        s.bitmap.close()
        s.bitmap = undefined
      } else if (s.rgba) {
        const imgData = new ImageData(new Uint8ClampedArray(s.rgba), s.width, s.height)
        ctx.putImageData(imgData, pos.x, pos.y)
        s.rgba = undefined
      }
    }
    const raw = ctx.getImageData(0, 0, W, H).data
    basePixels = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } else {
    basePixels = new Uint8Array(W * H * 4)
    blitMissingTile(basePixels, W)
    for (let i = 0; i < sprites.length; i++) {
      const s = sprites[i]
      const pos = positions[i]
      if (s.rgba) {
        blitRgba(basePixels, W, s.rgba, s.width, s.height, pos.x, pos.y)
        s.rgba = undefined
      }
    }
  }

  // Classify each sprite's alpha behavior and populate 16px cell lookup for spriteAt()
  const cols = W / ATLAS_CELL
  const rows = H / ATLAS_CELL
  const cell = new Int32Array(cols * rows).fill(-1)
  const spriteMap = new Map<string, AtlasSprite>()
  const rects: Sprite[] = []

  for (let i = 0; i < sprites.length; i++) {
    const s = sprites[i]
    const { x: px, y: py } = positions[i]
    let clear = 0
    let semi = 0
    for (let yy = py; yy < py + s.height; yy++) {
      const rowOff = yy * W
      for (let xx = px; xx < px + s.width; xx++) {
        const a = basePixels[(rowOff + xx) * 4 + 3]
        if (a === 0) clear++
        else if (a < 255) semi++
      }
    }
    const total = s.width * s.height
    const alphaKind = semi > 0.05 * total ? TRANSLUCENT : clear || semi ? CUTOUT : OPAQUE
    const kind = s.isFluid ? LIQUID : alphaKind
    const epsU = Math.min(s.width / (4 * W), 1 / (W * 256))
    const epsV = Math.min(s.height / (4 * H), 1 / (H * 256))
    const uv: UV = [
      px / W + epsU,
      py / H + epsV,
      (px + s.width) / W - epsU,
      (py + s.height) / H - epsV
    ]
    const entry: AtlasSprite = { uv, width: s.width, height: s.height, kind }
    spriteMap.set(s.id, entry)
    rects.push({ uv, kind })

    const cx0 = px / ATLAS_CELL
    const cy0 = py / ATLAS_CELL
    const cx1 = Math.ceil((px + s.width) / ATLAS_CELL)
    const cy1 = Math.ceil((py + s.height) / ATLAS_CELL)
    for (let cy = cy0; cy < cy1; cy++) {
      for (let cx = cx0; cx < cx1; cx++) {
        cell[cy * cols + cx] = i
      }
    }
  }

  const missing: Sprite = { uv: [0, 0, ATLAS_CELL / W, ATLAS_CELL / H], kind: OPAQUE }

  const texture = atlasTexture(basePixels, W, H)

  const packId = `hy-pack-${nextPackSeq++}`
  let workerSnapshot: SerializedHytaleResources | null = null
  const modelCache = new Map<string, BlockyModel | null>()

  return {
    packId,
    texture,
    catalog,
    toWorkerResources(): SerializedHytaleResources {
      if (!workerSnapshot) {
        const rawModels: Record<string, Uint8Array> = {}
        for (const [k, bytes] of Object.entries(files)) {
          if (k.toLowerCase().endsWith('.blockymodel')) rawModels[k] = bytes
        }
        const parsedModels: Record<string, BlockyModel | null> = {}
        for (const [k, v] of modelCache) parsedModels[k] = v
        workerSnapshot = {
          packId,
          catalog,
          sprites: [...spriteMap.entries()],
          sideMaskKeys: [...sideMaskKeys.entries()],
          missing,
          cols,
          rows,
          cell,
          rects,
          rawModels,
          parsedModels
        }
      }
      return workerSnapshot
    },
    getBlockDef(id: string): HytaleBlockDef | null {
      return catalog.blocks[id] ?? null
    },
    getFluidDef(id: string): HytaleFluidDef | null {
      return catalog.fluids[id] ?? null
    },
    getTextureUV(texturePath: string): UV {
      return spriteMap.get(normPath(texturePath))?.uv ?? missing.uv
    },
    getSprite(texturePath: string): AtlasSprite | null {
      return spriteMap.get(normPath(texturePath)) ?? null
    },
    getSideMaskSpriteKey(blockId: string, variantIdx: number): string | null {
      return sideMaskKeys.get(`${blockId}:${variantIdx}`) ?? null
    },
    getBlockyModel(modelPath: string): BlockyModel | null {
      const key = normPath(modelPath)
      if (!modelCache.has(key)) {
        const raw = files[key]
        if (!raw) {
          modelCache.set(key, null)
        } else {
          try {
            modelCache.set(key, JSON.parse(textDecoder.decode(raw)) as BlockyModel)
          } catch {
            modelCache.set(key, null)
          }
          delete files[key]
        }
      }
      return modelCache.get(key) ?? null
    },
    spriteAt(u: number, v: number): Sprite {
      const cx = Math.max(0, Math.min(cols - 1, Math.floor(u * cols)))
      const cy = Math.max(0, Math.min(rows - 1, Math.floor(v * rows)))
      const idx = cell[cy * cols + cx]
      return idx >= 0 ? rects[idx] : missing
    },
    dispose(): void {
      texture.dispose()
      workerSnapshot = null
      modelCache.clear()
      spriteMap.clear()
      sideMaskKeys.clear()
      for (const k of Object.keys(files)) delete files[k]
    }
  }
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
