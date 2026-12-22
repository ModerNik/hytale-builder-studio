// Pure Three.js-free Hytale chunk meshing core: runs identically on the main thread and inside Web Workers.
// Supports Cube, Model (.blockymodel), CubeWithModel, 64-state RotationTuple transforms,
// TextureSideMask composited sprites, weighted spatial-hash variants, filler skipping, and Fluids.
import { compileBlockyModel, type CompiledBlockyModel } from './blockymodel'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  createWorkerResources,
  resolveFaceTint,
  type HytaleBlockDef,
  type HytaleMeshResources,
  type HytaleTextureEntry,
  type SerializedHytaleResources,
  type UV
} from './resources'
import { isAir, type HytaleVolume, type Vec3 } from './prefab'
import { applyRotationPoint, applyRotationVec, cardinalDirIndex, rotationMatrix } from './rotations'

export const BUCKETS = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID] as const
export const CHUNK = 16
export const STRIDE = 11 // per vertex: x y z, nx ny nz, u v, r g b

// Neighbor bits, in this order: up, down, north (-z), south (+z), west (-x), east (+x)
export const DIRS = [
  ['up', 0, 1, 0],
  ['down', 0, -1, 0],
  ['north', 0, 0, -1],
  ['south', 0, 0, 1],
  ['west', -1, 0, 0],
  ['east', 1, 0, 0]
] as const

export type FaceDir = (typeof DIRS)[number][0]

// Quad vertices in BL, BR, TR, TL order (CCW from outside)
export const CUBE_FACES: Record<FaceDir, readonly number[]> = {
  up: [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0],
  down: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
  north: [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0],
  south: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  west: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0],
  east: [1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1]
}

export interface BlockInfo {
  id: string
  air: boolean
  def: HytaleBlockDef | null
  /** True only for full solid opaque cubes (used for neighbor face occlusion culling). */
  opaqueCube: boolean
  cubeWeights: number[]
  cubeTotalWeight: number
  modelWeights: number[]
  modelTotalWeight: number
}

export type Template = Float32Array[] // 4 buckets, quads of 4 vertices (STRIDE = 11)

/** Block colors by id (0..1 rgb), for the color-only fallback. */
export type BlockColorMap = Record<string, number[]>

/** One non-empty render bucket's raw interleaved vertex buffer, ready for zero-copy transfer. */
export interface BucketGeometryBuffer {
  bucket: number
  /** Interleaved float vertices (STRIDE = 11: x, y, z, nx, ny, nz, u, v, r, g, b). */
  vertices: Float32Array
  quadCount: number
  /** Tight world-space AABB [minX, minY, minZ, maxX, maxY, maxZ]. */
  bounds: [number, number, number, number, number, number]
}

/** Meshed chunk output returned from a worker or inline mesher. */
export interface ChunkMeshResult {
  chunkId: number
  buckets: BucketGeometryBuffer[]
}

/**
 * Self-contained 1-voxel-halo slice for a single 16^3 Hytale chunk.
 * Includes exact neighbor block and fluid cells along all 6 chunk faces so boundary culling is bit-exact.
 */
export interface HytaleChunkSliceInput {
  chunkId: number
  /** World-space origin of local cell (0, 0, 0) in this chunk (`[min[0]+cx, min[1]+cy, min[2]+cz]`). */
  origin: Vec3
  /** Active chunk dimensions `[w, h, d]` (each 1..16). */
  chunkSize: Vec3
  palette: string[]
  /** `(w+2) * (h+2) * (d+2)` block palette ids (0 for air / out-of-bounds). */
  blocks: Uint16Array
  /** `w * h * d` packed 6-bit rotation indices for interior cells. */
  rotations: Uint8Array
  /** `w * h * d` packed filler offsets for interior cells (0 = origin block). */
  fillers: Uint16Array
  /** Optional separate `(w+2) * (h+2) * (d+2)` neighbor culling grid (e.g. HDR emissive sub-volumes). */
  cullBlocks?: Uint16Array
  /** Optional fluid palette and `(w+2) * (h+2) * (d+2)` fluid halo grids. */
  fluidPalette?: string[]
  fluidIds?: Uint8Array
  fluidLevels?: Uint8Array
  /** Optional pre-evaluated per-palette RGB scales (e.g. HDR emissive overlays). */
  blockColorScales?: (readonly [number, number, number] | null)[]
  fluidColorScales?: (readonly [number, number, number] | null)[]
}

/** Shared quad index table builder (`[0,1,2, 0,2,3]` repeated `quadCount` times). */
export function buildQuadIndices(quadCount: number): Uint32Array {
  const index = new Uint32Array(quadCount * 6)
  for (let q = 0; q < quadCount; q++) {
    const base = q << 2
    const off = q * 6
    index[off] = base
    index[off + 1] = base + 1
    index[off + 2] = base + 2
    index[off + 3] = base
    index[off + 4] = base + 2
    index[off + 5] = base + 3
  }
  return index
}

