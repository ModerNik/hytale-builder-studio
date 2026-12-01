// HytaleVolume -> chunked BufferGeometry, one geometry per 16^3 chunk and material bucket.
// Session 2 scaffold: deepslate-free colored-cube fallback preserving 16^3 chunking, neighbor culling,
// filler skipping, and incremental rebuilds. Session 5 adds full .blockymodel, RotationTuple, UV atlas, and fluids.
import * as THREE from 'three'
import { CUTOUT, LIQUID, OPAQUE, TRANSLUCENT, type HytaleResources } from './resources'
import { isAir, type HytaleVolume, type Vec3 } from './prefab'

export const BUCKETS = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID]
const CHUNK = 16
const STRIDE = 11 // per vertex: x y z, nx ny nz, u v, r g b
// neighbour bits, in this order: up, down, north (-z), south (+z), west (-x), east (+x)
const DIRS = [
  ['up', 0, 1, 0],
  ['down', 0, -1, 0],
  ['north', 0, 0, -1],
  ['south', 0, 0, 1],
  ['west', -1, 0, 0],
  ['east', 1, 0, 0]
] as const

const CUBE_FACES: Record<(typeof DIRS)[number][0], number[]> = {
  up: [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0],
  down: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
  north: [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0],
  south: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  west: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0],
  east: [1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1]
}

interface Info {
  id: string
  air: boolean
  opaque: boolean
}
type Template = Float32Array[] // per bucket, quads of 4 vertices

/** Block colours by id (0..1 rgb), for the colour-only fallback. */
export type BlockColorMap = Record<string, number[]>

class Buf {
  f = new Float32Array(1024)
  n = 0
  push(src: Float32Array, dx: number, dy: number, dz: number): void {
    if (this.n + src.length > this.f.length) {
      const g = new Float32Array(Math.max(this.f.length * 2, this.n + src.length))
      g.set(this.f.subarray(0, this.n))
      this.f = g
    }
    this.f.set(src, this.n)
    for (let i = this.n; i < this.n + src.length; i += STRIDE) {
      this.f[i] += dx
      this.f[i + 1] += dy
      this.f[i + 2] += dz
    }
    this.n += src.length
  }
}

function geometry(buf: Buf): THREE.BufferGeometry {
  const data = buf.f.slice(0, buf.n)
  const ib = new THREE.InterleavedBuffer(data, STRIDE)
  const quads = buf.n / STRIDE / 4
  const index = new Uint32Array(quads * 6)
  for (let q = 0; q < quads; q++)
    index.set(
      [0, 1, 2, 0, 2, 3].map((k) => 4 * q + k),
      6 * q
    )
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
  private infos: Info[] = []
  private templates = new Map<number, Template>()
  private chunks = new Map<number, THREE.Mesh[]>()

  constructor(
    public volume: HytaleVolume,
    private res: HytaleResources | null,
    private colors: BlockColorMap | null,
    /** Optional full-grid block ids for neighbour face culling (used by partial/emissive sub-volumes). */
    private cullData?: Uint16Array
  ) {}

  private info(p: number): Info {
    if (!this.infos[p]) {
      const id = this.volume.palette[p] ?? ''
      const air = isAir(id)
      const def = !air && this.res ? this.res.getBlockDef(id) : null
      const opaque = !air && (!def || (def.drawType === 'Cube' && def.opacity === 'Solid'))
      this.infos[p] = { id, air, opaque }
    }
    return this.infos[p]
  }

  private template(info: Info, mask: number): Template {
    const c = this.colors?.[info.id] ?? [0.65, 0.65, 0.65]
    const out: number[] = []
    DIRS.forEach(([d, dx, dy, dz], i) => {
      if (mask & (1 << i)) return
      const p = CUBE_FACES[d]
      for (let k = 0; k < 4; k++)
        out.push(p[3 * k], p[3 * k + 1], p[3 * k + 2], dx, dy, dz, 0, 0, c[0], c[1], c[2])
    })
    return [new Float32Array(out), new Float32Array(), new Float32Array(), new Float32Array()]
  }

  private needsCull(q: number): boolean {
    if (q <= 0) return false
    const b = this.info(q)
    return !b.air && b.opaque
  }

  /** The up faces of layer `ly` (local) that a block above hid: drawn while a clip plane cuts the layers above. */
  cap(ly: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, blocks, fillers } = this.volume
    const [sx, sy, sz] = size
    if (ly < 0 || ly >= sy - 1) return []
    const bufs = [new Buf(), new Buf()]
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) {
        const idx = (ly * sz + z) * sx + x
        const p = blocks[idx]
        if (!p || fillers[idx] !== 0) continue
        const info = this.info(p)
        if (info.air || !this.needsCull(blocks[((ly + 1) * sz + z) * sx + x])) continue
        const key = p * 64 + 62 // every side culled but up
        let t = this.templates.get(key)
        if (!t) this.templates.set(key, (t = this.template(info, 62)))
        const [ox, oy, oz] = [x + min[0] - 0.5, ly + min[1] - 0.5, z + min[2] - 0.5]
        for (const k of [OPAQUE, CUTOUT]) if (t[k].length) bufs[k].push(t[k], ox, oy, oz)
      }
    return bufs.flatMap((b, k) => (b.n ? [new THREE.Mesh(geometry(b), materials[k])] : []))
  }

  /** One chunk's meshes, by chunk id (see chunksAround). */
  private chunk(id: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, blocks, fillers } = this.volume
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
          let mask = 0
          DIRS.forEach(([, dx, dy, dz], d) => {
            if (this.needsCull(at(x + dx, y + dy, z + dz))) mask |= 1 << d
          })
          const key = p * 64 + mask
          let t = this.templates.get(key)
          if (!t) this.templates.set(key, (t = this.template(info, mask)))
          const [ox, oy, oz] = [x + min[0] - 0.5, y + min[1] - 0.5, z + min[2] - 0.5]
          t.forEach((a, b) => a.length && bufs[b].push(a, ox, oy, oz))
        }
    return bufs.flatMap((b, k) => {
      if (!b.n) return []
      const m = new THREE.Mesh(geometry(b), materials[k])
      m.castShadow = m.receiveShadow = true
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
