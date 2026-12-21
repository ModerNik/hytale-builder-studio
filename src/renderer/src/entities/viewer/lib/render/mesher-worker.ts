import * as THREE from 'three'
import {
  HytaleChunkMesherEngine,
  type BlockColorMap,
  type ChunkMeshResult,
  type HytaleChunkSliceInput
} from './mesher-core'
import type { ChunkMesherWorkerRequest, ChunkMesherWorkerResponse } from './chunk-mesher.worker'
import type { HytaleResources, SerializedHytaleResources } from './resources'
import type { Vec3 } from './prefab'
import { createAbortError } from './prefab-worker'

export interface MesherWorkerLike {
  onmessage: ((e: MessageEvent<ChunkMesherWorkerResponse>) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
  onmessageerror: ((e: MessageEvent) => void) | null
  postMessage(message: ChunkMesherWorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

/** Frustum + camera hint used to prioritize visible, near-camera chunks ahead of distant or off-screen ones. */
export interface ChunkPriorityHint {
  cameraPos: Vec3
  cameraDir: Vec3
  /** Six frustum planes `[nx, ny, nz, constant]` (matching Three.js `Plane.normal` + `Plane.constant`). */
  frustumPlanes?: readonly [number, number, number, number][]
  /** Base priority tier: 0 = interactive edit, 1 = active visible viewport, 2 = secondary/hidden, 3 = background. */
  tier?: number
}

export interface MeshChunkJobOptions {
  /** Priority score (lower runs sooner). Defaults to 0. */
  priority?: number
  /** Optional batch identifier for bulk reprioritization or cancellation. */
  batchId?: string
  /** Chunk center & radius (used if `reprioritizeBatch` is called while this job is still queued). */
  sphere?: { center: Vec3; radius: number }
  signal?: AbortSignal
  stale?: () => boolean
  /** Fallback slice factory used only if a brand-new worker fails to boot before its first completion. */
  fallbackSlice?: () => HytaleChunkSliceInput | null
}

export interface ChunkMesher {
  meshChunk(
    slice: HytaleChunkSliceInput,
    resources: HytaleResources | null,
    colors: BlockColorMap | null,
    opts?: MeshChunkJobOptions
  ): Promise<ChunkMeshResult>
  reprioritizeBatch(batchId: string, hint: ChunkPriorityHint): void
  cancelBatch(batchId: string): void
  /** True when this mesher can dispatch to background workers for the given resources. */
  usesWorkers?(resources: HytaleResources | null): boolean
  dispose(): void
}

export interface ChunkMesherPoolOptions {
  maxWorkers?: number
  idleTimeoutMs?: number
  createWorker?: () => MesherWorkerLike
}

export interface ChunkMesherStats {
  activeWorkers: number
  busyWorkers: number
  queued: number
  completed: number
  cancelled: number
  terminated: number
  inlineFallbacks: number
}

const DEFAULT_IDLE_TIMEOUT_MS = 30_000
const TIER_WEIGHT = 100_000
const OFF_FRUSTUM_PENALTY = 10_000

const scratchProj = new THREE.Matrix4()
const scratchFrustum = new THREE.Frustum()
const scratchDir = new THREE.Vector3()

/** Extract a lightweight plain camera/frustum hint from a Three.js camera without mutating it. */
export function extractCameraHint(
  camera: THREE.Camera | null | undefined,
  tier = 1
): ChunkPriorityHint | null {
  if (!camera) return null
  camera.updateMatrixWorld()
  camera.getWorldDirection(scratchDir)
  scratchProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  scratchFrustum.setFromProjectionMatrix(scratchProj)
  const frustumPlanes: [number, number, number, number][] = scratchFrustum.planes.map((p) => [
    p.normal.x,
    p.normal.y,
    p.normal.z,
    p.constant
  ])
  return {
    cameraPos: [camera.position.x, camera.position.y, camera.position.z],
    cameraDir: [scratchDir.x, scratchDir.y, scratchDir.z],
    frustumPlanes,
    tier
  }
}

/** Score a chunk bounding sphere against a camera/frustum hint (lower score = higher priority). */
export function computeChunkPriority(
  center: Vec3,
  radius: number,
  hint: ChunkPriorityHint | null | undefined
): number {
  if (!hint) return 0
  const [cx, cy, cz] = center
  const [px, py, pz] = hint.cameraPos
  const dx = cx - px
  const dy = cy - py
  const dz = cz - pz
  const dist = Math.hypot(dx, dy, dz)

  let inFrustum = true
  if (hint.frustumPlanes) {
    for (let i = 0; i < hint.frustumPlanes.length; i++) {
      const [nx, ny, nz, c] = hint.frustumPlanes[i]
      if (nx * cx + ny * cy + nz * cz + c < -radius) {
        inFrustum = false
        break
      }
    }
  }

  let align = 0
  if (dist > 1e-4) {
    const [fx, fy, fz] = hint.cameraDir
    align = (dx * fx + dy * fy + dz * fz) / dist
  }

  const tierBase = (hint.tier ?? 1) * TIER_WEIGHT
  const frustumPenalty = inFrustum ? 0 : OFF_FRUSTUM_PENALTY
  return tierBase + frustumPenalty + dist * (1 - 0.25 * align)
}

function defaultMaxWorkers(): number {
  const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
  return Math.max(2, Math.min(4, Math.floor(hw / 2) || 2))
}

function defaultCreateWorker(): MesherWorkerLike {
  return new Worker(new URL('./chunk-mesher.worker.ts', import.meta.url), {
    type: 'module'
  })
}

function sliceTransferList(slice: HytaleChunkSliceInput): Transferable[] {
  const seen = new Set<ArrayBufferLike>()
  const list: Transferable[] = []
  const add = (buf: ArrayBufferLike | undefined): void => {
    if (buf && !seen.has(buf)) {
      seen.add(buf)
      list.push(buf as Transferable)
    }
  }
  add(slice.blocks.buffer)
  add(slice.rotations.buffer)
  add(slice.fillers.buffer)
  add(slice.cullBlocks?.buffer)
  add(slice.fluidIds?.buffer)
  add(slice.fluidLevels?.buffer)
  return list
}

interface PendingMeshJob {
  id: number
  seq: number
  priority: number
  batchId?: string
  sphere?: { center: Vec3; radius: number }
  slice: HytaleChunkSliceInput
  resources: HytaleResources | null
  packSnapshot: SerializedHytaleResources | null
  colors: BlockColorMap | null
  signal?: AbortSignal
  stale?: () => boolean
  fallbackSlice?: () => HytaleChunkSliceInput | null
  onAbort?: () => void
  resolve: (res: ChunkMeshResult) => void
  reject: (err: Error) => void
  slot: WorkerSlot | null
}

interface WorkerSlot {
  worker: MesherWorkerLike
  active: PendingMeshJob | null
  hasCompleted: boolean
  knownPacks: Set<string>
  idleTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Process-wide bounded Web Worker pool for Hytale prefab chunk meshing across all viewports.
 * - Shares a single worker cap across single viewers, overlays, and 4-version comparison grids.
 * - Prioritizes visible / frustum / near-camera / interactive-edit chunks and supports live reprioritization.
 * - Caches serialized Hytale packs once per worker (LRU 2) and transfers chunk slices & vertex buffers zero-copy.
 * - Cancels obsolete queued & in-flight work cleanly and falls back transparently to inline meshing when workers are unavailable.
 */
export class ChunkMesherPool implements ChunkMesher {
  private readonly maxWorkers: number
  private readonly idleTimeoutMs: number
  private readonly createWorker: (() => MesherWorkerLike) | null

  private slots: WorkerSlot[] = []
  private queue: PendingMeshJob[] = []
  private queueDirty = false
  private nextId = 1
  private nextSeq = 1
  private workersDisabled = false
  private disposed = false

  private inlineEngine = new HytaleChunkMesherEngine()
  private completedCount = 0
  private cancelledCount = 0
  private terminatedCount = 0
  private inlineFallbackCount = 0

  constructor(opts: ChunkMesherPoolOptions = {}) {
    this.maxWorkers = Math.max(1, opts.maxWorkers ?? defaultMaxWorkers())
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.createWorker =
      opts.createWorker ?? (typeof Worker !== 'undefined' ? defaultCreateWorker : null)
  }

  stats(): ChunkMesherStats {
    let busyWorkers = 0
    for (const s of this.slots) {
      if (s.active) busyWorkers++
    }
    return {
      activeWorkers: this.slots.length,
      busyWorkers,
      queued: this.queue.length,
      completed: this.completedCount,
      cancelled: this.cancelledCount,
      terminated: this.terminatedCount,
      inlineFallbacks: this.inlineFallbackCount
    }
  }

  usesWorkers(resources: HytaleResources | null): boolean {
    if (this.disposed || this.workersDisabled || !this.createWorker) return false
    return resources === null || typeof resources.toWorkerResources === 'function'
  }

  meshChunk(
    slice: HytaleChunkSliceInput,
    resources: HytaleResources | null,
    colors: BlockColorMap | null,
    opts: MeshChunkJobOptions = {}
  ): Promise<ChunkMeshResult> {
    if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
      this.cancelledCount++
      return Promise.reject(createAbortError('Chunk meshing aborted'))
    }

    const packSnapshot = resources?.toWorkerResources ? resources.toWorkerResources() : null
    const canUseWorker =
      Boolean(this.createWorker) &&
      !this.workersDisabled &&
      (resources === null || packSnapshot !== null)

    if (!canUseWorker) {
      return this.meshInline(slice, resources, packSnapshot, colors, opts)
    }

    return new Promise<ChunkMeshResult>((resolve, reject) => {
      const job: PendingMeshJob = {
        id: this.nextId++,
        seq: this.nextSeq++,
        priority: opts.priority ?? 0,
        batchId: opts.batchId,
        sphere: opts.sphere,
        slice,
        resources,
        packSnapshot,
        colors,
        signal: opts.signal,
        stale: opts.stale,
        fallbackSlice: opts.fallbackSlice,
        resolve,
        reject,
        slot: null
      }

      if (opts.signal) {
        const onAbort = (): void => this.cancelJob(job)
        job.onAbort = onAbort
        opts.signal.addEventListener('abort', onAbort, { once: true })
      }

      this.queue.push(job)
      this.queueDirty = true
      this.pump()
    })
  }

  reprioritizeBatch(batchId: string, hint: ChunkPriorityHint): void {
    let changed = false
    for (let i = 0; i < this.queue.length; i++) {
      const job = this.queue[i]
      if (job.batchId !== batchId || !job.sphere) continue
      job.priority = computeChunkPriority(job.sphere.center, job.sphere.radius, hint)
      changed = true
    }
    if (changed) this.queueDirty = true
  }

  cancelBatch(batchId: string): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const job = this.queue[i]
      if (job.batchId !== batchId) continue
      this.queue.splice(i, 1)
      this.cleanupAbort(job)
      this.cancelledCount++
      job.reject(createAbortError('Chunk meshing batch cancelled'))
    }
    for (const slot of this.slots) {
      const active = slot.active
      if (active && active.batchId === batchId) {
        this.cancelJob(active)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    const queued = this.queue.splice(0, this.queue.length)
    for (const job of queued) {
      this.cleanupAbort(job)
      this.cancelledCount++
      job.reject(createAbortError('Chunk mesher pool disposed'))
    }

    const slots = this.slots.splice(0, this.slots.length)
    for (const slot of slots) {
      this.clearIdleTimer(slot)
      const active = slot.active
      slot.active = null
      this.terminateSlotWorker(slot)
      if (active) {
        active.slot = null
        this.cleanupAbort(active)
        this.cancelledCount++
        active.reject(createAbortError('Chunk mesher pool disposed'))
      }
    }
  }

  private meshInline(
    slice: HytaleChunkSliceInput,
    resources: HytaleResources | null,
    packSnapshot: SerializedHytaleResources | null,
    colors: BlockColorMap | null,
    opts: Pick<MeshChunkJobOptions, 'signal' | 'stale'>
  ): Promise<ChunkMeshResult> {
    if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
      this.cancelledCount++
      return Promise.reject(createAbortError('Chunk meshing aborted'))
    }
    this.inlineFallbackCount++
    try {
      let packId: string | null = null
      if (packSnapshot) {
        if (!this.inlineEngine.hasPack(packSnapshot.packId)) {
          this.inlineEngine.registerPack(packSnapshot)
        }
        packId = packSnapshot.packId
      }
      const result = this.inlineEngine.meshSlice(
        slice,
        packId,
        colors,
        packId === null ? resources : null
      )
      if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
        this.cancelledCount++
        return Promise.reject(createAbortError('Chunk meshing aborted'))
      }
      this.completedCount++
      return Promise.resolve(result)
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)))
    }
  }

  private cleanupAbort(job: PendingMeshJob): void {
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener('abort', job.onAbort)
      job.onAbort = undefined
    }
  }

  private clearIdleTimer(slot: WorkerSlot): void {
    if (slot.idleTimer !== null) {
      clearTimeout(slot.idleTimer)
      slot.idleTimer = null
    }
  }

  private scheduleIdleTimer(slot: WorkerSlot): void {
    this.clearIdleTimer(slot)
    if (this.idleTimeoutMs <= 0 || !Number.isFinite(this.idleTimeoutMs)) return
    const timer = setTimeout(() => {
      slot.idleTimer = null
      if (slot.active || this.disposed) return
      this.removeSlot(slot)
      this.terminateSlotWorker(slot)
    }, this.idleTimeoutMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
    slot.idleTimer = timer
  }

  private removeSlot(slot: WorkerSlot): void {
    const idx = this.slots.indexOf(slot)
    if (idx >= 0) this.slots.splice(idx, 1)
  }

  private terminateSlotWorker(slot: WorkerSlot): void {
    this.clearIdleTimer(slot)
    slot.worker.onmessage = null
    slot.worker.onerror = null
    slot.worker.onmessageerror = null
    slot.worker.terminate()
    this.terminatedCount++
  }

  private cancelJob(job: PendingMeshJob): void {
    this.cleanupAbort(job)
    const qIdx = this.queue.indexOf(job)
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1)
      this.cancelledCount++
      job.reject(createAbortError('Chunk meshing aborted'))
      return
    }
    const slot = job.slot
    if (!slot || slot.active !== job) return

    slot.active = null
    job.slot = null
    this.cancelledCount++

    try {
      slot.worker.postMessage({ type: 'cancel', id: job.id })
    } catch {
      this.removeSlot(slot)
      this.terminateSlotWorker(slot)
    }
    if (this.slots.includes(slot) && !slot.active) {
      this.scheduleIdleTimer(slot)
    }

    job.reject(createAbortError('Chunk meshing aborted'))
    this.pump()
  }

  private spawnSlot(): WorkerSlot | null {
    if (!this.createWorker || this.workersDisabled || this.disposed) return null
    let worker: MesherWorkerLike
    try {
      worker = this.createWorker()
    } catch {
      this.workersDisabled = true
      return null
    }

    const slot: WorkerSlot = {
      worker,
      active: null,
      hasCompleted: false,
      knownPacks: new Set(),
      idleTimer: null
    }

    worker.onmessage = (e: MessageEvent<ChunkMesherWorkerResponse>) => {
      const msg = e.data
      const job = slot.active
      if (!job || job.id !== msg.id) return

      slot.active = null
      job.slot = null
      slot.hasCompleted = true
      this.cleanupAbort(job)

      if (this.disposed || job.signal?.aborted || job.stale?.()) {
        this.cancelledCount++
        job.reject(createAbortError('Chunk meshing aborted'))
      } else if (msg.type === 'ok') {
        this.completedCount++
        job.resolve(msg.result)
      } else if (msg.type === 'cancelled') {
        this.cancelledCount++
        job.reject(createAbortError('Chunk meshing aborted'))
      } else {
        job.reject(new Error(msg.message || 'Chunk mesher worker error'))
      }

      if (!this.disposed && this.slots.includes(slot)) {
        if (this.queue.length > 0) this.pump()
        else this.scheduleIdleTimer(slot)
      }
    }

    const handleFailure = (message: string): void => {
      const job = slot.active
      slot.active = null
      this.removeSlot(slot)
      this.terminateSlotWorker(slot)

      if (job) {
        job.slot = null
        this.cleanupAbort(job)
        if (this.disposed || job.signal?.aborted || job.stale?.()) {
          this.cancelledCount++
          job.reject(createAbortError('Chunk meshing aborted'))
        } else if (!slot.hasCompleted) {
          this.workersDisabled = true
          const recoveredSlice =
            job.slice.blocks.byteLength > 0 ? job.slice : (job.fallbackSlice?.() ?? null)
          if (!recoveredSlice) {
            this.completedCount++
            job.resolve({ chunkId: job.slice.chunkId, buckets: [] })
          } else {
            void this.meshInline(recoveredSlice, job.resources, job.packSnapshot, job.colors, {
              signal: job.signal,
              stale: job.stale
            }).then(job.resolve, job.reject)
          }
        } else {
          job.reject(new Error(message))
        }
      }
      this.pump()
    }

    worker.onerror = (e: ErrorEvent) => {
      handleFailure(e.message || 'Chunk mesher worker failed')
    }
    worker.onmessageerror = () => {
      handleFailure('Chunk mesher worker message error')
    }

    this.slots.push(slot)
    return slot
  }

  private popHighestPriority(): PendingMeshJob | undefined {
    if (!this.queue.length) return undefined
    if (this.queueDirty && this.queue.length > 1) {
      this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
      this.queueDirty = false
    }
    return this.queue.shift()
  }

  private pump(): void {
    if (this.disposed) return

    while (this.queue.length > 0) {
      if (this.queueDirty && this.queue.length > 1) {
        this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
        this.queueDirty = false
      }
      const peek = this.queue[0]
      if (peek.signal?.aborted || peek.stale?.()) {
        this.queue.shift()
        this.cleanupAbort(peek)
        this.cancelledCount++
        peek.reject(createAbortError('Chunk meshing aborted'))
        continue
      }

      if (this.workersDisabled || !this.createWorker) {
        const next = this.popHighestPriority()!
        this.cleanupAbort(next)
        void this.meshInline(next.slice, next.resources, next.packSnapshot, next.colors, {
          signal: next.signal,
          stale: next.stale
        }).then(next.resolve, next.reject)
        continue
      }

      let slot = this.slots.find((s) => s.active === null)
      if (!slot) {
        if (this.slots.length >= this.maxWorkers) break
        slot = this.spawnSlot() ?? undefined
        if (!slot) continue
      }

      const next = this.popHighestPriority()!
      this.clearIdleTimer(slot)
      slot.active = next
      next.slot = slot

      try {
        const packId = next.packSnapshot?.packId ?? null
        if (next.packSnapshot && packId && !slot.knownPacks.has(packId)) {
          slot.worker.postMessage({
            type: 'initPack',
            packId,
            resources: next.packSnapshot
          })
          slot.knownPacks.add(packId)
          while (slot.knownPacks.size > 2) {
            const oldest = slot.knownPacks.values().next().value
            if (oldest === undefined) break
            slot.knownPacks.delete(oldest)
          }
        }
        const transfer = slot.hasCompleted ? sliceTransferList(next.slice) : undefined
        slot.worker.postMessage(
          {
            type: 'mesh',
            id: next.id,
            packId,
            colors: next.colors,
            slice: next.slice
          },
          transfer
        )
      } catch (err) {
        slot.active = null
        next.slot = null
        this.removeSlot(slot)
        this.terminateSlotWorker(slot)
        this.cleanupAbort(next)
        next.reject(err instanceof Error ? err : new Error(String(err)))
      }
    }
  }
}

let defaultPool: ChunkMesherPool | null = null

export function getDefaultChunkMesher(): ChunkMesherPool {
  if (!defaultPool) defaultPool = new ChunkMesherPool()
  return defaultPool
}

export function disposeChunkMesher(): void {
  if (!defaultPool) return
  defaultPool.dispose()
  defaultPool = null
}