export class VertexBuf {
  f = new Float32Array(1024)
  n = 0
  minX = Infinity
  minY = Infinity
  minZ = Infinity
  maxX = -Infinity
  maxY = -Infinity
  maxZ = -Infinity

  ensure(extra: number): void {
    if (this.n + extra > this.f.length) {
      const g = new Float32Array(Math.max(this.f.length * 2, this.n + extra))
      g.set(this.f.subarray(0, this.n))
      this.f = g
    }
  }

  push(src: Float32Array, dx: number, dy: number, dz: number): void {
    const len = src.length
    this.ensure(len)
    this.f.set(src, this.n)
    let minX = this.minX
    let minY = this.minY
    let minZ = this.minZ
    let maxX = this.maxX
    let maxY = this.maxY
    let maxZ = this.maxZ
    const end = this.n + len
    for (let i = this.n; i < end; i += STRIDE) {
      const x = (this.f[i] += dx)
      const y = (this.f[i + 1] += dy)
      const z = (this.f[i + 2] += dz)
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    this.minX = minX
    this.minY = minY
    this.minZ = minZ
    this.maxX = maxX
    this.maxY = maxY
    this.maxZ = maxZ
    this.n = end
  }

  pushQuad(
    p: readonly number[],
    nx: number,
    ny: number,
    nz: number,
    uvs: readonly number[],
    r: number,
    g: number,
    b: number,
    ox: number,
    oy: number,
    oz: number
  ): void {
    this.ensure(4 * STRIDE)
    let dst = this.n
    let minX = this.minX
    let minY = this.minY
    let minZ = this.minZ
    let maxX = this.maxX
    let maxY = this.maxY
    let maxZ = this.maxZ
    for (let k = 0; k < 4; k++) {
      const x = p[3 * k] + ox
      const y = p[3 * k + 1] + oy
      const z = p[3 * k + 2] + oz
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
      this.f[dst++] = x
      this.f[dst++] = y
      this.f[dst++] = z
      this.f[dst++] = nx
      this.f[dst++] = ny
      this.f[dst++] = nz
      this.f[dst++] = uvs[2 * k]
      this.f[dst++] = uvs[2 * k + 1]
      this.f[dst++] = r
      this.f[dst++] = g
      this.f[dst++] = b
    }
    this.minX = minX
    this.minY = minY
    this.minZ = minZ
    this.maxX = maxX
    this.maxY = maxY
    this.maxZ = maxZ
    this.n = dst
  }

  toBucketBuffer(bucket: number): BucketGeometryBuffer | null {
    if (!this.n) return null
    const vertices = this.n === this.f.length ? this.f : this.f.slice(0, this.n)
    return {
      bucket,
      vertices,
      quadCount: this.n / STRIDE / 4,
      bounds: [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ]
    }
  }
}

/** Deterministic spatial integer hash for picking weighted texture variants per world cell. */
export function hashCell(wx: number, wy: number, wz: number): number {
  let h = Math.imul(wx, 374761393) ^ Math.imul(wy, 668265263) ^ Math.imul(wz, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}

export function pickWeighted(
  weights: number[],
  total: number,
  wx: number,
  wy: number,
  wz: number
): number {
  if (weights.length <= 1 || total <= 0) return 0
  const target = (hashCell(wx, wy, wz) / 4294967296) * total
  let acc = 0
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i]
    if (target < acc) return i
  }
  return weights.length - 1
}

export function cubeFaceTexturePath(
  entry: HytaleTextureEntry | undefined,
  face: FaceDir
): string | null {
  if (!entry) return null
  switch (face) {
    case 'up':
      return entry.up ?? entry.all ?? entry.down ?? null
    case 'down':
      return entry.down ?? entry.all ?? entry.up ?? null
    case 'north':
      return entry.north ?? entry.sides ?? entry.all ?? null
    case 'south':
      return entry.south ?? entry.sides ?? entry.all ?? null
    case 'west':
      return entry.west ?? entry.sides ?? entry.all ?? null
    case 'east':
      return entry.east ?? entry.sides ?? entry.all ?? null
  }
}

export function resolveBucket(def: HytaleBlockDef, spriteKind: number): number {
  if (def.requiresAlphaBlending || spriteKind === TRANSLUCENT) return TRANSLUCENT
  if (def.opacity === 'Cutout' || spriteKind === CUTOUT) return CUTOUT
  return OPAQUE
}

export function fallbackFluidColor(name: string): [number, number, number] {
  const lower = name.toLowerCase()
  if (lower.includes('lava')) return [0.95, 0.35, 0.05]
  if (lower.includes('poison')) return [0.45, 0.78, 0.2]
  if (lower.includes('slime')) return [0.35, 0.82, 0.32]
  if (lower.includes('tar')) return [0.14, 0.12, 0.16]
  return [0.2, 0.52, 0.88]
}

