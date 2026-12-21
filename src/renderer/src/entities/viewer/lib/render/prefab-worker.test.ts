import { describe, expect, it, vi } from 'vitest'
import { packFiller, readPrefab } from './prefab'
import {
  handlePrefabWorkerRequest,
  type PrefabWorkerRequest,
  type PrefabWorkerResponse
} from './prefab-parser.worker'
import { isAbortError, PrefabParserPool, type ParserWorkerLike } from './prefab-worker'

interface ControlledWorker extends ParserWorkerLike {
  posted: Array<{ msg: PrefabWorkerRequest; transfer?: Transferable[] }>
  replies: Array<{ msg: PrefabWorkerResponse; transfer?: Transferable[] }>
  terminate: ReturnType<typeof vi.fn<() => void>>
  flushNext?: () => void
}

function makeAsyncWorker(
  opts: {
    mode?: 'ok' | 'manual' | 'startup-error'
    delayMs?: number
  } = {}
): ControlledWorker {
  const mode = opts.mode ?? 'ok'
  const cancelled = new Set<number>()
  const posted: ControlledWorker['posted'] = []
  const replies: ControlledWorker['replies'] = []

  const worker: ControlledWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    posted,
    replies,
    terminate: vi.fn<() => void>(),
    postMessage(msg: PrefabWorkerRequest, transfer?: Transferable[]) {
      posted.push({ msg, transfer })
      if (msg.type === 'cancel') {
        void handlePrefabWorkerRequest(msg, () => {}, cancelled)
        return
      }
      const run = (): void => {
        if (mode === 'startup-error') {
          worker.onerror?.({ message: 'worker crashed' } as ErrorEvent)
          return
        }
        void handlePrefabWorkerRequest(
          msg,
          (reply, replyTransfer) => {
            replies.push({ msg: reply, transfer: replyTransfer })
            worker.onmessage?.({ data: reply } as MessageEvent<PrefabWorkerResponse>)
          },
          cancelled
        )
      }
      if (mode === 'manual') {
        worker.flushNext = run
      } else if (opts.delayMs) {
        setTimeout(run, opts.delayMs)
      } else {
        queueMicrotask(run)
      }
    }
  }
  return worker
}

function samplePrefabJson(withFluids = true): Uint8Array {
  const fillerUp = packFiller(0, 1, 0)
  return new TextEncoder().encode(
    JSON.stringify({
      version: 8,
      blockIdVersion: 11,
      anchorX: -2,
      anchorY: 0,
      anchorZ: -1,
      blocks: [
        { x: -2, y: 0, z: -1, name: 'Rock_Stone' },
        { x: -1, y: 0, z: -1, name: '75%Wood_Softwood_Stairs', rotation: 2 },
        { x: 0, y: 0, z: 0, name: 'Furniture_Crude_Door', rotation: 1 },
        { x: 0, y: 1, z: 0, name: 'Furniture_Crude_Door', rotation: 1, filler: fillerUp }
      ],
      fluids: withFluids
        ? [
            { x: -2, y: 1, z: -1, name: 'Water_Source', level: 8 },
            { x: -1, y: 0, z: -1, name: 'Water', level: 5 }
          ]
        : []
    })
  )
}

