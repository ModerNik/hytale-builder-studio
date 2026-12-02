// HytaleVolume -> chunked BufferGeometry, one geometry per 16^3 chunk and material bucket.
// Supports Cube, Model (.blockymodel), CubeWithModel, 64-state RotationTuple transforms,
// TextureSideMask composited sprites, weighted spatial-hash variants, filler skipping, and Fluids.
import * as THREE from 'three'
import { compileBlockyModel, type CompiledBlockyModel } from './blockymodel'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  resolveFaceTint,
  type HytaleBlockDef,
  type HytaleResources,
  type HytaleTextureEntry,
  type UV
} from './resources'
import { isAir, type HytaleVolume, type Vec3 } from './prefab'
import { applyRotationPoint, applyRotationVec, cardinalDirIndex, rotationMatrix } from './rotations'

export const BUCKETS = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID]
const CHUNK = 16
const STRIDE = 11 // per vertex: x y z, nx ny nz, u v, r g b

// Neighbour bits, in this order: up, down, north (-z), south (+z), west (-x), east (+x)
const DIRS = [
  ['up', 0, 1, 0],
  ['down', 0, -1, 0],
  ['north', 0, 0, -1],
  ['south', 0, 0, 1],
  ['west', -1, 0, 0],
  ['east', 1, 0, 0]
] as const

type FaceDir = (typeof DIRS)[number][0]

// Quad vertices in BL, BR, TR, TL order (CCW from outside)
const CUBE_FACES: Record<FaceDir, readonly number[]> = {
  up: [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0],
  down: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
  north: [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0],
  south: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  west: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0],
  east: [1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1]
}