export function buildHytaleBlockInfo(id: string, res: HytaleMeshResources | null): BlockInfo {
  const air = isAir(id)
  const def = !air && res ? res.getBlockDef(id) : null
  const drawType = def?.drawType ?? 'Cube'
  const opaqueCube =
    !air &&
    drawType !== 'Empty' &&
    (!def || (def.drawType === 'Cube' && def.opacity === 'Solid' && !def.requiresAlphaBlending))
  const cubeWeights = (def?.textures ?? []).map((t) =>
    typeof t.weight === 'number' && t.weight > 0 ? t.weight : 1
  )
  const modelWeights = (def?.customModelTexture ?? []).map((t) =>
    typeof t.weight === 'number' && t.weight > 0 ? t.weight : 1
  )
  return {
    id,
    air: air || drawType === 'Empty',
    def,
    opaqueCube,
    cubeWeights,
    cubeTotalWeight: cubeWeights.reduce((a, b) => a + b, 0),
    modelWeights,
    modelTotalWeight: modelWeights.reduce((a, b) => a + b, 0)
  }
}

function emitColorFallbackCube(
  buckets: number[][],
  info: BlockInfo,
  rot: number,
  mask: number,
  colors: BlockColorMap | null
): void {
  const c = colors?.[info.id] ?? [0.65, 0.65, 0.65]
  const out = buckets[OPAQUE]
  for (let i = 0; i < DIRS.length; i++) {
    const [d, dx, dy, dz] = DIRS[i]
    const [wnx, wny, wnz] = rot ? applyRotationVec(rot, dx, dy, dz) : [dx, dy, dz]
    const worldDir = rot ? cardinalDirIndex(wnx, wny, wnz) : i
    if (mask & (1 << worldDir)) continue
    const p = CUBE_FACES[d]
    for (let k = 0; k < 4; k++) {
      const [vx, vy, vz] = rot
        ? applyRotationPoint(rot, p[3 * k], p[3 * k + 1], p[3 * k + 2])
        : [p[3 * k], p[3 * k + 1], p[3 * k + 2]]
      out.push(vx, vy, vz, wnx, wny, wnz, 0, 0, c[0], c[1], c[2])
    }
  }
}

function emitTexturedCube(
  buckets: number[][],
  res: HytaleMeshResources,
  def: HytaleBlockDef,
  variantIdx: number,
  rot: number,
  mask: number
): void {
  const entry = def.textures[variantIdx] ?? def.textures[0]
  const sideMaskKey = res.getSideMaskSpriteKey(def.id, variantIdx)

  for (let i = 0; i < DIRS.length; i++) {
    const [d, dx, dy, dz] = DIRS[i]
    const [wnx, wny, wnz] = rot ? applyRotationVec(rot, dx, dy, dz) : [dx, dy, dz]
    const worldDir = rot ? cardinalDirIndex(wnx, wny, wnz) : i
    if (mask & (1 << worldDir)) continue

    const isSide = d !== 'up' && d !== 'down'
    const useSideMask = isSide && sideMaskKey !== null
    const texPath = useSideMask ? sideMaskKey : cubeFaceTexturePath(entry, d)
    const sprite = texPath ? res.getSprite(texPath) : null
    const uv = sprite ? sprite.uv : res.getTextureUV(texPath ?? '__missing__')
    const bucket = resolveBucket(def, sprite?.kind ?? OPAQUE)

    // Pre-composited TextureSideMask sprites already bake the top grass/foliage tint
    const tint = useSideMask ? null : resolveFaceTint(def, d)
    const cr = tint ? tint[0] : 1
    const cg = tint ? tint[1] : 1
    const cb = tint ? tint[2] : 1

    const [u0, v0, u1, v1] = uv
    const faceU = [u0, u1, u1, u0]
    const faceV = [v1, v1, v0, v0]
    const p = CUBE_FACES[d]
    const out = buckets[bucket]

    for (let k = 0; k < 4; k++) {
      const [vx, vy, vz] = rot
        ? applyRotationPoint(rot, p[3 * k], p[3 * k + 1], p[3 * k + 2])
        : [p[3 * k], p[3 * k + 1], p[3 * k + 2]]
      out.push(vx, vy, vz, wnx, wny, wnz, faceU[k], faceV[k], cr, cg, cb)
    }
  }
}

