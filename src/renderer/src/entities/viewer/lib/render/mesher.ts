// HytaleVolume -> chunked BufferGeometry, one geometry per 16^3 chunk and material bucket.
// Supports Cube, Model (.blockymodel), CubeWithModel, 64-state RotationTuple transforms,
// TextureSideMask composited sprites, weighted spatial-hash variants, filler skipping, and Fluids.
import * as THREE from 'three'
import type { CompiledBlockyModel } from './blockymodel'
import {
  BUCKETS,
  CHUNK,
  HytaleChunkMesherEngine,
  STRIDE,
  VertexBuf,
  buildHytaleBlockInfo,
  buildHytaleTemplate,
  buildQuadIndices,
  chunkBoundsSphere,
  extractHytaleChunkSlice,
  pickWeighted,
  type BlockColorMap,
  type BlockInfo,
  type BucketGeometryBuffer,
  type ChunkMeshResult,
  type Template
} from './mesher-core'
import {
  computeChunkPriority,
  extractCameraHint,
  getDefaultChunkMesher,
  type ChunkMesher,
  type ChunkPriorityHint
} from './mesher-worker'
import { CUTOUT, LIQUID, OPAQUE, type HytaleResources } from './resources'
import type { HytaleVolume, Vec3 } from './prefab'
import { isAbortError } from './prefab-worker'

export { BUCKETS, type BlockColorMap }

const INITIAL_SHARED_QUADS = 32768
let sharedQuadIndex: THREE.BufferAttribute | null = null
let sharedQuadIndexCapacity = 0

/** Return a shared GPU quad index BufferAttribute covering at least `quadCount` quads. */
export function ensureSharedQuadIndex(quadCount: number): THREE.BufferAttribute {
  if (sharedQuadIndex && quadCount <= sharedQuadIndexCapacity) {
    return sharedQuadIndex
  }
  const nextQuads = Math.max(quadCount, sharedQuadIndexCapacity * 2, INITIAL_SHARED_QUADS)
  sharedQuadIndex = new THREE.BufferAttribute(buildQuadIndices(nextQuads), 1)
  sharedQuadIndexCapacity = nextQuads
  return sharedQuadIndex
}

/** Dispose a BufferGeometry while detaching any shared quad index so it is never freed from WebGL. */
export function disposeChunkGeometry(geo: THREE.BufferGeometry): void {
  if (geo.userData?.sharedIndex) geo.setIndex(null)
  geo.dispose()
}

/** Build a Three.js BufferGeometry directly from a worker/inline `BucketGeometryBuffer` (zero vertex copy). */
export function buildChunkGeometry(buf: BucketGeometryBuffer): THREE.BufferGeometry {
  const ib = new THREE.InterleavedBuffer(buf.vertices, STRIDE)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0))
  g.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3))
  g.setAttribute('uv', new THREE.InterleavedBufferAttribute(ib, 2, 6))
  g.setAttribute('color', new THREE.InterleavedBufferAttribute(ib, 3, 8))
  g.setIndex(ensureSharedQuadIndex(buf.quadCount))
  g.setDrawRange(0, buf.quadCount * 6)
  g.userData.sharedIndex = true
  const [minX, minY, minZ, maxX, maxY, maxZ] = buf.bounds
  g.boundingBox = new THREE.Box3(
    new THREE.Vector3(minX, minY, minZ),
    new THREE.Vector3(maxX, maxY, maxZ)
  )
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere())
  return g
}

export function buildChunkMeshes(
  result: ChunkMeshResult,
  materials: THREE.Material[]
): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  for (let i = 0; i < result.buckets.length; i++) {
    const b = result.buckets[i]
    if (!b.quadCount || !b.vertices.length) continue
    const m = new THREE.Mesh(buildChunkGeometry(b), materials[b.bucket])
    m.castShadow = m.receiveShadow = b.bucket !== LIQUID
    m.renderOrder = b.bucket
    meshes.push(m)
  }
  return meshes
}

