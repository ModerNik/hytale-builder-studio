import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  encodeHiresChunk,
  encodeLowresTile,
  LOWRES_CELLS,
  LOWRES_GRID,
  LOWRES_STEP,
  NO_HEIGHT
} from '@shared/world-tiles'
import type { StreamStats, WorldDataSource } from '../model/types'
import {
  meshHires,
  meshLowres,
  type LowresLod,
  type WorkerErrorResult
} from './world-mesher.worker'
import { lowresLodFor, lowresRadiusFor, WorldStreamer, type WorkerLike } from './WorldStreamer'

function makeFakeWorker(mode: 'ok' | 'error-reply' | 'worker-crash' = 'ok'): WorkerLike {
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg: unknown) {
      const m = msg as { type: string; id?: number; buffer?: ArrayBuffer; lod?: LowresLod }
      if (m.type === 'init') return
      queueMicrotask(() => {
        if (mode === 'worker-crash') {
          worker.onerror?.({ message: 'worker crashed' } as ErrorEvent)
          return
        }
        if (mode === 'error-reply') {
          const err: WorkerErrorResult = {
            type: 'error',
            id: m.id!,
            message: 'corrupt tile'
          }
          worker.onmessage?.({ data: err } as MessageEvent)
          return
        }
        if (m.type === 'lowres' && m.buffer) {
          const res = meshLowres(m.id!, m.buffer, m.lod ?? 0)
          worker.onmessage?.({ data: res } as MessageEvent)
        } else if (m.type === 'hires' && m.buffer) {
          const res = meshHires(m.id!, m.buffer)
          worker.onmessage?.({ data: res } as MessageEvent)
        }
      })
    },
    terminate() {
      // noop
    }
  }
  return worker
}