function emitModel(
  buckets: number[][],
  res: HytaleMeshResources,
  compiledModels: Map<string, CompiledBlockyModel | null>,
  def: HytaleBlockDef,
  modelVariantIdx: number,
  rot: number
): boolean {
  if (!def.customModel) return false
  const texEntry = def.customModelTexture[modelVariantIdx] ?? def.customModelTexture[0]
  const texPath = texEntry?.texture ?? cubeFaceTexturePath(def.textures[0], 'up')
  if (!texPath) return false
  const scale =
    typeof def.customModelScale === 'number' && def.customModelScale > 0 ? def.customModelScale : 1

  const sprite = res.getSprite(texPath)
  const atlasUV: UV = sprite ? sprite.uv : res.getTextureUV(texPath)
  const texWidth = sprite?.width ?? 32
  const texHeight = sprite?.height ?? 32
  const spriteKind = sprite?.kind ?? OPAQUE

  const cacheKey = `${def.customModel}|${texPath}|${scale}`
  let compiled = compiledModels.get(cacheKey)
  if (compiled === undefined) {
    const raw = res.getBlockyModel(def.customModel)
    compiled = raw ? compileBlockyModel(raw, { atlasUV, texWidth, texHeight, scale }) : null
    compiledModels.set(cacheKey, compiled)
  }
  if (!compiled || compiled.quadCount === 0) return false

  const bucket = resolveBucket(def, spriteKind)
  const tint = resolveFaceTint(def, 'up') ?? resolveFaceTint(def, 'side')
  const cr = tint ? tint[0] : 1
  const cg = tint ? tint[1] : 1
  const cb = tint ? tint[2] : 1

  const src = compiled.vertices
  const out = buckets[bucket]
  if (rot === 0) {
    for (let i = 0; i < src.length; i += STRIDE) {
      out.push(
        src[i],
        src[i + 1],
        src[i + 2],
        src[i + 3],
        src[i + 4],
        src[i + 5],
        src[i + 6],
        src[i + 7],
        src[i + 8] * cr,
        src[i + 9] * cg,
        src[i + 10] * cb
      )
    }
  } else {
    const m = rotationMatrix(rot)
    for (let i = 0; i < src.length; i += STRIDE) {
      const dx = src[i] - 0.5
      const dy = src[i + 1] - 0.5
      const dz = src[i + 2] - 0.5
      const nx = src[i + 3]
      const ny = src[i + 4]
      const nz = src[i + 5]
      out.push(
        m[0] * dx + m[1] * dy + m[2] * dz + 0.5,
        m[3] * dx + m[4] * dy + m[5] * dz + 0.5,
        m[6] * dx + m[7] * dy + m[8] * dz + 0.5,
        m[0] * nx + m[1] * ny + m[2] * nz,
        m[3] * nx + m[4] * ny + m[5] * nz,
        m[6] * nx + m[7] * ny + m[8] * nz,
        src[i + 6],
        src[i + 7],
        src[i + 8] * cr,
        src[i + 9] * cg,
        src[i + 10] * cb
      )
    }
  }
  return true
}

export function buildHytaleTemplate(
  info: BlockInfo,
  cubeVariant: number,
  modelVariant: number,
  rot: number,
  mask: number,
  res: HytaleMeshResources | null,
  colors: BlockColorMap | null,
  compiledModels: Map<string, CompiledBlockyModel | null>,
  colorScale?: readonly [number, number, number] | null
): Template {
  const buckets: number[][] = [[], [], [], []]
  const def = info.def

  if (!res || !def) {
    emitColorFallbackCube(buckets, info, rot, mask, colors)
  } else if (def.drawType === 'Cube') {
    emitTexturedCube(buckets, res, def, cubeVariant, rot, mask)
  } else if (def.drawType === 'Model') {
    const emitted = emitModel(buckets, res, compiledModels, def, modelVariant, rot)
    if (!emitted && def.textures.length) {
      emitTexturedCube(buckets, res, def, cubeVariant, rot, mask)
    }
  } else if (def.drawType === 'CubeWithModel') {
    emitTexturedCube(buckets, res, def, cubeVariant, rot, mask)
    emitModel(buckets, res, compiledModels, def, modelVariant, rot)
  } else if (def.drawType !== 'Empty') {
    emitColorFallbackCube(buckets, info, rot, mask, colors)
  }

  if (colorScale) {
    const [sr, sg, sb] = colorScale
    for (const arr of buckets) {
      for (let i = 8; i < arr.length; i += STRIDE) {
        arr[i] *= sr
        arr[i + 1] *= sg
        arr[i + 2] *= sb
      }
    }
  }

  return buckets.map((arr) => new Float32Array(arr))
}