export interface MesherBuildOptions {
  signal?: AbortSignal
  camera?: THREE.Camera | null
  priorityHint?: ChunkPriorityHint | null
  tier?: number
  pool?: ChunkMesher
  batchId?: string
  /** Optional frame-budgeted GPU mount scheduler (provided by Renderer). */
  enqueueMount?: (priority: number, mount: () => void, isStale: () => boolean) => Promise<void>
  /** Optional hook called immediately after a chunk's meshes are mounted into `group`. */
  onChunkMounted?: (meshes: THREE.Mesh[]) => void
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
  private chunkGen = new Map<number, number>()
  private inlineEngine = new HytaleChunkMesherEngine()
  private nextGen = 1
  private activeBatchId: string | null = null
  private activeHint: ChunkPriorityHint | null = null
  private activeHintVersion = 0

  constructor(
    public volume: HytaleVolume,
    private res: HytaleResources | null,
    private colors: BlockColorMap | null,
    /** Optional full-grid block ids for neighbor face culling (used by partial/emissive sub-volumes). */
    private cullData?: Uint16Array,
    /** Optional per-block/fluid RGB vertex color multiplier (used by HDR emissive overlays). */
    private colorScale?: (id: string, isFluid: boolean) => readonly [number, number, number] | null
  ) {}

  get currentBatchId(): string | null {
    return this.activeBatchId
  }

  /** Update camera/frustum priority hint while a background build is in flight. */
  reprioritize(hint: ChunkPriorityHint, pool?: ChunkMesher): void {
    this.activeHint = hint
    this.activeHintVersion++
    if (this.activeBatchId) {
      ;(pool ?? getDefaultChunkMesher()).reprioritizeBatch(this.activeBatchId, hint)
    }
  }

  private bumpChunkGen(id: number): number {
    const g = this.nextGen++
    this.chunkGen.set(id, g)
    return g
  }

  private info(p: number): BlockInfo {
    if (!this.infos[p]) {
      const id = this.volume.palette[p] ?? ''
      this.infos[p] = buildHytaleBlockInfo(id, this.res)
    }
    return this.infos[p]
  }

  private needsCull(q: number): boolean {
    if (q <= 0) return false
    const b = this.info(q)
    return !b.air && b.opaqueCube
  }

  private evaluateColorScales(): {
    blockScales?: (readonly [number, number, number] | null)[]
    fluidScales?: (readonly [number, number, number] | null)[]
  } {
    if (!this.colorScale) return {}
    const blockScales = this.volume.palette.map((id) => this.colorScale!(id, false))
    const fluidScales = this.volume.fluidPalette
      ? this.volume.fluidPalette.map((id) => this.colorScale!(id, true))
      : undefined
    return {
      blockScales,
      ...(fluidScales ? { fluidScales } : {})
    }
  }

