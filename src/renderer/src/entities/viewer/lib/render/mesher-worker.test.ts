import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HytaleChunkMesherEngine,
  chunkBoundsSphere,
  extractHytaleChunkSlice,
  type ChunkMeshResult
} from './mesher-core'
import {
  handleChunkMesherRequest,
  type ChunkMesherWorkerRequest,
  type ChunkMesherWorkerResponse
} from './chunk-mesher.worker'
import {
  ChunkMesherPool,
  computeChunkPriority,
  extractCameraHint,
  type MesherWorkerLike
} from './mesher-worker'
import { HytaleMesher, disposeChunkGeometry, ensureSharedQuadIndex } from './mesher'
import { createVolume, setBlock, setFluid, type HytaleVolume } from './prefab'
import { isAbortError } from './prefab-worker'
import type { HytaleResources, SerializedHytaleResources } from './resources'

function makeMultiChunkVolume(): HytaleVolume {
  // 32x16x16 = 2 adjacent chunks (chunk 0: x 0..15, chunk 1: x 16..31) with blocks + fluids crossing seam
  const v = createVolume([32, 16, 16], [-4, 10, 2], [0, 0, 0])
  for (let y = 10; y < 14; y++) {
    for (let z = 4; z < 8; z++) {
      for (let x = 10; x <= 13; x++) {
        // Local x = x - (-4) = 14..17 across x=15|16 chunk seam
        setBlock(v, x, y, z, x < 12 ? 'Rock_Stone_Brick' : 'Wood_Oak_Planks', (x + y) & 3)
      }
    }
  }
  // Adjacent water cells crossing the x=15|16 seam
  setFluid(v, 11, 10, 2, 'Fluid_Water', 8)
  setFluid(v, 12, 10, 2, 'Fluid_Water', 8)
  return v
}

function makeFakeWorker(opts?: {
  delayMs?: number
  failOnFirst?: boolean
  onRequest?: (req: ChunkMesherWorkerRequest, transfer?: Transferable[]) => void
}): MesherWorkerLike {
  const engine = new HytaleChunkMesherEngine()
  const cancelled = new Set<number>()
  const state = { maxHandledId: 0 }
  let terminated = false
  let first = true
  const timers: ReturnType<typeof setTimeout>[] = []

  const worker: MesherWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(req: ChunkMesherWorkerRequest, transfer?: Transferable[]) {
      if (terminated) return
      opts?.onRequest?.(req, transfer)
      if (opts?.failOnFirst && first && req.type === 'mesh') {
        first = false
        timers.push(
          setTimeout(() => {
            if (!terminated) worker.onerror?.({ message: 'worker script failed' } as ErrorEvent)
          }, opts?.delayMs ?? 2)
        )
        return
      }
      const run = (): void => {
        if (terminated) return
        handleChunkMesherRequest(
          req,
          engine,
          (msg) => {
            if (!terminated) {
              worker.onmessage?.({ data: msg } as MessageEvent<ChunkMesherWorkerResponse>)
            }
          },
          cancelled,
          state
        )
      }
      if (req.type === 'mesh' && (opts?.delayMs ?? 0) > 0) {
        timers.push(setTimeout(run, opts!.delayMs))
      } else {
        queueMicrotask(run)
      }
    },
    terminate() {
      terminated = true
      for (const t of timers) clearTimeout(t)
      timers.length = 0
    }
  }
  return worker
}

function makeSyntheticResources(packId: string): HytaleResources {
  const catalog = {
    schemaVersion: 1 as const,
    hytaleVersion: '0.1',
    patchline: 'release',
    blockIdVersion: 11,
    blocks: {},
    fluids: {},
    hitboxes: {}
  }
  const snapshot: SerializedHytaleResources = {
    packId,
    catalog,
    sprites: [],
    sideMaskKeys: [],
    missing: { uv: [0, 0, 1, 1], kind: 0 },
    cols: 1,
    rows: 1,
    cell: new Int32Array([-1]),
    rects: [],
    rawModels: {},
    parsedModels: {}
  }
  const tex = new THREE.Texture()
  return {
    packId,
    texture: tex,
    catalog,
    toWorkerResources: () => snapshot,
    getBlockDef: () => null,
    getFluidDef: () => null,
    getTextureUV: () => [0, 0, 1, 1],
    getSprite: () => null,
    getSideMaskSpriteKey: () => null,
    getBlockyModel: () => null,
    spriteAt: () => ({ uv: [0, 0, 1, 1], kind: 0 }),
    dispose: () => tex.dispose()
  }
}