/** Return the world-space center and bounding radius of chunk `id` for camera/frustum prioritization. */
export function chunkBoundsSphere(
  min: Vec3,
  size: Vec3,
  chunkId: number
): { center: Vec3; radius: number } {
  const nx = Math.ceil(size[0] / CHUNK)
  const nz = Math.ceil(size[2] / CHUNK)
  const cx = (chunkId % nx) * CHUNK
  const cz = (Math.floor(chunkId / nx) % nz) * CHUNK
  const cy = Math.floor(chunkId / nx / nz) * CHUNK
  const w = Math.min(CHUNK, size[0] - cx)
  const h = Math.min(CHUNK, size[1] - cy)
  const d = Math.min(CHUNK, size[2] - cz)
  return {
    center: [min[0] + cx + w * 0.5 - 0.5, min[1] + cy + h * 0.5 - 0.5, min[2] + cz + d * 0.5 - 0.5],
    radius: 0.5 * Math.hypot(w, h, d)
  }
}

/**
 * Extract a self-contained 1-voxel-halo slice for chunk `chunkId` of a `HytaleVolume`.
 * Returns `null` when the chunk contains neither non-filler blocks nor active fluids.
 */
export function extractHytaleChunkSlice(
  v: HytaleVolume,
  chunkId: number,
  cullData?: Uint16Array,
  blockColorScales?: (readonly [number, number, number] | null)[],
  fluidColorScales?: (readonly [number, number, number] | null)[]
): HytaleChunkSliceInput | null {
  const [sx, sy, sz] = v.size
  const nx = Math.ceil(sx / CHUNK)
  const nz = Math.ceil(sz / CHUNK)
  const cx = (chunkId % nx) * CHUNK
  const cz = (Math.floor(chunkId / nx) % nz) * CHUNK
  const cy = Math.floor(chunkId / nx / nz) * CHUNK
  const w = Math.min(CHUNK, sx - cx)
  const h = Math.min(CHUNK, sy - cy)
  const d = Math.min(CHUNK, sz - cz)
  if (w <= 0 || h <= 0 || d <= 0) return null

  const hasFluids = Boolean(v.fluidPalette && v.fluidIds && v.fluidLevels)
  const hw = w + 2
  const hh = h + 2
  const hd = d + 2
  const haloTotal = hw * hh * hd
  const innerTotal = w * h * d

  const blocks = new Uint16Array(haloTotal)
  const rotations = new Uint8Array(innerTotal)
  const fillers = new Uint16Array(innerTotal)

  let hasAnyBlock = false
  let hasAnyFluid = false
  const srcBlocks = v.blocks
  const srcRots = v.rotations
  const srcFillers = v.fillers
  const srcFluidIds = v.fluidIds
  const srcFluidLevels = v.fluidLevels

  for (let ly = 0; ly < h; ly++) {
    const syOff = (cy + ly) * sz
    const dyHalo = (ly + 1) * hd
    const dyInner = ly * d
    for (let lz = 0; lz < d; lz++) {
      const srcRow = (syOff + cz + lz) * sx + cx
      const dstHaloRow = (dyHalo + lz + 1) * hw + 1
      const dstInnerRow = (dyInner + lz) * w
      for (let lx = 0; lx < w; lx++) {
        const si = srcRow + lx
        const p = srcBlocks[si]
        if (p !== 0) {
          blocks[dstHaloRow + lx] = p
          const f = srcFillers[si]
          fillers[dstInnerRow + lx] = f
          if (f === 0) {
            hasAnyBlock = true
            rotations[dstInnerRow + lx] = srcRots[si]
          }
        }
        if (hasFluids && srcFluidIds![si] !== 0 && srcFluidLevels![si] > 0) {
          hasAnyFluid = true
        }
      }
    }
  }

  if (!hasAnyBlock && !hasAnyFluid) return null

  const yMin = cy > 0 ? -1 : 0
  const yMax = cy + h < sy ? h : h - 1
  const zMin = cz > 0 ? -1 : 0
  const zMax = cz + d < sz ? d : d - 1
  const xMin = cx > 0 ? -1 : 0
  const xMax = cx + w < sx ? w : w - 1

  const copyU16Halo = (src: Uint16Array, dst: Uint16Array, includeInterior: boolean): void => {
    if (includeInterior) {
      const count = xMax - xMin + 1
      for (let ly = yMin; ly <= yMax; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = zMin; lz <= zMax; lz++) {
          const srcRow = (syOff + cz + lz) * sx + cx + xMin
          const dstRow = (dyOff + lz + 1) * hw + 1 + xMin
          dst.set(src.subarray(srcRow, srcRow + count), dstRow)
        }
      }
      return
    }
    if (yMin === -1) {
      const syOff = (cy - 1) * sz
      for (let lz = 0; lz < d; lz++) {
        dst.set(
          src.subarray((syOff + cz + lz) * sx + cx, (syOff + cz + lz) * sx + cx + w),
          (lz + 1) * hw + 1
        )
      }
    }
    if (yMax === h) {
      const syOff = (cy + h) * sz
      const dyOff = (h + 1) * hd
      for (let lz = 0; lz < d; lz++) {
        dst.set(
          src.subarray((syOff + cz + lz) * sx + cx, (syOff + cz + lz) * sx + cx + w),
          (dyOff + lz + 1) * hw + 1
        )
      }
    }
    if (zMin === -1) {
      for (let ly = 0; ly < h; ly++) {
        const srcRow = ((cy + ly) * sz + cz - 1) * sx + cx
        dst.set(src.subarray(srcRow, srcRow + w), (ly + 1) * hd * hw + 1)
      }
    }
    if (zMax === d) {
      for (let ly = 0; ly < h; ly++) {
        const srcRow = ((cy + ly) * sz + cz + d) * sx + cx
        dst.set(src.subarray(srcRow, srcRow + w), ((ly + 1) * hd + d + 1) * hw + 1)
      }
    }
    if (xMin === -1) {
      for (let ly = 0; ly < h; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = 0; lz < d; lz++) {
          dst[(dyOff + lz + 1) * hw] = src[(syOff + cz + lz) * sx + cx - 1]
        }
      }
    }
    if (xMax === w) {
      for (let ly = 0; ly < h; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = 0; lz < d; lz++) {
          dst[(dyOff + lz + 1) * hw + w + 1] = src[(syOff + cz + lz) * sx + cx + w]
        }
      }
    }
  }

  let cullBlocks: Uint16Array | undefined
  if (cullData && cullData !== srcBlocks) {
    cullBlocks = new Uint16Array(haloTotal)
    copyU16Halo(cullData, cullBlocks, true)
  } else {
    copyU16Halo(srcBlocks, blocks, false)
  }

  let fluidIds: Uint8Array | undefined
  let fluidLevels: Uint8Array | undefined
  if (hasAnyFluid && srcFluidIds && srcFluidLevels) {
    fluidIds = new Uint8Array(haloTotal)
    fluidLevels = new Uint8Array(haloTotal)
    const count = xMax - xMin + 1
    for (let ly = yMin; ly <= yMax; ly++) {
      const syOff = (cy + ly) * sz
      const dyOff = (ly + 1) * hd
      for (let lz = zMin; lz <= zMax; lz++) {
        const srcRow = (syOff + cz + lz) * sx + cx + xMin
        const dstRow = (dyOff + lz + 1) * hw + 1 + xMin
        fluidIds.set(srcFluidIds.subarray(srcRow, srcRow + count), dstRow)
        fluidLevels.set(srcFluidLevels.subarray(srcRow, srcRow + count), dstRow)
      }
    }
  }

  return {
    chunkId,
    origin: [v.min[0] + cx, v.min[1] + cy, v.min[2] + cz],
    chunkSize: [w, h, d],
    palette: v.palette,
    blocks,
    rotations,
    fillers,
    ...(cullBlocks ? { cullBlocks } : {}),
    ...(fluidIds && fluidLevels && v.fluidPalette
      ? { fluidPalette: v.fluidPalette, fluidIds, fluidLevels }
      : {}),
    ...(blockColorScales ? { blockColorScales } : {}),
    ...(fluidColorScales ? { fluidColorScales } : {})
  }
}

