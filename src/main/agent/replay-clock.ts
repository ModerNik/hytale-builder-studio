// Deterministic timing clock for replayable provider sessions.
// Supports scaled real timers (dev UI / instant mode) and virtual manual stepping (unit/integration tests).

export interface ReplayClock {
  /** Monotonic deterministic timestamp in milliseconds. */
  now(): number
  /** Waits `ms` virtual/scaled milliseconds, rejecting with an AbortError if `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

export interface ManualReplayClock extends ReplayClock {
  /** Advances virtual time by `ms`, flushing timers in deterministic firing order. */
  advance(ms: number): Promise<void>
  /** Advances virtual time until no pending timers remain (bounded by `maxSteps`). */
  advanceAll(maxSteps?: number): Promise<void>
  /** Number of currently pending sleep timers. */
  pendingCount(): number
}

const DEFAULT_START_MS = Date.UTC(2026, 0, 1, 12, 0, 0)

export class ReplayAbortError extends Error {
  override readonly name = 'AbortError'
  constructor(message = 'Replay aborted') {
    super(message)
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/**
 * Timed clock with deterministic virtual timestamps and configurable speed scaling.
 * `timeScale = 0` yields on microtask/immediate boundaries with zero wall-clock waiting.
 */
export function createTimedClock(options?: { timeScale?: number; startMs?: number }): ReplayClock {
  const scale =
    options?.timeScale !== undefined && Number.isFinite(options.timeScale) && options.timeScale >= 0
      ? options.timeScale
      : 1
  let currentMs = options?.startMs ?? DEFAULT_START_MS

  return {
    now: () => currentMs,
    sleep: (ms: number, signal?: AbortSignal): Promise<void> => {
      if (signal?.aborted) return Promise.reject(new ReplayAbortError())
      const delay = Math.max(0, ms)
      if (delay === 0 || scale === 0) {
        return new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new ReplayAbortError())
          signal?.addEventListener('abort', onAbort, { once: true })
          queueMicrotask(() => {
            signal?.removeEventListener('abort', onAbort)
            if (signal?.aborted) {
              reject(new ReplayAbortError())
              return
            }
            currentMs += Math.max(1, delay)
            resolve()
          })
        })
      }
      const wallMs = Math.max(1, Math.round(delay * scale))
      return new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          clearTimeout(timer)
          reject(new ReplayAbortError())
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          currentMs += delay
          resolve()
        }, wallMs)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}

interface ScheduledTimer {
  id: number
  at: number
  resolve: () => void
  cleanup: () => void
}

/**
 * Deterministic manual clock for zero-flake tests: timers only resolve when `advance()` or `advanceAll()` is called.
 */
export function createManualClock(startMs = DEFAULT_START_MS): ManualReplayClock {
  let currentMs = startMs
  let nextId = 1
  const pending: ScheduledTimer[] = []

  const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(new ReplayAbortError())
    const delay = Math.max(0, ms)
    if (delay === 0) {
      return new Promise<void>((resolve, reject) => {
        queueMicrotask(() => {
          if (signal?.aborted) reject(new ReplayAbortError())
          else {
            currentMs += 1
            resolve()
          }
        })
      })
    }
    return new Promise<void>((resolve, reject) => {
      const id = nextId++
      const onAbort = (): void => {
        const idx = pending.findIndex((t) => t.id === id)
        if (idx >= 0) pending.splice(idx, 1)
        reject(new ReplayAbortError())
      }
      const entry: ScheduledTimer = {
        id,
        at: currentMs + delay,
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.push(entry)
    })
  }

  const advance = async (ms: number): Promise<void> => {
    const target = currentMs + Math.max(0, ms)
    await flushMicrotasks()
    for (;;) {
      pending.sort((a, b) => a.at - b.at || a.id - b.id)
      const next = pending[0]
      if (!next || next.at > target) break
      pending.shift()
      currentMs = next.at
      next.cleanup()
      next.resolve()
      await flushMicrotasks()
    }
    currentMs = target
    await flushMicrotasks()
  }

  const advanceAll = async (maxSteps = 500): Promise<void> => {
    await flushMicrotasks()
    for (let i = 0; i < maxSteps; i++) {
      if (pending.length === 0) break
      pending.sort((a, b) => a.at - b.at || a.id - b.id)
      const next = pending.shift()!
      currentMs = next.at
      next.cleanup()
      next.resolve()
      await flushMicrotasks()
    }
  }

  return {
    now: () => currentMs,
    sleep,
    advance,
    advanceAll,
    pendingCount: () => pending.length
  }
}