describe('Hytale ChunkMesher worker protocol & parity', () => {
  it('matches inline meshing bit-for-bit across chunk & fluid seams and transfers vertex buffers', () => {
    const vol = makeMultiChunkVolume()
    const engine = new HytaleChunkMesherEngine()
    const workerEngine = new HytaleChunkMesherEngine()
    const cancelled = new Set<number>()

    for (const chunkId of [0, 1]) {
      const slice = extractHytaleChunkSlice(vol, chunkId)!
      expect(slice).not.toBeNull()
      const expected = engine.meshSlice(slice, null, null)

      let posted: ChunkMesherWorkerResponse | null = null
      let transferred: Transferable[] | undefined
      handleChunkMesherRequest(
        { type: 'mesh', id: chunkId + 1, packId: null, colors: null, slice },
        workerEngine,
        (msg, transfer) => {
          posted = msg
          transferred = transfer
        },
        cancelled
      )

      expect(posted).not.toBeNull()
      const response = posted as unknown as ChunkMesherWorkerResponse
      expect(response.type).toBe('ok')
      if (response.type !== 'ok') throw new Error('expected ok')
      const actual = response.result
      expect(actual.chunkId).toBe(chunkId)
      expect(actual.buckets.length).toBe(expected.buckets.length)
      expect(transferred).toEqual(actual.buckets.map((b) => b.vertices.buffer))

      for (let i = 0; i < expected.buckets.length; i++) {
        expect(actual.buckets[i].bucket).toBe(expected.buckets[i].bucket)
        expect(actual.buckets[i].quadCount).toBe(expected.buckets[i].quadCount)
        expect(actual.buckets[i].bounds).toEqual(expected.buckets[i].bounds)
        expect(actual.buckets[i].vertices).toEqual(expected.buckets[i].vertices)
      }
    }

    // 4x4x4 solid cube spanning chunk seam = 96 opaque quads;
    // 2 adjacent water cells spanning chunk seam = 10 liquid quads (internal seam culled!) -> 106 total
    const s0 = engine.meshSlice(extractHytaleChunkSlice(vol, 0)!, null, null)
    const s1 = engine.meshSlice(extractHytaleChunkSlice(vol, 1)!, null, null)
    const totalQuads =
      s0.buckets.reduce((a, b) => a + b.quadCount, 0) +
      s1.buckets.reduce((a, b) => a + b.quadCount, 0)
    expect(totalQuads).toBe(106)
  })

  it('skips completely empty chunks early in extractHytaleChunkSlice', () => {
    const vol = createVolume([32, 16, 16], [0, 0, 0], [0, 0, 0])
    setBlock(vol, 0, 0, 0, 'Rock_Stone_Brick')
    expect(extractHytaleChunkSlice(vol, 0)).not.toBeNull()
    expect(extractHytaleChunkSlice(vol, 1)).toBeNull()
  })
})

