import { readPrefab, type HytaleVolume } from './prefab'
import type { PrefabWorkerRequest, PrefabWorkerResponse } from './prefab-parser.worker'

export interface ParserWorkerLike {
  onmessage: ((e: MessageEvent<PrefabWorkerResponse>) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
  onmessageerror: ((e: MessageEvent) => void) | null
  postMessage(message: PrefabWorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

export interface ParsePrefabOptions {
  signal?: AbortSignal
  stale?: () => boolean
  /** When true and `buf` is an ArrayBuffer, transfers `buf` zero-copy into the worker (detaching it). */
  transfer?: boolean
}

export interface PrefabParser {
  parse(buf: ArrayBuffer | Uint8Array, opts?: ParsePrefabOptions): Promise<HytaleVolume>
  dispose(): void
}

export interface PrefabParserPoolOptions {
  maxWorkers?: number
  idleTimeoutMs?: number
  createWorker?: () => ParserWorkerLike
  /** Terminate a busy worker immediately when its active parse is cancelled (default true). */
  terminateOnCancel?: boolean
}

export interface PrefabParserStats {
  activeWorkers: number
  busyWorkers: number
  queued: number
  completed: number
  cancelled: number
  terminated: number
}

const DEFAULT_IDLE_TIMEOUT_MS = 30_000

export function createAbortError(message = 'Prefab parsing aborted'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError')
  }
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' ||
      (typeof DOMException !== 'undefined' &&
        err instanceof DOMException &&
        err.name === 'AbortError'))
  )
}

function toOwnedArrayBuffer(buf: ArrayBuffer | Uint8Array, transfer: boolean): ArrayBuffer {
  if (buf instanceof ArrayBuffer) {
    return transfer ? buf : buf.slice(0)
  }
  const copy = new Uint8Array(buf.byteLength)
  copy.set(buf)
  return copy.buffer
}

interface PendingParse {
  id: number
  buf: ArrayBuffer | Uint8Array
  transfer: boolean
  signal?: AbortSignal
  stale?: () => boolean
  onAbort?: () => void
  resolve: (volume: HytaleVolume) => void
  reject: (err: Error) => void
  slot: WorkerSlot | null
}

interface WorkerSlot {
  worker: ParserWorkerLike
  active: PendingParse | null
  hasCompleted: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
}

function defaultMaxWorkers(): number {
  const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4
  return Math.max(2, Math.min(4, Math.floor(hw / 4) || 2))
}

function defaultCreateWorker(): ParserWorkerLike {
  return new Worker(new URL('./prefab-parser.worker.ts', import.meta.url), {
    type: 'module'
  })
}

/**
 * Bounded, lazy-spawned Web Worker pool for Hytale `.prefab.json` (v8) and `.lpf` (v22) decoding.
 * Transfers input buffers and output HytaleVolume typed arrays (`blocks`, `rotations`, `fillers`,
 * optional `fluidIds`/`fluidLevels`) zero-copy, supports immediate cancellation, and falls back
 * cleanly to direct `readPrefab` when Web Workers are unavailable.
 */
export class PrefabParserPool implements PrefabParser {
  private readonly maxWorkers: number
  private readonly idleTimeoutMs: number
  private readonly createWorker: (() => ParserWorkerLike) | null
  private readonly terminateOnCancel: boolean

  private slots: WorkerSlot[] = []
  private queue: PendingParse[] = []
  private nextId = 1
  private workersDisabled = false
  private disposed = false

  private completedCount = 0
  private cancelledCount = 0
  private terminatedCount = 0

  constructor(opts: PrefabParserPoolOptions = {}) {
    this.maxWorkers = Math.max(1, opts.maxWorkers ?? defaultMaxWorkers())
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.terminateOnCancel = opts.terminateOnCancel ?? true
    this.createWorker =
      opts.createWorker ?? (typeof Worker !== 'undefined' ? defaultCreateWorker : null)
  }