interface PackCacheEntry {
  res: HytaleMeshResources | null
  infos: Map<string, BlockInfo>
  compiledModels: Map<string, CompiledBlockyModel | null>
  templates: Map<string, Template>
}

const MAX_CACHED_PACKS = 2
const MAX_CACHED_TEMPLATES = 8192

/**
 * Stateful, Three.js-free Hytale chunk meshing engine cached per worker (or inline).
 * Keeps Hytale catalogs, compiled `.blockymodel` meshes, `BlockInfo`s, and templates warm across viewports.
 */
export class HytaleChunkMesherEngine {
  private packs = new Map<string, PackCacheEntry>()

  registerPack(data: SerializedHytaleResources): void {
    if (this.packs.has(data.packId)) {
      const existing = this.packs.get(data.packId)!
      this.packs.delete(data.packId)
      this.packs.set(data.packId, existing)
      return
    }
    const res = createWorkerResources(data)
    this.packs.set(data.packId, {
      res,
      infos: new Map(),
      compiledModels: new Map(),
      templates: new Map()
    })
    while (this.packs.size > MAX_CACHED_PACKS) {
      const oldest = this.packs.keys().next().value
      if (oldest === undefined) break
      this.packs.delete(oldest)
    }
  }

  hasPack(packId: string): boolean {
    return this.packs.has(packId)
  }

  private getEntry(packId: string | null, directRes?: HytaleMeshResources | null): PackCacheEntry {
    if (packId !== null) {
      const hit = this.packs.get(packId)
      if (hit) return hit
    }
    if (directRes) {
      return { res: directRes, infos: new Map(), compiledModels: new Map(), templates: new Map() }
    }
    const fallbackKey = '__color_only__'
    let entry = this.packs.get(fallbackKey)
    if (!entry) {
      entry = { res: null, infos: new Map(), compiledModels: new Map(), templates: new Map() }
      this.packs.set(fallbackKey, entry)
    }
    return entry
  }