describe('Hytale ChunkMesherPool', () => {
  const pools: ChunkMesherPool[] = []
  afterEach(() => {
    while (pools.length) pools.pop()!.dispose()
  })

  it('bounds worker concurrency across 4 comparison viewports and caches packs once per worker', async () => {
    const vol = makeMultiChunkVolume()
    const res = makeSyntheticResources('hy-shared-pack-1')
    let spawned = 0
    let maxBusyObserved = 0
    let initPackCalls = 0

    const pool = new ChunkMesherPool({
      maxWorkers: 2,
      idleTimeoutMs: 0,
      createWorker: () => {
        spawned++
        return makeFakeWorker({
          delayMs: 8,
          onRequest: (req) => {
            if (req.type === 'initPack') initPackCalls++
            maxBusyObserved = Math.max(maxBusyObserved, pool.stats().busyWorkers)
          }
        })
      }
    })
    pools.push(pool)

    const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
    const groups = [0, 1, 2, 3].map(() => new THREE.Group())

    const results = await Promise.all(
      groups.map((g, i) =>
        new HytaleMesher(vol, res, null).build(g, mats, undefined, undefined, {
          pool,
          batchId: `hy-viewport-${i}`
        })
      )
    )

    expect(results).toEqual([true, true, true, true])
    expect(spawned).toBeLessThanOrEqual(2)
    expect(maxBusyObserved).toBeLessThanOrEqual(2)
    expect(initPackCalls).toBeLessThanOrEqual(spawned)
    expect(initPackCalls).toBeGreaterThanOrEqual(1)

    for (const g of groups) {
      g.traverse((o) => o instanceof THREE.Mesh && disposeChunkGeometry(o.geometry))
    }
    mats.forEach((m) => m.dispose())
    res.dispose()
  })

  it('prioritizes frustum-visible, nearer, and edit-tier chunks and honors live reprioritization', async () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500)
    cam.position.set(0, 8, 40)
    cam.lookAt(0, 8, 0)
    cam.updateMatrixWorld(true)

    const hint = extractCameraHint(cam, 1)!
    const nearInFrustum = computeChunkPriority([0, 8, 0], 8, hint)
    const farInFrustum = computeChunkPriority([0, 8, -40], 8, hint)
    const behindCamera = computeChunkPriority([0, 8, 80], 8, hint)
    const editTier = computeChunkPriority([0, 8, 80], 8, { ...hint, tier: 0 })

    expect(nearInFrustum).toBeLessThan(farInFrustum)
    expect(farInFrustum).toBeLessThan(behindCamera)
    expect(editTier).toBeLessThan(nearInFrustum)

    const order: number[] = []
    const pendingResolvers: Array<() => void> = []
    const pool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w: MesherWorkerLike = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          postMessage(req) {
            if (req.type !== 'mesh') return
            order.push(req.slice.chunkId)
            pendingResolvers.push(() => {
              const msg: ChunkMesherWorkerResponse = {
                type: 'ok',
                id: req.id,
                result: { chunkId: req.slice.chunkId, buckets: [] }
              }
              w.onmessage?.({ data: msg } as MessageEvent<ChunkMesherWorkerResponse>)
            })
          },
          terminate: vi.fn()
        }
        return w
      }
    })
    pools.push(pool)

    const vol = makeMultiChunkVolume()
    const s0 = extractHytaleChunkSlice(vol, 0)!
    const s1 = extractHytaleChunkSlice(vol, 1)!

    const p0 = pool.meshChunk({ ...s0, chunkId: 0 }, null, null, { priority: 50, batchId: 'b1' })
    const pFar = pool.meshChunk({ ...s1, chunkId: 10 }, null, null, {
      priority: 100,
      batchId: 'b1',
      sphere: { center: [100, 0, 0], radius: 8 }
    })
    const pNear = pool.meshChunk({ ...s0, chunkId: 20 }, null, null, {
      priority: 200,
      batchId: 'b1',
      sphere: { center: [0, 0, 0], radius: 8 }
    })

    pool.reprioritizeBatch('b1', {
      cameraPos: [0, 0, 5],
      cameraDir: [0, 0, -1],
      tier: 1
    })

    while (pendingResolvers.length > 0 || pool.stats().queued > 0 || pool.stats().busyWorkers > 0) {
      const next = pendingResolvers.shift()
      if (next) next()
      await Promise.resolve()
    }
    await Promise.all([p0, pFar, pNear])

    expect(order).toEqual([0, 20, 10])
  })

  it('cancels queued/in-flight jobs, falls back inline on boot failure, reclaims idle workers, and preserves shared index', async () => {
    const vol = makeMultiChunkVolume()
    const pool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeFakeWorker({ delayMs: 25 })
    })
    pools.push(pool)

    const ac = new AbortController()
    const p1 = pool.meshChunk(extractHytaleChunkSlice(vol, 0)!, null, null, {
      signal: ac.signal,
      batchId: 'cancel-me'
    })
    const p2 = pool.meshChunk(extractHytaleChunkSlice(vol, 1)!, null, null, {
      signal: ac.signal,
      batchId: 'cancel-me'
    })
    ac.abort()

    const [r1, r2] = await Promise.allSettled([p1, p2])
    expect(r1.status).toBe('rejected')
    expect(r2.status).toBe('rejected')
    expect(isAbortError((r1 as PromiseRejectedResult).reason)).toBe(true)
    expect(isAbortError((r2 as PromiseRejectedResult).reason)).toBe(true)

    const fallbackPool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeFakeWorker({ delayMs: 2, failOnFirst: true })
    })
    pools.push(fallbackPool)

    const res: ChunkMeshResult = await fallbackPool.meshChunk(
      extractHytaleChunkSlice(vol, 0)!,
      null,
      null,
      { fallbackSlice: () => extractHytaleChunkSlice(vol, 0) }
    )
    expect(res.chunkId).toBe(0)
    expect(res.buckets.length).toBeGreaterThan(0)
    expect(fallbackPool.stats().inlineFallbacks).toBe(1)

    vi.useFakeTimers()
    try {
      const terminated = vi.fn()
      const idlePool = new ChunkMesherPool({
        maxWorkers: 1,
        idleTimeoutMs: 50,
        createWorker: () => {
          const w = makeFakeWorker()
          const orig = w.terminate.bind(w)
          w.terminate = () => {
            terminated()
            orig()
          }
          return w
        }
      })
      pools.push(idlePool)
      await idlePool.meshChunk(extractHytaleChunkSlice(vol, 0)!, null, null)
      expect(idlePool.stats().activeWorkers).toBe(1)
      await vi.advanceTimersByTimeAsync(60)
      expect(terminated).toHaveBeenCalledTimes(1)
      expect(idlePool.stats().activeWorkers).toBe(0)
    } finally {
      vi.useRealTimers()
    }

    const shared = ensureSharedQuadIndex(16)
    const g1 = new THREE.BufferGeometry()
    g1.setIndex(shared)
    g1.userData.sharedIndex = true
    const g2 = new THREE.BufferGeometry()
    g2.setIndex(shared)
    g2.userData.sharedIndex = true
    disposeChunkGeometry(g1)
    expect(g1.index).toBeNull()
    expect(g2.index).toBe(shared)
    disposeChunkGeometry(g2)

    expect(chunkBoundsSphere([0, 0, 0], [32, 16, 16], 1).center).toEqual([23.5, 7.5, 7.5])
  })
})