function makeLowresBuffer(rx = 0, rz = 0): ArrayBuffer {
  const surfaceY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
  const oceanFloorY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
  const topBlock = new Uint16Array(LOWRES_CELLS)
  const flags = new Uint8Array(LOWRES_CELLS)
  surfaceY[0] = 64
  oceanFloorY[0] = 64
  topBlock[0] = 1
  const encoded = encodeLowresTile({
    rx,
    rz,
    step: LOWRES_STEP,
    grid: LOWRES_GRID,
    palette: ['Empty', 'Rock_Stone'],
    surfaceY,
    oceanFloorY,
    topBlock,
    flags
  })
  return new Uint8Array(encoded).buffer
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('WorldStreamer resilience and stats deduplication', () => {
  it('records fetch failures without retrying in a loop and surfaces the error', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const statsHistory: StreamStats[] = []
    const fetchLowres = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const source: WorldDataSource = {
      key: 'worldA::overworld',
      dimension: 'overworld',
      regions: [[0, 0]],
      fetchLowres,
      fetchHires: vi.fn().mockResolvedValue(null)
    }

    const streamer = new WorldStreamer(
      () => {},
      (s) => statsHistory.push(s),
      {
        createWorker: () => makeFakeWorker('ok'),
        workerCount: 1,
        loadColors: async () => ({})
      }
    )

    streamer.setSource(source)
    streamer.update(64, 64, 500, '3d')
    await flush()

    // Subsequent update ticks must not re-fetch the failed region
    streamer.update(64, 64, 500, '3d')
    streamer.update(64, 64, 500, '3d')
    await flush()

    expect(fetchLowres).toHaveBeenCalledTimes(1)
    expect(statsHistory.at(-1)).toEqual({
      lowresLoaded: 0,
      hiresLoaded: 0,
      pending: 0,
      error: 'Failed to fetch'
    })

    streamer.dispose()
    errSpy.mockRestore()
  })

  it('settles pending jobs on worker error replies and worker crashes', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const mode of ['error-reply', 'worker-crash'] as const) {
      const statsHistory: StreamStats[] = []
      const streamer = new WorldStreamer(
        () => {},
        (s) => statsHistory.push(s),
        {
          createWorker: () => makeFakeWorker(mode),
          workerCount: 1,
          loadColors: async () => ({})
        }
      )
      streamer.setSource({
        key: `world-${mode}::overworld`,
        dimension: 'overworld',
        regions: [[0, 0]],
        fetchLowres: async () => makeLowresBuffer(),
        fetchHires: async () => null
      })
      streamer.update(64, 64, 500, '3d')
      await flush()

      const last = statsHistory.at(-1)
      expect(last?.pending).toBe(0)
      expect(last?.error).toBeTruthy()
      streamer.dispose()
    }
    errSpy.mockRestore()
  })

  it('deduplicates identical idle stats emissions across update ticks', async () => {
    const statsHistory: StreamStats[] = []
    const streamer = new WorldStreamer(
      () => {},
      (s) => statsHistory.push(s),
      {
        createWorker: () => makeFakeWorker('ok'),
        workerCount: 1,
        loadColors: async () => ({})
      }
    )
    streamer.setSource({
      key: 'worldB::overworld',
      dimension: 'overworld',
      regions: [[0, 0]],
      fetchLowres: async () => makeLowresBuffer(),
      fetchHires: async () => null
    })
    streamer.update(64, 64, 500, '3d')
    await flush()

    const countAfterLoad = statsHistory.length
    expect(statsHistory.at(-1)).toEqual({
      lowresLoaded: 1,
      hiresLoaded: 0,
      pending: 0,
      error: null
    })

    // Repeated idle updates should not emit redundant stats objects
    for (let i = 0; i < 10; i++) streamer.update(64, 64, 500, '3d')
    expect(statsHistory.length).toBe(countAfterLoad)

    streamer.dispose()
  })

  it('discards stale hires worker replies after setResources replaces materials', async () => {
    const deferred: Array<() => void> = []
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(msg: unknown) {
        const m = msg as { type: string; id?: number; buffer?: ArrayBuffer }
        if (m.type === 'hires' && m.buffer) {
          const id = m.id!
          const buf = m.buffer
          deferred.push(() => {
            worker.onmessage?.({ data: meshHires(id, buf) } as MessageEvent)
          })
        }
      },
      terminate() {
        // noop
      }
    }

    const blocks = new Uint16Array(16 * 2 * 16)
    blocks[0] = 1
    const surfaceY = new Int16Array(256).fill(NO_HEIGHT)
    surfaceY[0] = 64
    const makeHiBuf = (): ArrayBuffer =>
      new Uint8Array(
        encodeHiresChunk({
          cx: 0,
          cz: 0,
          minY: 64,
          height: 2,
          palette: ['Empty', 'Rock_Stone'],
          surfaceY,
          blocks
        })
      ).buffer

    const statsHistory: StreamStats[] = []
    const streamer = new WorldStreamer(
      () => {},
      (s) => statsHistory.push(s),
      {
        createWorker: () => worker,
        workerCount: 1,
        loadColors: async () => ({})
      }
    )

    streamer.setSource({
      key: 'worldC::overworld',
      dimension: 'overworld',
      regions: [[0, 0]],
      fetchLowres: async () => null,
      fetchHires: async (cx, cz) => (cx === 0 && cz === 0 ? makeHiBuf() : null)
    })

    // Start streaming a hires chunk while resources are null
    streamer.update(8, 8, 80, '3d')
    await flush()
    expect(deferred.length).toBe(1)

    // Resources swap mid-flight; stale pre-resource worker reply must NOT mount
    streamer.setResources(null)
    deferred[0]()
    await flush()

    expect(statsHistory.at(-1)?.hiresLoaded).toBe(0)
    expect(streamer.hiresGroup.children.length).toBe(0)

    streamer.dispose()
  })

  it('scales lowres coverage radius up to 5 regions (11x11) and prioritizes regions ahead of the camera', async () => {
    expect(lowresRadiusFor(200, '3d')).toBe(2)
    expect(lowresRadiusFor(600, '3d')).toBe(3)
    expect(lowresRadiusFor(1200, '3d')).toBe(4)
    expect(lowresRadiusFor(2000, '3d')).toBe(5)
    expect(lowresRadiusFor(2000, 'top')).toBe(5)

    const requested: Array<[number, number]> = []
    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setSource({
      key: 'worldFrustum::overworld',
      dimension: 'overworld',
      regions: [
        [-1, 0],
        [1, 0]
      ],
      fetchLowres: async (rx, rz) => {
        requested.push([rx, rz])
        return makeLowresBuffer()
      },
      fetchHires: async () => null
    })

    // Looking strictly toward +X from (256, 256): region (1, 0) is ahead and (-1, 0) is behind
    streamer.update(256, 256, 500, '3d', 1, 0)
    await flush()
    expect(requested[0]).toEqual([1, 0])
    expect(requested[1]).toEqual([-1, 0])

    streamer.dispose()
  })

  it('buffers mounts when deferred mounting is enabled and flushes them incrementally', async () => {
    const mountedBounds: Array<[number, number, number, number]> = []
    const fetchLowres = vi.fn(async (rx: number, rz: number) => {
      const surfaceY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const oceanFloorY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const topBlock = new Uint16Array(LOWRES_CELLS)
      const flags = new Uint8Array(LOWRES_CELLS)
      surfaceY[0] = 64
      oceanFloorY[0] = 64
      topBlock[0] = 1
      return new Uint8Array(
        encodeLowresTile({
          rx,
          rz,
          step: LOWRES_STEP,
          grid: LOWRES_GRID,
          palette: ['Empty', 'Rock_Stone'],
          surfaceY,
          oceanFloorY,
          topBlock,
          flags
        })
      ).buffer
    })
    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({}),
      onTerrainBounds: (b) => mountedBounds.push(b)
    })
    streamer.setDeferredMounts(true)
    streamer.setSource({
      key: 'worldDeferred::overworld',
      dimension: 'overworld',
      regions: [
        [0, 0],
        [1, 0]
      ],
      fetchLowres,
      fetchHires: async () => null
    })

    streamer.update(256, 256, 500, '3d')
    await flush()
    // Queued, not mounted yet
    expect(streamer.hasPendingMounts()).toBe(true)
    expect(streamer.lowresGroup.children.length).toBe(0)

    // First frame-budget flush mounts 1 region; calling update() while the 2nd region is still queued must NOT re-fetch it
    expect(streamer.flushMounts(4)).toBe(true)
    expect(streamer.lowresGroup.children.length).toBe(1)
    expect(streamer.hasPendingMounts()).toBe(true)
    streamer.update(256, 256, 500, '3d')
    await flush()
    expect(fetchLowres).toHaveBeenCalledTimes(2)

    // Second flush mounts the remaining region
    expect(streamer.flushMounts(4)).toBe(true)
    expect(streamer.lowresGroup.children.length).toBe(2)
    expect(streamer.hasPendingMounts()).toBe(false)
    expect(mountedBounds).toHaveLength(2)

    streamer.dispose()
  })

  it('uses shared unmasked Early-Z materials on regions without hires chunks and lazily masks/unmasks on hires mount/clear', async () => {
    const blocks = new Uint16Array(16 * 2 * 16)
    blocks[0] = 1
    const hiSurfaceY = new Int16Array(256).fill(NO_HEIGHT)
    hiSurfaceY[0] = 64
    const makeHiBuf = (): ArrayBuffer =>
      new Uint8Array(
        encodeHiresChunk({
          cx: 0,
          cz: 0,
          minY: 64,
          height: 2,
          palette: ['Empty', 'Rock_Stone'],
          surfaceY: hiSurfaceY,
          blocks
        })
      ).buffer

    const makeReg = (rx: number, rz: number): ArrayBuffer => {
      const surfaceY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const oceanFloorY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const topBlock = new Uint16Array(LOWRES_CELLS)
      const flags = new Uint8Array(LOWRES_CELLS)
      surfaceY[0] = 64
      oceanFloorY[0] = 64
      topBlock[0] = 1
      return new Uint8Array(
        encodeLowresTile({
          rx,
          rz,
          step: LOWRES_STEP,
          grid: LOWRES_GRID,
          palette: ['Empty', 'Rock_Stone'],
          surfaceY,
          oceanFloorY,
          topBlock,
          flags
        })
      ).buffer
    }

    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setSource({
      key: 'worldEarlyZ::overworld',
      dimension: 'overworld',
      regions: [
        [0, 0],
        [1, 0]
      ],
      fetchLowres: async (rx, rz) => makeReg(rx, rz),
      fetchHires: async (cx, cz) => (cx === 0 && cz === 0 ? makeHiBuf() : null)
    })

    // Far enough that no hires chunks stream: both regions should share the exact same unmasked material
    streamer.update(256, 256, 500, '3d')
    await flush()

    const r0 = streamer.lowresGroup.getObjectByName('r.0.0')!
    const r1 = streamer.lowresGroup.getObjectByName('r.1.0')!
    const m0 = r0.children[0] as THREE.Mesh
    const m1 = r1.children[0] as THREE.Mesh
    expect(m0.matrixAutoUpdate).toBe(false)
    expect(m0.geometry.boundingBox).not.toBeNull()
    expect(m0.geometry.boundingSphere).not.toBeNull()
    expect(m0.material).toBe(m1.material)
    expect((m0.material as THREE.MeshLambertMaterial).userData.maskTex).toBeUndefined()

    // Zoom in so chunk (0, 0) loads inside r.0.0: r.0.0 acquires a mask, r.1.0 stays on shared unmasked Early-Z mat
    streamer.update(8, 8, 80, '3d')
    await flush()
    expect((m0.material as THREE.MeshLambertMaterial).userData.maskTex).toBeDefined()
    expect(m0.material).not.toBe(m1.material)
    expect((m1.material as THREE.MeshLambertMaterial).userData.maskTex).toBeUndefined()

    // Clearing hires chunks reverts r.0.0 back to the shared unmasked Early-Z material
    streamer.setResources(null)
    expect(m0.material).toBe(m1.material)

    streamer.dispose()
  })

  it('streams far regions at coarser LODs, upgrades in-place on approach, and aborts out-of-range inflight fetches', async () => {
    expect(lowresLodFor(0, 0, 0, 0)).toBe(0)
    expect(lowresLodFor(1, -1, 0, 0)).toBe(0)
    expect(lowresLodFor(2, 0, 0, 0)).toBe(1)
    expect(lowresLodFor(3, -2, 0, 0)).toBe(1)
    expect(lowresLodFor(4, 0, 0, 0)).toBe(2)

    const abortedSignals: AbortSignal[] = []
    const fetchLowres = vi.fn(async (rx: number, rz: number, signal: AbortSignal) => {
      if (rx === -5 && rz === 0) {
        abortedSignals.push(signal)
        return await new Promise<ArrayBuffer | null>((_, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      }
      const surfaceY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const oceanFloorY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
      const topBlock = new Uint16Array(LOWRES_CELLS)
      const flags = new Uint8Array(LOWRES_CELLS)
      surfaceY[0] = 64
      oceanFloorY[0] = 64
      topBlock[0] = 1
      return new Uint8Array(
        encodeLowresTile({
          rx,
          rz,
          step: LOWRES_STEP,
          grid: LOWRES_GRID,
          palette: ['Empty', 'Rock_Stone'],
          surfaceY,
          oceanFloorY,
          topBlock,
          flags
        })
      ).buffer
    })

    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setSource({
      key: 'worldLodAbort::overworld',
      dimension: 'overworld',
      regions: [
        [-5, 0],
        [4, 0]
      ],
      fetchLowres,
      fetchHires: async () => null
    })

    // Standing at region (0, 0) zoomed out (radius 5): both (-5, 0) and (4, 0) start fetching at LOD 2
    streamer.update(256, 256, 2000, '3d')
    await flush()
    expect(abortedSignals).toHaveLength(1)
    expect(abortedSignals[0].aborted).toBe(false)
    expect(streamer.lowresGroup.getObjectByName('r.4.0')).toBeDefined()

    // Move camera far east to region (4, 0): inflight (-5, 0) is now out of range and must abort immediately,
    // and region (4, 0) upgrades in-place from LOD 2 -> LOD 0
    const callsBeforeMove = fetchLowres.mock.calls.length
    streamer.update(4 * 512 + 256, 256, 500, '3d')
    await flush()
    expect(abortedSignals[0].aborted).toBe(true)
    expect(fetchLowres.mock.calls.length).toBeGreaterThan(callsBeforeMove)
    expect(streamer.heightAt(4 * 512, 0)).toBe(64)

    streamer.dispose()
  })

  it('downgrades regions that fall behind and unloads regions outside the view radius', async () => {
    const fetchLowres = vi.fn(async (rx: number, rz: number) => makeLowresBuffer(rx, rz))
    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setSource({
      key: 'worldDowngrade::overworld',
      dimension: 'overworld',
      regions: [
        [0, 0],
        [6, 0],
        [9, 0]
      ],
      fetchLowres: (rx: number, rz: number) => fetchLowres(rx, rz),
      fetchHires: async () => null
    })
    type Internals = { regions: Map<string, { reqLod: number }> }
    const regions = (streamer as unknown as Internals).regions

    // Focus on region (0, 0): it mounts at full detail
    streamer.update(256, 256, 500, '3d')
    await flush()
    expect(regions.get('0,0')?.reqLod).toBe(0)

    // Focus on region (4, 0), zoomed out (radius 5): (0, 0) is 4 away, so it re-meshes at LOD 2
    for (let i = 0; i < 3; i++) {
      streamer.update(4 * 512 + 256, 256, 2000, '3d')
      await flush()
    }
    expect(regions.get('0,0')?.reqLod).toBe(2)

    // Focus on region (9, 0), close up (radius 2): (0, 0) is 9 away and must be unloaded
    streamer.update(9 * 512 + 256, 256, 200, '3d')
    await flush()
    expect(regions.has('0,0')).toBe(false)
    expect(regions.has('9,0')).toBe(true)
    expect(streamer.lowresGroup.getObjectByName('r.0.0')).toBeUndefined()

    streamer.dispose()
  })

  it('re-streams everything on reload() (after WebGL context loss)', async () => {
    const fetchLowres = vi.fn(async () => makeLowresBuffer())
    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => makeFakeWorker('ok'),
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setSource({
      key: 'worldReload::overworld',
      dimension: 'overworld',
      regions: [[0, 0]],
      fetchLowres,
      fetchHires: async () => null
    })
    streamer.update(256, 256, 500, '3d')
    await flush()
    expect(streamer.lowresGroup.children).toHaveLength(1)

    streamer.reload()
    expect(streamer.lowresGroup.children).toHaveLength(0)
    expect(streamer.needsPump()).toBe(true)
    streamer.update(256, 256, 500, '3d')
    await flush()
    expect(streamer.lowresGroup.children).toHaveLength(1)
    expect(fetchLowres).toHaveBeenCalledTimes(2)

    streamer.dispose()
  })

  it('requests another pump when flushMounts skips a queued lowres mesh due to LOD mismatch', async () => {
    const deferred: Array<() => void> = []
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(msg: unknown) {
        const m = msg as { type: string; id?: number; buffer?: ArrayBuffer; lod?: LowresLod }
        if (m.type === 'lowres' && m.buffer) {
          const id = m.id!
          const buf = m.buffer
          const lod = m.lod ?? 0
          deferred.push(() => {
            worker.onmessage?.({ data: meshLowres(id, buf, lod) } as MessageEvent)
          })
        }
      },
      terminate() {
        // noop
      }
    }

    const streamer = new WorldStreamer(() => {}, undefined, {
      createWorker: () => worker,
      workerCount: 1,
      loadColors: async () => ({})
    })
    streamer.setDeferredMounts(true)
    streamer.setSource({
      key: 'worldLodSkip::overworld',
      dimension: 'overworld',
      regions: [[0, 0]],
      fetchLowres: async () => makeLowresBuffer(),
      fetchHires: async () => null
    })

    // Start meshing region (0, 0) at LOD 0 while camera is at (0, 0), and queue its mount
    streamer.update(256, 256, 500, '3d')
    await flush()
    expect(deferred).toHaveLength(1)
    deferred[0]()
    await flush()
    expect(streamer.hasPendingMounts()).toBe(true)

    // Move camera far enough that region (0, 0) now wants LOD 2 (while LOD-0 mount is still queued)
    streamer.update(4 * 512 + 256, 256, 2000, '3d')
    expect(streamer.needsPump()).toBe(false)

    // Flushing skips the stale LOD-0 mesh and must request a pump so LOD 2 is scheduled
    const mounted = streamer.flushMounts(Infinity, 10)
    expect(mounted).toBe(false)
    expect(streamer.needsPump()).toBe(true)

    streamer.dispose()
  })
})