  meshSlice(
    slice: HytaleChunkSliceInput,
    packId: string | null,
    colors: BlockColorMap | null,
    directRes?: HytaleMeshResources | null
  ): ChunkMeshResult {
    const entry = this.getEntry(packId, directRes)
    const res = entry.res
    const hasCustomScales = Boolean(slice.blockColorScales)
    const useGlobalTemplateCache = !hasCustomScales && !(res === null && colors !== null)
    const palette = slice.palette
    const pLen = palette.length
    const pInfos: (BlockInfo | null)[] = new Array(pLen)

    const infoOf = (p: number): BlockInfo | null => {
      if (p <= 0 || p >= pLen) return null
      const cached = pInfos[p]
      if (cached !== undefined) return cached
      const id = palette[p] ?? ''
      let info = entry.infos.get(id)
      if (!info) {
        info = buildHytaleBlockInfo(id, res)
        entry.infos.set(id, info)
      }
      pInfos[p] = info
      return info
    }

    const isSolidOpaque = (q: number): boolean => {
      if (q <= 0) return false
      const b = infoOf(q)
      return Boolean(b && !b.air && b.opaqueCube)
    }

    const [w, h, d] = slice.chunkSize
    const [oxBase, oyBase, ozBase] = slice.origin
    const hw = w + 2
    const hd = d + 2
    const yStride = hd * hw
    const zStride = hw
    const blocks = slice.blocks
    const neighbors = slice.cullBlocks ?? blocks
    const rotations = slice.rotations
    const fillers = slice.fillers
    const blockColorScales = slice.blockColorScales

    const localTemplates = new Map<string, Template>()
    const bufs = [new VertexBuf(), new VertexBuf(), new VertexBuf(), new VertexBuf()]

    for (let ly = 0; ly < h; ly++) {
      const yHalo = (ly + 1) * yStride
      const yInner = ly * d
      const wy = oyBase + ly
      const oy = wy - 0.5
      for (let lz = 0; lz < d; lz++) {
        const zHalo = yHalo + (lz + 1) * zStride
        const zInner = (yInner + lz) * w
        const wz = ozBase + lz
        const oz = wz - 0.5
        for (let lx = 0; lx < w; lx++) {
          const haloIdx = zHalo + lx + 1
          const p = blocks[haloIdx]
          if (p === 0) continue
          const innerIdx = zInner + lx
          if (fillers[innerIdx] !== 0) continue
          const info = infoOf(p)
          if (!info || info.air) continue

          const rot = rotations[innerIdx] & 63
          const def = info.def
          const needsMask = !def || def.drawType === 'Cube' || def.drawType === 'CubeWithModel'
          let mask = 0
          if (needsMask) {
            if (isSolidOpaque(neighbors[haloIdx + yStride])) mask |= 1
            if (isSolidOpaque(neighbors[haloIdx - yStride])) mask |= 2
            if (isSolidOpaque(neighbors[haloIdx - zStride])) mask |= 4
            if (isSolidOpaque(neighbors[haloIdx + zStride])) mask |= 8
            if (isSolidOpaque(neighbors[haloIdx - 1])) mask |= 16
            if (isSolidOpaque(neighbors[haloIdx + 1])) mask |= 32
            if (mask === 63 && (!def || def.drawType === 'Cube')) continue
          }

          const wx = oxBase + lx
          const cv = pickWeighted(info.cubeWeights, info.cubeTotalWeight, wx, wy, wz)
          const mv = pickWeighted(info.modelWeights, info.modelTotalWeight, wx, wy, wz)

          const localKey = `${p}:${cv}:${mv}:${rot}:${mask}`
          let t = localTemplates.get(localKey)
          if (!t) {
            if (useGlobalTemplateCache) {
              const globalKey = `${info.id}:${cv}:${mv}:${rot}:${mask}`
              t = entry.templates.get(globalKey)
              if (!t) {
                t = buildHytaleTemplate(
                  info,
                  cv,
                  mv,
                  rot,
                  mask,
                  res,
                  colors,
                  entry.compiledModels,
                  null
                )
                if (entry.templates.size >= MAX_CACHED_TEMPLATES) entry.templates.clear()
                entry.templates.set(globalKey, t)
              }
            } else {
              t = buildHytaleTemplate(
                info,
                cv,
                mv,
                rot,
                mask,
                res,
                colors,
                entry.compiledModels,
                blockColorScales?.[p] ?? null
              )
            }
            localTemplates.set(localKey, t)
          }

          const ox = wx - 0.5
          if (t[0].length) bufs[0].push(t[0], ox, oy, oz)
          if (t[1].length) bufs[1].push(t[1], ox, oy, oz)
          if (t[2].length) bufs[2].push(t[2], ox, oy, oz)
          if (t[3].length) bufs[3].push(t[3], ox, oy, oz)
        }
      }
    }

    // Emit fluids using the 1-voxel fluid & solid halos for bit-exact seam culling
    const { fluidPalette, fluidIds, fluidLevels, fluidColorScales } = slice
    if (fluidPalette && fluidIds && fluidLevels) {
      const liquidBuf = bufs[LIQUID]
      const fluidAtHalo = (idx: number): number => (fluidLevels[idx] > 0 ? fluidIds[idx] : 0)

      for (let ly = 0; ly < h; ly++) {
        const yHalo = (ly + 1) * yStride
        const oy = oyBase + ly - 0.5
        for (let lz = 0; lz < d; lz++) {
          const zHalo = yHalo + (lz + 1) * zStride
          const oz = ozBase + lz - 0.5
          for (let lx = 0; lx < w; lx++) {
            const idx = zHalo + lx + 1
            const fid = fluidIds[idx]
            const level = fluidLevels[idx]
            if (!fid || !level) continue
            const fname = fluidPalette[fid]
            if (!fname || isAir(fname)) continue

            const fdef = res?.getFluidDef(fname) ?? null
            if (fdef && fdef.drawType === 'None') continue

            const sameAbove = fluidAtHalo(idx + yStride) === fid
            const maxLevel = fdef && fdef.maxLevel > 0 ? fdef.maxLevel : 8
            const frac = maxLevel <= 1 ? 1 : Math.min(1, level / maxLevel)
            const fh = sameAbove ? 1 : Math.max(0.125, frac * 0.875)

            const texPath = fdef?.textures?.[0] ? cubeFaceTexturePath(fdef.textures[0], 'up') : null
            const hasTex = Boolean(res && texPath)
            const [u0, v0, u1, v1] = hasTex ? res!.getTextureUV(texPath!) : ([0, 0, 0, 0] as UV)
            const [br, bg, bb] = hasTex ? [1, 1, 1] : fallbackFluidColor(fname)
            const fScale = fluidColorScales?.[fid] ?? null
            const r = fScale ? br * fScale[0] : br
            const g = fScale ? bg * fScale[1] : bg
            const b = fScale ? bb * fScale[2] : bb
            const vTopSide = v0 + (1 - fh) * (v1 - v0)
            const ox = oxBase + lx - 0.5

            if (!sameAbove) {
              liquidBuf.pushQuad(
                [0, fh, 1, 1, fh, 1, 1, fh, 0, 0, fh, 0],
                0,
                1,
                0,
                [u0, v1, u1, v1, u1, v0, u0, v0],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
            if (fluidAtHalo(idx - yStride) !== fid && !isSolidOpaque(neighbors[idx - yStride])) {
              liquidBuf.pushQuad(
                [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
                0,
                -1,
                0,
                [u0, v1, u1, v1, u1, v0, u0, v0],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
            if (fluidAtHalo(idx - zStride) !== fid && !isSolidOpaque(neighbors[idx - zStride])) {
              liquidBuf.pushQuad(
                [1, 0, 0, 0, 0, 0, 0, fh, 0, 1, fh, 0],
                0,
                0,
                -1,
                [u0, v1, u1, v1, u1, vTopSide, u0, vTopSide],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
            if (fluidAtHalo(idx + zStride) !== fid && !isSolidOpaque(neighbors[idx + zStride])) {
              liquidBuf.pushQuad(
                [0, 0, 1, 1, 0, 1, 1, fh, 1, 0, fh, 1],
                0,
                0,
                1,
                [u0, v1, u1, v1, u1, vTopSide, u0, vTopSide],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
            if (fluidAtHalo(idx - 1) !== fid && !isSolidOpaque(neighbors[idx - 1])) {
              liquidBuf.pushQuad(
                [0, 0, 0, 0, 0, 1, 0, fh, 1, 0, fh, 0],
                -1,
                0,
                0,
                [u0, v1, u1, v1, u1, vTopSide, u0, vTopSide],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
            if (fluidAtHalo(idx + 1) !== fid && !isSolidOpaque(neighbors[idx + 1])) {
              liquidBuf.pushQuad(
                [1, 0, 1, 1, 0, 0, 1, fh, 0, 1, fh, 1],
                1,
                0,
                0,
                [u0, v1, u1, v1, u1, vTopSide, u0, vTopSide],
                r,
                g,
                b,
                ox,
                oy,
                oz
              )
            }
          }
        }
      }
    }

    const buckets: BucketGeometryBuffer[] = []
    for (let k = 0; k < BUCKETS.length; k++) {
      const b = bufs[k].toBucketBuffer(k)
      if (b) buckets.push(b)
    }
    return { chunkId: slice.chunkId, buckets }
  }
}