  /** The up faces of layer `ly` (local) that a block above hid: drawn while a clip plane cuts the layers above. */
  cap(ly: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, blocks, rotations, fillers } = this.volume
    const [sx, sy, sz] = size
    if (ly < 0 || ly >= sy - 1) return []
    const bufs = [new VertexBuf(), new VertexBuf()]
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
        if (!t) {
          t = buildHytaleTemplate(
            info,
            cv,
            0,
            rot,
            62,
            this.res,
            this.colors,
            this.compiledModels,
            this.colorScale?.(info.id, false) ?? null
          )
          this.templates.set(key, t)
        }
        const ox = wx - 0.5
        const oy = wy - 0.5
        const oz = wz - 0.5
        if (t[OPAQUE].length) bufs[OPAQUE].push(t[OPAQUE], ox, oy, oz)
        if (t[CUTOUT].length) bufs[CUTOUT].push(t[CUTOUT], ox, oy, oz)
      }
    const meshes: THREE.Mesh[] = []
    for (const k of [OPAQUE, CUTOUT]) {
      const bucket = bufs[k].toBucketBuffer(k)
      if (bucket) meshes.push(new THREE.Mesh(buildChunkGeometry(bucket), materials[k]))
    }
    return meshes
  }

  private meshChunkInline(
    id: number,
    blockScales?: (readonly [number, number, number] | null)[],
    fluidScales?: (readonly [number, number, number] | null)[]
  ): ChunkMeshResult {
    const slice = extractHytaleChunkSlice(this.volume, id, this.cullData, blockScales, fluidScales)
    if (!slice) return { chunkId: id, buckets: [] }
    return this.inlineEngine.meshSlice(slice, null, this.colors, this.res)
  }

  /** Swap a chunk's meshes in `group` for `meshes`. */
  private place(group: THREE.Group | null, id: number, meshes: THREE.Mesh[]): void {
    for (const m of this.chunks.get(id) ?? []) {
      m.removeFromParent()
      disposeChunkGeometry(m.geometry)
    }
    this.chunks.set(id, meshes)
    if (meshes.length) group?.add(...meshes)
  }

  private async meshChunkIds(
    group: THREE.Group,
    materials: THREE.Material[],
    chunkIds: number[],
    onProgress?: (frac: number) => void,
    stale?: () => boolean,
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const total = chunkIds.length
    if (total === 0) {
      onProgress?.(1)
      return true
    }

    const signal = opts?.signal
    const isStale = (): boolean => Boolean(stale?.() || signal?.aborted)
    if (isStale()) return false

    const pool = opts?.pool ?? getDefaultChunkMesher()
    const canUsePool = this.res === null || typeof this.res.toWorkerResources === 'function'
    const workerBacked = canUsePool && (pool.usesWorkers ? pool.usesWorkers(this.res) : true)
    const initialHint = opts?.priorityHint ?? extractCameraHint(opts?.camera, opts?.tier ?? 1)
    const batchId = opts?.batchId ?? `hy-mesh-${this.nextGen++}`
    this.activeBatchId = batchId
    this.activeHint = initialHint
    let seenHintVersion = this.activeHintVersion

    const { blockScales, fluidScales } = this.evaluateColorScales()

    const queue: {
      id: number
      gen: number
      priority: number
      sphere: { center: Vec3; radius: number }
    }[] = new Array(total)
    for (let i = 0; i < total; i++) {
      const id = chunkIds[i]
      const gen = this.bumpChunkGen(id)
      const sphere = chunkBoundsSphere(this.volume.min, this.volume.size, id)
      const priority = computeChunkPriority(sphere.center, sphere.radius, initialHint)
      queue[i] = { id, gen, priority, sphere }
    }
    queue.sort((a, b) => a.priority - b.priority || a.id - b.id)

    let completed = 0
    let lastProgressAt = performance.now()
    const reportProgress = (): void => {
      const now = performance.now()
      if (completed === total || now - lastProgressAt >= 25) {
        lastProgressAt = now
        onProgress?.(completed / total)
      }
    }

    const mountResult = async (
      id: number,
      gen: number,
      priority: number,
      result: ChunkMeshResult
    ): Promise<void> => {
      const mountNow = (): void => {
        if (isStale() || this.chunkGen.get(id) !== gen) return
        const meshes = buildChunkMeshes(result, materials)
        this.place(group, id, meshes)
        if (meshes.length) opts?.onChunkMounted?.(meshes)
      }
      if (opts?.enqueueMount) {
        await opts.enqueueMount(
          priority,
          mountNow,
          () => isStale() || this.chunkGen.get(id) !== gen
        )
      } else {
        mountNow()
      }
    }

    if (!workerBacked) {
      let lastYield = performance.now()
      for (let i = 0; i < queue.length; i++) {
        if (isStale()) return false
        const t = queue[i]
        const slice = extractHytaleChunkSlice(
          this.volume,
          t.id,
          this.cullData,
          blockScales,
          fluidScales
        )
        if (!slice) {
          this.place(group, t.id, [])
        } else {
          const result = this.inlineEngine.meshSlice(slice, null, this.colors, this.res)
          await mountResult(t.id, t.gen, t.priority, result)
        }
        completed++
        if (performance.now() - lastYield > 20) {
          onProgress?.(completed / total)
          await new Promise((r) => setTimeout(r))
          lastYield = performance.now()
          if (isStale()) return false
        }
      }
      onProgress?.(1)
      return !isStale()
    }

    let cursor = 0
    const takeNext = (): (typeof queue)[number] | null => {
      if (cursor >= queue.length) return null
      if (seenHintVersion !== this.activeHintVersion && this.activeHint) {
        seenHintVersion = this.activeHintVersion
        const remaining = queue.slice(cursor)
        for (let i = 0; i < remaining.length; i++) {
          const item = remaining[i]
          item.priority = computeChunkPriority(
            item.sphere.center,
            item.sphere.radius,
            this.activeHint
          )
        }
        remaining.sort((a, b) => a.priority - b.priority || a.id - b.id)
        for (let i = 0; i < remaining.length; i++) queue[cursor + i] = remaining[i]
      }
      return queue[cursor++]
    }

    const windowSize = Math.min(total, 8)
    const runFeeder = async (): Promise<void> => {
      while (!isStale()) {
        const t = takeNext()
        if (!t) return
        const slice = extractHytaleChunkSlice(
          this.volume,
          t.id,
          this.cullData,
          blockScales,
          fluidScales
        )
        if (!slice) {
          if (!isStale() && this.chunkGen.get(t.id) === t.gen) {
            this.place(group, t.id, [])
          }
          completed++
          reportProgress()
          continue
        }
        const result = await pool.meshChunk(slice, this.res, this.colors, {
          priority: t.priority,
          batchId,
          sphere: t.sphere,
          signal,
          stale: () => isStale() || this.chunkGen.get(t.id) !== t.gen,
          fallbackSlice: () =>
            extractHytaleChunkSlice(this.volume, t.id, this.cullData, blockScales, fluidScales)
        })
        if (isStale() || this.chunkGen.get(t.id) !== t.gen) return
        await mountResult(t.id, t.gen, t.priority, result)
        completed++
        reportProgress()
      }
    }

    try {
      await Promise.all(Array.from({ length: windowSize }, () => runFeeder()))
      return !isStale()
    } catch (err) {
      if (isStale() || isAbortError(err)) {
        pool.cancelBatch(batchId)
        return false
      }
      throw err
    } finally {
      if (this.activeBatchId === batchId) this.activeBatchId = null
    }
  }

  /** Mesh every chunk into `group` (cell centers on integer world coordinates). */
  async build(
    group: THREE.Group,
    materials: THREE.Material[],
    onProgress?: (frac: number) => void,
    stale?: () => boolean,
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const [nx, ny, nz] = this.volume.size.map((n) => Math.ceil(n / CHUNK))
    const count = nx * ny * nz
    const ids = new Array<number>(count)
    for (let id = 0; id < count; id++) ids[id] = id
    return this.meshChunkIds(group, materials, ids, onProgress, stale, opts)
  }

  /** Re-mesh after `cells` (local coordinates) changed in the grid (synchronous path for icons & sync callers). */
  rebuild(group: THREE.Group, materials: THREE.Material[], cells: Vec3[]): void {
    const { blockScales, fluidScales } = this.evaluateColorScales()
    for (const id of chunksAround(this.volume.size, cells)) {
      this.bumpChunkGen(id)
      this.place(
        group,
        id,
        buildChunkMeshes(this.meshChunkInline(id, blockScales, fluidScales), materials)
      )
    }
  }

  /** Re-mesh chunks touched by `cells` asynchronously with highest priority (tier 0) via the worker pool. */
  async rebuildAsync(
    group: THREE.Group,
    materials: THREE.Material[],
    cells: Vec3[],
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const ids = [...chunksAround(this.volume.size, cells)]
    if (!ids.length) return true
    return this.meshChunkIds(group, materials, ids, undefined, undefined, {
      tier: 0,
      ...opts
    })
  }

  /** Swap in a resized grid with the same palette (volume `grow`); build() meshes it again. */
  reset(volume: HytaleVolume): void {
    for (const id of this.chunks.keys()) {
      this.bumpChunkGen(id)
      this.place(null, id, [])
    }
    this.chunks.clear()
    this.volume = volume
  }
}