function sampleLpfV22(): Uint8Array {
  const enc = new TextEncoder()
  const parts: number[] = []
  const pushU8 = (v: number): void => {
    parts.push(v & 0xff)
  }
  const pushU16 = (v: number): void => {
    parts.push((v >>> 8) & 0xff, v & 0xff)
  }
  const pushI32 = (v: number): void => {
    parts.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff)
  }
  const pushUtf = (s: string): void => {
    const b = enc.encode(s)
    pushU16(b.length)
    for (const byte of b) parts.push(byte)
  }
  pushU16(22)
  pushU16(11)
  pushI32(0)
  pushI32(0)
  pushI32(0)
  // Block palette: 0=Empty, 1=Rock_Stone, 2=Wood_Oak_Planks
  pushI32(3)
  pushI32(0)
  pushUtf('Empty')
  pushI32(1)
  pushUtf('Rock_Stone')
  pushI32(2)
  pushUtf('Wood_Oak_Planks')
  // Fluid palette: 1=Water_Source
  pushI32(1)
  pushI32(1)
  pushUtf('Water_Source')
  // 1 column at (0, 0) with 2 blocks
  pushI32(1)
  pushI32(0)
  pushI32(2)
  // Block 0: y=0, Rock_Stone, rot=3
  pushU16(0)
  pushI32(1)
  pushU8(32)
  pushU8(3)
  // Block 1: y=1, Empty with Water_Source level 8
  pushU16(1)
  pushI32(0)
  pushU8(4)
  pushI32(1)
  pushU8(8)
  // Entities: 0
  pushU16(0)
  return new Uint8Array(parts)
}