interface BlockInfo {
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

type Template = Float32Array[] // 4 buckets, quads of 4 vertices (STRIDE = 11)

/** Block colours by id (0..1 rgb), for the colour-only fallback. */
export type BlockColorMap = Record<string, number[]>

class Buf {
  f = new Float32Array(1024)
  n = 0
  ensure(extra: number): void {
    if (this.n + extra > this.f.length) {
      const g = new Float32Array(Math.max(this.f.length * 2, this.n + extra))
      g.set(this.f.subarray(0, this.n))
      this.f = g
    }
  }
  push(src: Float32Array, dx: number, dy: number, dz: number): void {
    this.ensure(src.length)
    this.f.set(src, this.n)
    for (let i = this.n; i < this.n + src.length; i += STRIDE) {
      this.f[i] += dx
      this.f[i + 1] += dy
      this.f[i + 2] += dz
    }
    this.n += src.length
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
    for (let k = 0; k < 4; k++) {
      this.f[dst++] = p[3 * k] + ox
      this.f[dst++] = p[3 * k + 1] + oy
      this.f[dst++] = p[3 * k + 2] + oz
      this.f[dst++] = nx
      this.f[dst++] = ny
      this.f[dst++] = nz
      this.f[dst++] = uvs[2 * k]
      this.f[dst++] = uvs[2 * k + 1]
      this.f[dst++] = r
      this.f[dst++] = g
      this.f[dst++] = b
    }
    this.n = dst
  }
}

function geometry(buf: Buf): THREE.BufferGeometry {
  const data = buf.f.slice(0, buf.n)
  const ib = new THREE.InterleavedBuffer(data, STRIDE)
  const quads = buf.n / STRIDE / 4
  const index = new Uint32Array(quads * 6)
  for (let q = 0; q < quads; q++) {
    const base = 4 * q
    const off = 6 * q
    index[off] = base
    index[off + 1] = base + 1
    index[off + 2] = base + 2
    index[off + 3] = base
    index[off + 4] = base + 2
    index[off + 5] = base + 3
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0))
  g.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3))
  g.setAttribute('uv', new THREE.InterleavedBufferAttribute(ib, 2, 6))
  g.setAttribute('color', new THREE.InterleavedBufferAttribute(ib, 3, 8))
  g.setIndex(new THREE.BufferAttribute(index, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/** Deterministic spatial integer hash for picking weighted texture variants per world cell. */
function hashCell(wx: number, wy: number, wz: number): number {
  let h = Math.imul(wx, 374761393) ^ Math.imul(wy, 668265263) ^ Math.imul(wz, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}

function pickWeighted(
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

function cubeFaceTexturePath(entry: HytaleTextureEntry | undefined, face: FaceDir): string | null {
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

function resolveBucket(def: HytaleBlockDef, spriteKind: number): number {
  if (def.requiresAlphaBlending || spriteKind === TRANSLUCENT) return TRANSLUCENT
  if (def.opacity === 'Cutout' || spriteKind === CUTOUT) return CUTOUT
  return OPAQUE
}

function fallbackFluidColor(name: string): [number, number, number] {
  const lower = name.toLowerCase()
  if (lower.includes('lava')) return [0.95, 0.35, 0.05]
  if (lower.includes('poison')) return [0.45, 0.78, 0.2]
  if (lower.includes('slime')) return [0.35, 0.82, 0.32]
  if (lower.includes('tar')) return [0.14, 0.12, 0.16]
  return [0.2, 0.52, 0.88]
}

/** Chunk ids (x fastest, then z, then y) whose mesh changes when any of `cells` (local coords) does:
 *  each cell's own chunk plus the adjacent chunk when the cell sits on a face, because culling crosses faces. */
export function chunksAround(size: Vec3, cells: Vec3[]): Set<number> {
  const [sx, sy, sz] = size
  const [nx, ny, nz] = size.map((n) => Math.ceil(n / CHUNK))
  const out = new Set<number>()
  const add = (cx: number, cy: number, cz: number): void => {
    if (cx >= 0 && cy >= 0 && cz >= 0 && cx < nx && cy < ny && cz < nz)
      out.add((cy * nz + cz) * nx + cx)
  }
  for (const [x, y, z] of cells) {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) continue
    const [cx, cy, cz] = [x, y, z].map((c) => Math.floor(c / CHUNK))
    add(cx, cy, cz)
    if (x % CHUNK === 0) add(cx - 1, cy, cz)
    if (x % CHUNK === CHUNK - 1) add(cx + 1, cy, cz)
    if (y % CHUNK === 0) add(cx, cy - 1, cz)
    if (y % CHUNK === CHUNK - 1) add(cx, cy + 1, cz)
    if (z % CHUNK === 0) add(cx, cy, cz - 1)
    if (z % CHUNK === CHUNK - 1) add(cx, cy, cz + 1)
  }
  return out
}

export class HytaleMesher {
  private infos: BlockInfo[] = []
  private templates = new Map<string, Template>()
  private compiledModels = new Map<string, CompiledBlockyModel | null>()
  private chunks = new Map<number, THREE.Mesh[]>()

  constructor(
    public volume: HytaleVolume,
    private res: HytaleResources | null,
    private colors: BlockColorMap | null,
    /** Optional full-grid block ids for neighbour face culling (used by partial/emissive sub-volumes). */
    private cullData?: Uint16Array,
    /** Optional per-block/fluid RGB vertex colour multiplier (used by HDR emissive overlays). */
    private colorScale?: (id: string, isFluid: boolean) => readonly [number, number, number] | null
  ) {}

  private info(p: number): BlockInfo {
    if (!this.infos[p]) {
      const id = this.volume.palette[p] ?? ''
      const air = isAir(id)
      const def = !air && this.res ? this.res.getBlockDef(id) : null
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
      this.infos[p] = {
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
    return this.infos[p]
  }

  private getCompiledModel(
    modelPath: string,
    texPath: string,
    scale: number
  ): { compiled: CompiledBlockyModel; spriteKind: number } | null {
    if (!this.res) return null
    const sprite = this.res.getSprite(texPath)
    const atlasUV: UV = sprite ? sprite.uv : this.res.getTextureUV(texPath)
    const texWidth = sprite?.width ?? 32
    const texHeight = sprite?.height ?? 32
    const spriteKind = sprite?.kind ?? OPAQUE

    const cacheKey = `${modelPath}|${texPath}|${scale}`
    let compiled = this.compiledModels.get(cacheKey)
    if (compiled === undefined) {
      const raw = this.res.getBlockyModel(modelPath)
      compiled = raw ? compileBlockyModel(raw, { atlasUV, texWidth, texHeight, scale }) : null
      this.compiledModels.set(cacheKey, compiled)
    }
    if (!compiled || compiled.quadCount === 0) return null
    return { compiled, spriteKind }
  }

  private emitColorFallbackCube(
    buckets: number[][],
    info: BlockInfo,
    rot: number,
    mask: number
  ): void {
    const c = this.colors?.[info.id] ?? [0.65, 0.65, 0.65]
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

  private emitTexturedCube(
    buckets: number[][],
    def: HytaleBlockDef,
    variantIdx: number,
    rot: number,
    mask: number
  ): void {
    const res = this.res!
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
      // BL, BR, TR, TL (flipY = false: v0 is top of image, v1 is bottom)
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

  private emitModel(
    buckets: number[][],
    def: HytaleBlockDef,
    modelVariantIdx: number,
    rot: number
  ): boolean {
    if (!this.res || !def.customModel) return false
    const texEntry = def.customModelTexture[modelVariantIdx] ?? def.customModelTexture[0]
    const texPath = texEntry?.texture ?? cubeFaceTexturePath(def.textures[0], 'up')
    if (!texPath) return false
    const scale =
      typeof def.customModelScale === 'number' && def.customModelScale > 0
        ? def.customModelScale
        : 1
    const result = this.getCompiledModel(def.customModel, texPath, scale)
    if (!result) return false

    const { compiled, spriteKind } = result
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

  private buildTemplate(
    info: BlockInfo,
    cubeVariant: number,
    modelVariant: number,
    rot: number,
    mask: number
  ): Template {
    const buckets: number[][] = [[], [], [], []]
    const def = info.def

    if (!this.res || !def) {
      this.emitColorFallbackCube(buckets, info, rot, mask)
    } else if (def.drawType === 'Cube') {
      this.emitTexturedCube(buckets, def, cubeVariant, rot, mask)
    } else if (def.drawType === 'Model') {
      const emitted = this.emitModel(buckets, def, modelVariant, rot)
      if (!emitted && def.textures.length) {
        this.emitTexturedCube(buckets, def, cubeVariant, rot, mask)
      }
    } else if (def.drawType === 'CubeWithModel') {
      this.emitTexturedCube(buckets, def, cubeVariant, rot, mask)
      this.emitModel(buckets, def, modelVariant, rot)
    } else if (def.drawType !== 'Empty') {
      this.emitColorFallbackCube(buckets, info, rot, mask)
    }

    const scale = this.colorScale?.(info.id, false)
    if (scale) {
      const [sr, sg, sb] = scale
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

  private needsCull(q: number): boolean {
    if (q <= 0) return false
    const b = this.info(q)
    return !b.air && b.opaqueCube
  }

  /** The up faces of layer `ly` (local) that a block above hid: drawn while a clip plane cuts the layers above. */
  cap(ly: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, blocks, rotations, fillers } = this.volume
    const [sx, sy, sz] = size
    if (ly < 0 || ly >= sy - 1) return []
    const bufs = [new Buf(), new Buf()]
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) {
        const idx = (ly * sz + z) * sx + x
        const p = blocks[idx]
        if (!p || fillers[idx] !== 0) continue
        const info = this.info(p)
        if (info.air || !info.opaqueCube || !this.needsCull(blocks[((ly + 1) * sz + z) * sx + x]))
          continue
        const rot = rotations[idx] & 63
        const wx = x + min[0]
        const wy = ly + min[1]
        const wz = z + min[2]
        const cv = pickWeighted(info.cubeWeights, info.cubeTotalWeight, wx, wy, wz)
        const key = `${p}:${cv}:0:${rot}:62`
        let t = this.templates.get(key)
        if (!t) this.templates.set(key, (t = this.buildTemplate(info, cv, 0, rot, 62)))
        const [ox, oy, oz] = [wx - 0.5, wy - 0.5, wz - 0.5]
        for (const k of [OPAQUE, CUTOUT]) if (t[k].length) bufs[k].push(t[k], ox, oy, oz)
      }
    return bufs.flatMap((b, k) => (b.n ? [new THREE.Mesh(geometry(b), materials[k])] : []))
  }

  /** Emit fluids in chunk `(cx..cx+CHUNK, cy..cy+CHUNK, cz..cz+CHUNK)` into `liquidBuf`. */
  private meshFluids(
    liquidBuf: Buf,
    cx: number,
    cy: number,
    cz: number,
    neighbors: Uint16Array
  ): void {
    const { size, min, fluidPalette, fluidIds, fluidLevels } = this.volume
    if (!fluidPalette || !fluidIds || !fluidLevels) return
    const [sx, sy, sz] = size

    const fluidAtLocal = (x: number, y: number, z: number): number => {
      if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return 0
      const i = (y * sz + z) * sx + x
      return fluidLevels[i] > 0 ? fluidIds[i] : 0
    }
    const solidAtLocal = (x: number, y: number, z: number): boolean => {
      if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return false
      return this.needsCull(neighbors[(y * sz + z) * sx + x])
    }

    const yEnd = Math.min(cy + CHUNK, sy)
    const zEnd = Math.min(cz + CHUNK, sz)
    const xEnd = Math.min(cx + CHUNK, sx)

    for (let y = cy; y < yEnd; y++) {
      for (let z = cz; z < zEnd; z++) {
        for (let x = cx; x < xEnd; x++) {
          const idx = (y * sz + z) * sx + x
          const fid = fluidIds[idx]
          const level = fluidLevels[idx]
          if (!fid || !level) continue
          const fname = fluidPalette[fid]
          if (!fname || isAir(fname)) continue

          const fdef = this.res?.getFluidDef(fname) ?? null
          if (fdef && fdef.drawType === 'None') continue

          const sameAbove = fluidAtLocal(x, y + 1, z) === fid
          const maxLevel = fdef && fdef.maxLevel > 0 ? fdef.maxLevel : 8
          const frac = maxLevel <= 1 ? 1 : Math.min(1, level / maxLevel)
          const h = sameAbove ? 1 : Math.max(0.125, frac * 0.875)

          const texPath = fdef?.textures?.[0] ? cubeFaceTexturePath(fdef.textures[0], 'up') : null
          const hasTex = Boolean(this.res && texPath)
          const [u0, v0, u1, v1] = hasTex ? this.res!.getTextureUV(texPath!) : ([0, 0, 0, 0] as UV)
          const [br, bg, bb] = hasTex ? [1, 1, 1] : fallbackFluidColor(fname)
          const fScale = this.colorScale?.(fname, true)
          const r = fScale ? br * fScale[0] : br
          const g = fScale ? bg * fScale[1] : bg
          const b = fScale ? bb * fScale[2] : bb
          const vTopSide = v0 + (1 - h) * (v1 - v0)

          const ox = x + min[0] - 0.5
          const oy = y + min[1] - 0.5
          const oz = z + min[2] - 0.5

          // Up face (culled only by same fluid above)
          if (!sameAbove) {
            liquidBuf.pushQuad(
              [0, h, 1, 1, h, 1, 1, h, 0, 0, h, 0],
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
          // Down face
          if (fluidAtLocal(x, y - 1, z) !== fid && !solidAtLocal(x, y - 1, z)) {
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
          // North (-Z)
          if (fluidAtLocal(x, y, z - 1) !== fid && !solidAtLocal(x, y, z - 1)) {
            liquidBuf.pushQuad(
              [1, 0, 0, 0, 0, 0, 0, h, 0, 1, h, 0],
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
          // South (+Z)
          if (fluidAtLocal(x, y, z + 1) !== fid && !solidAtLocal(x, y, z + 1)) {
            liquidBuf.pushQuad(
              [0, 0, 1, 1, 0, 1, 1, h, 1, 0, h, 1],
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
          // West (-X)
          if (fluidAtLocal(x - 1, y, z) !== fid && !solidAtLocal(x - 1, y, z)) {
            liquidBuf.pushQuad(
              [0, 0, 0, 0, 0, 1, 0, h, 1, 0, h, 0],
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
          // East (+X)
          if (fluidAtLocal(x + 1, y, z) !== fid && !solidAtLocal(x + 1, y, z)) {
            liquidBuf.pushQuad(
              [1, 0, 1, 1, 0, 0, 1, h, 0, 1, h, 1],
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

  /** One chunk's meshes, by chunk id (see chunksAround). */
  private chunk(id: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, blocks, rotations, fillers } = this.volume
    const [sx, sy, sz] = size
    const [nx, , nz] = size.map((n) => Math.ceil(n / CHUNK))
    const [cx, cz, cy] = [id % nx, Math.floor(id / nx) % nz, Math.floor(id / nx / nz)].map(
      (c) => c * CHUNK
    )
    const neighbors = this.cullData ?? blocks
    const at = (x: number, y: number, z: number): number =>
      x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz
        ? -1
        : neighbors[(y * sz + z) * sx + x]
    const bufs = BUCKETS.map(() => new Buf())

    for (let y = cy; y < Math.min(cy + CHUNK, sy); y++)
      for (let z = cz; z < Math.min(cz + CHUNK, sz); z++)
        for (let x = cx; x < Math.min(cx + CHUNK, sx); x++) {
          const idx = (y * sz + z) * sx + x
          const p = blocks[idx]
          if (!p || fillers[idx] !== 0) continue
          const info = this.info(p)
          if (info.air) continue

          const rot = rotations[idx] & 63
          const def = info.def
          const needsMask = !def || def.drawType === 'Cube' || def.drawType === 'CubeWithModel'
          let mask = 0
          if (needsMask) {
            for (let d = 0; d < DIRS.length; d++) {
              const [, dx, dy, dz] = DIRS[d]
              if (this.needsCull(at(x + dx, y + dy, z + dz))) mask |= 1 << d
            }
            if (mask === 63 && (!def || def.drawType === 'Cube')) continue
          }

          const wx = x + min[0]
          const wy = y + min[1]
          const wz = z + min[2]
          const cv = pickWeighted(info.cubeWeights, info.cubeTotalWeight, wx, wy, wz)
          const mv = pickWeighted(info.modelWeights, info.modelTotalWeight, wx, wy, wz)

          const key = `${p}:${cv}:${mv}:${rot}:${mask}`
          let t = this.templates.get(key)
          if (!t) this.templates.set(key, (t = this.buildTemplate(info, cv, mv, rot, mask)))
          const [ox, oy, oz] = [wx - 0.5, wy - 0.5, wz - 0.5]
          for (let b = 0; b < BUCKETS.length; b++) {
            if (t[b].length) bufs[b].push(t[b], ox, oy, oz)
          }
        }

    this.meshFluids(bufs[LIQUID], cx, cy, cz, neighbors)

    return bufs.flatMap((b, k) => {
      if (!b.n) return []
      const m = new THREE.Mesh(geometry(b), materials[k])
      m.castShadow = m.receiveShadow = k !== LIQUID
      m.renderOrder = k
      return [m]
    })
  }

  /** Swap a chunk's meshes in `group` for `meshes`. */
  private place(group: THREE.Group | null, id: number, meshes: THREE.Mesh[]): void {
    for (const m of this.chunks.get(id) ?? []) {
      m.removeFromParent()
      m.geometry.dispose()
    }
    this.chunks.set(id, meshes)
    if (meshes.length) group?.add(...meshes)
  }

  /** Mesh every chunk into `group` (cell centres on integer world coordinates). */
  async build(
    group: THREE.Group,
    materials: THREE.Material[],
    onProgress?: (frac: number) => void,
    stale?: () => boolean
  ): Promise<boolean> {
    const [nx, ny, nz] = this.volume.size.map((n) => Math.ceil(n / CHUNK))
    const count = nx * ny * nz
    let last = performance.now()
    for (let id = 0; id < count; id++) {
      this.place(group, id, this.chunk(id, materials))
      if (performance.now() - last > 25) {
        onProgress?.((id + 1) / count)
        await new Promise((r) => setTimeout(r))
        last = performance.now()
        if (stale?.()) return false
      }
    }
    return true
  }

  /** Re-mesh after `cells` (local coordinates) changed in the grid. */
  rebuild(group: THREE.Group, materials: THREE.Material[], cells: Vec3[]): void {
    for (const id of chunksAround(this.volume.size, cells))
      this.place(group, id, this.chunk(id, materials))
  }

  /** Swap in a resized grid with the same palette (volume `grow`); build() meshes it again. */
  reset(volume: HytaleVolume): void {
    for (const id of this.chunks.keys()) this.place(null, id, [])
    this.chunks.clear()
    this.volume = volume
  }
}