  stats(): PrefabParserStats {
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
      terminated: this.terminatedCount
    }
  }

  parse(buf: ArrayBuffer | Uint8Array, opts: ParsePrefabOptions = {}): Promise<HytaleVolume> {
    if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
      this.cancelledCount++
      return Promise.reject(createAbortError())
    }
    if (!this.createWorker || this.workersDisabled) {
      return this.parseInline(buf, opts)
    }

    return new Promise<HytaleVolume>((resolve, reject) => {
      const job: PendingParse = {
        id: this.nextId++,
        buf,
        transfer: Boolean(opts.transfer),
        signal: opts.signal,
        stale: opts.stale,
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
      this.pump()
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    const queued = this.queue.splice(0, this.queue.length)
    for (const job of queued) {
      this.cleanupAbort(job)
      this.cancelledCount++
      job.reject(createAbortError('Prefab parser disposed'))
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
        active.reject(createAbortError('Prefab parser disposed'))
      }
    }
  }

  private async parseInline(
    buf: ArrayBuffer | Uint8Array,
    opts: ParsePrefabOptions
  ): Promise<HytaleVolume> {
    if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
      this.cancelledCount++
      throw createAbortError()
    }
    const volume = await readPrefab(buf)
    if (this.disposed || opts.signal?.aborted || opts.stale?.()) {
      this.cancelledCount++
      throw createAbortError()
    }
    this.completedCount++
    return volume
  }

  private cleanupAbort(job: PendingParse): void {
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

  private cancelJob(job: PendingParse): void {
    this.cleanupAbort(job)
    const qIdx = this.queue.indexOf(job)
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1)
      this.cancelledCount++
      job.reject(createAbortError())
      return
    }
    const slot = job.slot
    if (!slot || slot.active !== job) return

    slot.active = null
    job.slot = null
    this.cancelledCount++

    if (this.terminateOnCancel) {
      this.removeSlot(slot)
      this.terminateSlotWorker(slot)
    } else {
      try {
        slot.worker.postMessage({ type: 'cancel', id: job.id })
      } catch {
        this.removeSlot(slot)
        this.terminateSlotWorker(slot)
      }
      if (this.slots.includes(slot) && !slot.active) {
        this.scheduleIdleTimer(slot)
      }
    }

    job.reject(createAbortError())
    this.pump()
  }

  private spawnSlot(): WorkerSlot | null {
    if (!this.createWorker || this.workersDisabled || this.disposed) return null
    let worker: ParserWorkerLike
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
      idleTimer: null
    }

    worker.onmessage = (e: MessageEvent<PrefabWorkerResponse>) => {
      const msg = e.data
      const job = slot.active
      if (!job || job.id !== msg.id) return

      slot.active = null
      job.slot = null
      slot.hasCompleted = true
      this.cleanupAbort(job)

      if (this.disposed || job.signal?.aborted || job.stale?.()) {
        this.cancelledCount++
        job.reject(createAbortError())
      } else if (msg.type === 'ok') {
        this.completedCount++
        job.resolve({
          min: msg.min,
          size: msg.size,
          anchor: msg.anchor,
          palette: msg.palette,
          blocks: msg.blocks,
          rotations: msg.rotations,
          fillers: msg.fillers,
          ...(msg.fluidPalette ? { fluidPalette: msg.fluidPalette } : {}),
          ...(msg.fluidIds ? { fluidIds: msg.fluidIds } : {}),
          ...(msg.fluidLevels ? { fluidLevels: msg.fluidLevels } : {})
        })
      } else if (msg.type === 'cancelled') {
        this.cancelledCount++
        job.reject(createAbortError())
      } else {
        job.reject(new Error(msg.message || 'Prefab parser worker error'))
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
          job.reject(createAbortError())
        } else if (!slot.hasCompleted && job.buf.byteLength > 0) {
          this.workersDisabled = true
          void this.parseInline(job.buf, { signal: job.signal, stale: job.stale }).then(
            job.resolve,
            job.reject
          )
        } else {
          job.reject(new Error(message))
        }
      }
      this.pump()
    }

    worker.onerror = (e: ErrorEvent) => {
      handleFailure(e.message || 'Prefab parser worker failed')
    }
    worker.onmessageerror = () => {
      handleFailure('Prefab parser worker message error')
    }

    this.slots.push(slot)
    return slot
  }

  private pump(): void {
    if (this.disposed) return

    while (this.queue.length > 0) {
      const next = this.queue[0]
      if (next.signal?.aborted || next.stale?.()) {
        this.queue.shift()
        this.cleanupAbort(next)
        this.cancelledCount++
        next.reject(createAbortError())
        continue
      }

      if (this.workersDisabled || !this.createWorker) {
        this.queue.shift()
        this.cleanupAbort(next)
        void this.parseInline(next.buf, { signal: next.signal, stale: next.stale }).then(
          next.resolve,
          next.reject
        )
        continue
      }

      let slot = this.slots.find((s) => s.active === null)
      if (!slot) {
        if (this.slots.length >= this.maxWorkers) break
        slot = this.spawnSlot() ?? undefined
        if (!slot) continue
      }

      this.queue.shift()
      this.clearIdleTimer(slot)
      slot.active = next
      next.slot = slot

      const allowTransfer = next.transfer && slot.hasCompleted
      let wireBuffer: ArrayBuffer
      try {
        wireBuffer = toOwnedArrayBuffer(next.buf, allowTransfer)
        slot.worker.postMessage({ type: 'parse', id: next.id, buffer: wireBuffer }, [wireBuffer])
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

let defaultPool: PrefabParserPool | null = null

export function getDefaultPrefabParser(): PrefabParserPool {
  if (!defaultPool) defaultPool = new PrefabParserPool()
  return defaultPool
}

export function parsePrefab(
  buf: ArrayBuffer | Uint8Array,
  opts?: ParsePrefabOptions
): Promise<HytaleVolume> {
  return getDefaultPrefabParser().parse(buf, opts)
}

export function disposePrefabParser(): void {
  if (!defaultPool) return
  defaultPool.dispose()
  defaultPool = null
}