describe('PrefabParserPool', () => {
  it('produces bit-for-bit identical volumes to readPrefab for .prefab.json and .lpf with transferable outputs', async () => {
    for (const raw of [samplePrefabJson(true), samplePrefabJson(false), sampleLpfV22()]) {
      const expected = await readPrefab(raw)
      const workers: ControlledWorker[] = []
      const pool = new PrefabParserPool({
        maxWorkers: 2,
        idleTimeoutMs: 0,
        createWorker: () => {
          const w = makeAsyncWorker()
          workers.push(w)
          return w
        }
      })

      const got = await pool.parse(raw)
      expect(got.min).toEqual(expected.min)
      expect(got.size).toEqual(expected.size)
      expect(got.anchor).toEqual(expected.anchor)
      expect(got.palette).toEqual(expected.palette)
      expect(got.blocks).toEqual(expected.blocks)
      expect(got.rotations).toEqual(expected.rotations)
      expect(got.fillers).toEqual(expected.fillers)
      expect(got.fluidPalette).toEqual(expected.fluidPalette)
      expect(got.fluidIds).toEqual(expected.fluidIds)
      expect(got.fluidLevels).toEqual(expected.fluidLevels)

      const expectedTransfers: Transferable[] = [
        got.blocks.buffer,
        got.rotations.buffer,
        got.fillers.buffer,
        ...(got.fluidIds ? [got.fluidIds.buffer] : []),
        ...(got.fluidLevels ? [got.fluidLevels.buffer] : [])
      ]
      expect(workers[0].posted[0].transfer).toHaveLength(1)
      expect(workers[0].replies[0].transfer).toEqual(expectedTransfers)
      pool.dispose()
    }
  })

  it('transfers owned ArrayBuffers on warm workers when transfer=true and preserves caller buffer when transfer=false', async () => {
    const raw = sampleLpfV22()
    const workers: ControlledWorker[] = []
    const pool = new PrefabParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w = makeAsyncWorker()
        workers.push(w)
        return w
      }
    })

    const first = raw.slice().buffer
    await pool.parse(first, { transfer: true })
    expect(workers[0].posted[0].transfer![0]).not.toBe(first)

    const second = raw.slice().buffer
    await pool.parse(second, { transfer: true })
    expect(workers[0].posted[1].transfer![0]).toBe(second)

    const third = raw.slice().buffer
    await pool.parse(third, { transfer: false })
    expect(workers[0].posted[2].transfer![0]).not.toBe(third)

    pool.dispose()
  })

  it('propagates malformed-file errors cleanly and keeps the worker reusable', async () => {
    const valid = sampleLpfV22()
    const pool = new PrefabParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeAsyncWorker()
    })

    await expect(pool.parse(new Uint8Array())).rejects.toThrow(/Empty prefab buffer/)
    await expect(pool.parse(new TextEncoder().encode('{broken'))).rejects.toThrow(
      /Malformed \.prefab\.json/
    )
    await expect(pool.parse(new Uint8Array([0x00, 0x16, 0x00]))).rejects.toThrow(
      /Truncated LPF header/
    )

    const ok = await pool.parse(valid)
    expect(ok.size.every((n) => n > 0)).toBe(true)
    expect(pool.stats().completed).toBe(1)
    pool.dispose()
  })

  it('cancels queued jobs without touching workers and terminates busy workers on in-flight abort', async () => {
    const raw = sampleLpfV22()
    const workers: ControlledWorker[] = []
    const pool = new PrefabParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w = makeAsyncWorker({ mode: 'manual' })
        workers.push(w)
        return w
      }
    })

    const ac1 = new AbortController()
    const ac2 = new AbortController()

    const p1 = pool.parse(raw, { signal: ac1.signal })
    const p2 = pool.parse(raw, { signal: ac2.signal })
    const p3 = pool.parse(raw)

    expect(pool.stats()).toMatchObject({ activeWorkers: 1, busyWorkers: 1, queued: 2 })

    ac2.abort()
    await expect(p2).rejects.toSatisfy(isAbortError)
    expect(workers).toHaveLength(1)
    expect(workers[0].terminate).not.toHaveBeenCalled()

    ac1.abort()
    await expect(p1).rejects.toSatisfy(isAbortError)
    expect(workers[0].terminate).toHaveBeenCalledTimes(1)
    expect(workers).toHaveLength(2)

    workers[1].flushNext?.()
    const res3 = await p3
    expect(res3.size.every((n) => n > 0)).toBe(true)
    expect(pool.stats()).toMatchObject({ completed: 1, cancelled: 2, terminated: 1 })
    pool.dispose()
  })

  it('discards stale results when stale() flips true while parsing', async () => {
    const raw = samplePrefabJson()
    let workerRef: ControlledWorker | null = null
    const pool = new PrefabParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        workerRef = makeAsyncWorker({ mode: 'manual' })
        return workerRef
      }
    })

    let stale = false
    const promise = pool.parse(raw, { stale: () => stale })
    stale = true
    workerRef!.flushNext?.()

    await expect(promise).rejects.toSatisfy(isAbortError)
    expect(pool.stats().completed).toBe(0)
    expect(pool.stats().cancelled).toBe(1)
    pool.dispose()
  })

  it('falls back to inline readPrefab if worker startup fails before first completion', async () => {
    const raw = samplePrefabJson()
    const expected = await readPrefab(raw)
    const pool = new PrefabParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeAsyncWorker({ mode: 'startup-error' })
    })

    const got = await pool.parse(raw)
    expect(got.blocks).toEqual(expected.blocks)
    expect(got.palette).toEqual(expected.palette)
    pool.dispose()
  })

  it('reclaims idle workers after idleTimeoutMs', async () => {
    vi.useFakeTimers()
    try {
      const raw = sampleLpfV22()
      const workers: ControlledWorker[] = []
      const pool = new PrefabParserPool({
        maxWorkers: 2,
        idleTimeoutMs: 500,
        createWorker: () => {
          const w = makeAsyncWorker()
          workers.push(w)
          return w
        }
      })

      await pool.parse(raw)
      expect(pool.stats().activeWorkers).toBe(1)

      vi.advanceTimersByTime(500)
      expect(pool.stats().activeWorkers).toBe(0)
      expect(workers[0].terminate).toHaveBeenCalledTimes(1)
      pool.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back cleanly when Worker is unavailable (Node/test environment)', async () => {
    const raw = sampleLpfV22()
    const expected = await readPrefab(raw)
    const pool = new PrefabParserPool()
    const got = await pool.parse(raw)
    expect(got.blocks).toEqual(expected.blocks)
    expect(got.palette).toEqual(expected.palette)
    const ac = new AbortController()
    ac.abort()
    await expect(pool.parse(raw, { signal: ac.signal })).rejects.toSatisfy(isAbortError)
    pool.dispose()
  })
})
