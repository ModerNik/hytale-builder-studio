import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Subscribe = (onStoreChange: () => void) => () => void

interface HookSlot {
  subscribe: Subscribe | null
  unsubscribe: (() => void) | null
  value: unknown
  getSnapshot: () => unknown
  getServerSnapshot: (() => unknown) | undefined
  onStoreChange: () => void
}

let activeSlot: HookSlot | null = null

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore<T>(
      subscribe: Subscribe,
      getSnapshot: () => T,
      getServerSnapshot?: () => T
    ): T {
      if (!activeSlot) {
        return actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
      }
      const slot = activeSlot
      const value = getSnapshot()
      slot.value = value
      slot.getSnapshot = getSnapshot
      slot.getServerSnapshot = getServerSnapshot
      if (slot.subscribe !== subscribe) {
        slot.unsubscribe?.()
        slot.subscribe = subscribe
        slot.unsubscribe = subscribe(slot.onStoreChange)
        // Mirror React's post-subscribe checkIfSnapshotChanged.
        const postSubscribe = getSnapshot()
        if (!Object.is(value, postSubscribe)) {
          slot.value = postSubscribe
          return postSubscribe
        }
      }
      return value
    }
  }
})

import {
  formatElapsed,
  formatRelativeTime,
  useElapsed,
  useRelativeTime,
  useVisibleNow
} from './time'

interface MountedHook<Props, Result> {
  readonly result: Result
  readonly renderCount: number
  rerender(nextProps: Props): void
  unmount(): void
}

function mountHook<Props, Result>(
  hook: (props: Props) => Result,
  initialProps: Props
): MountedHook<Props, Result> {
  let currentProps = initialProps
  let currentResult!: Result
  let renders = 0
  let unmounted = false

  const slot: HookSlot = {
    subscribe: null,
    unsubscribe: null,
    value: undefined,
    getSnapshot: () => undefined,
    getServerSnapshot: undefined,
    onStoreChange: () => {
      if (unmounted) return
      const next = slot.getSnapshot()
      if (Object.is(slot.value, next)) return
      runRender()
    }
  }

  const runRender = (): void => {
    activeSlot = slot
    try {
      renders += 1
      currentResult = hook(currentProps)
    } finally {
      activeSlot = null
    }
  }

  runRender()

  return {
    get result() {
      return currentResult
    },
    get renderCount() {
      return renders
    },
    rerender(nextProps: Props) {
      if (unmounted) return
      currentProps = nextProps
      runRender()
    },
    unmount() {
      if (unmounted) return
      unmounted = true
      slot.unsubscribe?.()
      slot.unsubscribe = null
      slot.subscribe = null
    }
  }
}

interface FakeDocument {
  visibilityState: DocumentVisibilityState
  listeners: Set<() => void>
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
  setVisibility(state: DocumentVisibilityState): void
}

function createFakeDocument(initial: DocumentVisibilityState = 'visible'): FakeDocument {
  const listeners = new Set<() => void>()
  const doc: FakeDocument = {
    visibilityState: initial,
    listeners,
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.delete(listener)
    },
    setVisibility(state) {
      doc.visibilityState = state
      for (const listener of [...listeners]) {
        listener()
      }
    }
  }
  return doc
}

const BASE_TIME = Date.UTC(2026, 11, 22, 12, 0, 0)

describe('shared visibility-aware clock and time hooks', () => {
  let fakeDoc: FakeDocument
  const mounted: Array<{ unmount(): void }> = []

  const track = <Props, Result>(
    hook: (props: Props) => Result,
    props: Props
  ): MountedHook<Props, Result> => {
    const handle = mountHook(hook, props)
    mounted.push(handle)
    return handle
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    fakeDoc = createFakeDocument('visible')
    vi.stubGlobal('document', fakeDoc)
  })

  afterEach(() => {
    while (mounted.length > 0) {
      mounted.pop()?.unmount()
    }
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('formats elapsed seconds and relative timestamps across ranges', () => {
    expect(formatElapsed(-5)).toBe('0s')
    expect(formatElapsed(42)).toBe('42s')
    expect(formatElapsed(185)).toBe('3m 05s')
    expect(formatElapsed(3720)).toBe('1h 02m')

    expect(formatRelativeTime(BASE_TIME - 10_000, BASE_TIME)).toBe('just now')
    expect(formatRelativeTime(BASE_TIME - 5 * 60_000, BASE_TIME)).toBe('5m ago')
    expect(formatRelativeTime(BASE_TIME - 2 * 3_600_000, BASE_TIME)).toBe('2h ago')
    expect(formatRelativeTime(BASE_TIME - 3 * 86_400_000, BASE_TIME)).toBe('3d ago')
    expect(formatRelativeTime(BASE_TIME - 20 * 86_400_000, BASE_TIME)).toContain('Dec')
    expect(formatRelativeTime(Date.UTC(2024, 5, 10, 12, 0, 0), BASE_TIME)).toContain('2024')
  })

  it('shares at most one interval per cadence across mounted hooks and cleans up on unmount', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const relA = track(useRelativeTime, BASE_TIME)
    const relB = track(useRelativeTime, BASE_TIME - 3 * 86_400_000)
    const relC = track(useRelativeTime, BASE_TIME - 20 * 86_400_000)

    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 30_000)
    expect(fakeDoc.listeners.size).toBe(1)

    const elA = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME,
      l: true
    })
    const elB = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME - 5000,
      l: true
    })

    expect(setIntervalSpy).toHaveBeenCalledTimes(2)
    expect(setIntervalSpy).toHaveBeenLastCalledWith(expect.any(Function), 1000)
    expect(fakeDoc.listeners.size).toBe(2)

    // Unmounting non-last subscribers keeps each shared timer alive.
    relA.unmount()
    relB.unmount()
    elA.unmount()
    expect(clearIntervalSpy).not.toHaveBeenCalled()
    expect(fakeDoc.listeners.size).toBe(2)

    // Unmounting the last subscriber of each cadence clears its interval and listener.
    relC.unmount()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
    expect(fakeDoc.listeners.size).toBe(1)

    elB.unmount()
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)
    expect(fakeDoc.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts zero timers for inactive or undefined hooks', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

    const noTs = track(useRelativeTime, undefined)
    const noStart = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: undefined,
      l: true
    })
    const paused = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME - 12_000,
      l: false
    })
    const inactiveNow = track(
      ({ c, a }: { c: 'second' | 'relative'; a: boolean }) => useVisibleNow(c, a),
      { c: 'second', a: false }
    )

    expect(noTs.result).toBeNull()
    expect(noStart.result).toBe(0)
    expect(paused.result).toBe(12)
    expect(inactiveNow.result).toBe(BASE_TIME)
    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(fakeDoc.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips re-renders when formatted relative timestamps have not changed', () => {
    const recent = track(useRelativeTime, BASE_TIME)
    const threeDays = track(useRelativeTime, BASE_TIME - 3 * 86_400_000)
    const oldDate = track(useRelativeTime, BASE_TIME - 20 * 86_400_000)

    expect(recent.result).toBe('just now')
    expect(threeDays.result).toBe('3d ago')
    expect(oldDate.result).toBe(formatRelativeTime(BASE_TIME - 20 * 86_400_000, BASE_TIME))
    expect(recent.renderCount).toBe(1)
    expect(threeDays.renderCount).toBe(1)
    expect(oldDate.renderCount).toBe(1)

    // 30s tick: recent is still "just now", others unchanged -> zero re-renders.
    vi.advanceTimersByTime(30_000)
    expect(recent.result).toBe('just now')
    expect(recent.renderCount).toBe(1)
    expect(threeDays.renderCount).toBe(1)
    expect(oldDate.renderCount).toBe(1)

    // 60s tick: only recent transitions to "1m ago"; old rows still do not re-render.
    vi.advanceTimersByTime(30_000)
    expect(recent.result).toBe('1m ago')
    expect(recent.renderCount).toBe(2)
    expect(threeDays.renderCount).toBe(1)
    expect(oldDate.renderCount).toBe(1)

    // 90s tick: recent stays "1m ago" -> zero re-renders everywhere.
    vi.advanceTimersByTime(30_000)
    expect(recent.result).toBe('1m ago')
    expect(recent.renderCount).toBe(2)
    expect(threeDays.renderCount).toBe(1)
    expect(oldDate.renderCount).toBe(1)

    // 120s tick: only recent transitions to "2m ago".
    vi.advanceTimersByTime(30_000)
    expect(recent.result).toBe('2m ago')
    expect(recent.renderCount).toBe(3)
    expect(threeDays.renderCount).toBe(1)
    expect(oldDate.renderCount).toBe(1)

    // Updating timestamp prop does not churn subscriptions or recreate the shared interval.
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    recent.rerender(BASE_TIME - 5 * 60_000)
    expect(recent.result).toBe('7m ago')
    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(clearIntervalSpy).not.toHaveBeenCalled()
  })

  it('re-renders useElapsed only when whole seconds change and stops when live becomes false', () => {
    const active = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME,
      l: true
    })
    const future = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME + 2000,
      l: true
    })

    expect(active.result).toBe(0)
    expect(future.result).toBe(0)

    vi.advanceTimersByTime(2000)
    expect(active.result).toBe(2)
    expect(active.renderCount).toBe(3)
    // Future start stayed clamped at 0 across both ticks -> zero re-renders.
    expect(future.result).toBe(0)
    expect(future.renderCount).toBe(1)

    vi.advanceTimersByTime(1000)
    expect(active.result).toBe(3)
    expect(future.result).toBe(1)
    expect(future.renderCount).toBe(2)

    active.rerender({ s: BASE_TIME, l: false })
    future.rerender({ s: BASE_TIME + 2000, l: false })
    expect(vi.getTimerCount()).toBe(0)
    expect(fakeDoc.listeners.size).toBe(0)
  })

  it('pauses timers while hidden and updates immediately upon returning to visible', () => {
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')
    const recent = track(useRelativeTime, BASE_TIME)
    const threeDays = track(useRelativeTime, BASE_TIME - 3 * 86_400_000)
    const elapsed = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME,
      l: true
    })

    expect(vi.getTimerCount()).toBe(2)

    // Hide document: both timers stop immediately.
    fakeDoc.setVisibility('hidden')
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)

    // Advance 10 minutes while hidden: zero ticks and zero re-renders.
    vi.advanceTimersByTime(10 * 60_000)
    expect(recent.result).toBe('just now')
    expect(recent.renderCount).toBe(1)
    expect(elapsed.result).toBe(0)
    expect(elapsed.renderCount).toBe(1)
    expect(threeDays.renderCount).toBe(1)

    // Return to visible: immediate sync without waiting for the next interval tick.
    fakeDoc.setVisibility('visible')
    expect(recent.result).toBe('10m ago')
    expect(recent.renderCount).toBe(2)
    expect(elapsed.result).toBe(600)
    expect(elapsed.renderCount).toBe(2)
    // Unchanged relative row still skips re-rendering on visibility restore.
    expect(threeDays.result).toBe('3d ago')
    expect(threeDays.renderCount).toBe(1)
    expect(vi.getTimerCount()).toBe(2)

    // Normal ticking resumes afterward.
    vi.advanceTimersByTime(1000)
    expect(elapsed.result).toBe(601)
    expect(elapsed.renderCount).toBe(3)
  })

  it('starts zero timers when mounted while hidden and cleans up if unmounted while hidden', () => {
    fakeDoc.visibilityState = 'hidden'
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')

    const recent = track(useRelativeTime, BASE_TIME)
    const elapsed = track(({ s, l }: { s?: number; l?: boolean }) => useElapsed(s, l), {
      s: BASE_TIME,
      l: true
    })

    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(fakeDoc.listeners.size).toBe(2)

    vi.advanceTimersByTime(2 * 60_000)
    expect(recent.result).toBe('just now')
    expect(elapsed.result).toBe(0)

    // Restoring visibility starts the timers and syncs immediately.
    fakeDoc.setVisibility('visible')
    expect(recent.result).toBe('2m ago')
    expect(elapsed.result).toBe(120)
    expect(vi.getTimerCount()).toBe(2)

    // Hiding again and unmounting removes visibility listeners cleanly.
    fakeDoc.setVisibility('hidden')
    expect(vi.getTimerCount()).toBe(0)
    recent.unmount()
    elapsed.unmount()
    expect(fakeDoc.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up timer if the last subscriber unmounts during visibility restore', () => {
    let handle: MountedHook<number, string | null> | null = null
    handle = track((ts: number) => {
      const value = useRelativeTime(ts)
      if (value === '5m ago') handle?.unmount()
      return value
    }, BASE_TIME)

    fakeDoc.setVisibility('hidden')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(5 * 60_000)

    fakeDoc.setVisibility('visible')
    expect(vi.getTimerCount()).toBe(0)
    expect(fakeDoc.listeners.size).toBe(0)
  })

  it('switches cadence and active state cleanly in useVisibleNow', () => {
    const clock = track(
      ({ c, a }: { c: 'second' | 'relative'; a: boolean }) => useVisibleNow(c, a),
      { c: 'relative', a: true }
    )
    expect(clock.result).toBe(BASE_TIME)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(30_000)
    expect(clock.result).toBe(BASE_TIME + 30_000)

    clock.rerender({ c: 'second', a: true })
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(1000)
    expect(clock.result).toBe(BASE_TIME + 31_000)

    clock.rerender({ c: 'second', a: false })
    expect(vi.getTimerCount()).toBe(0)
    expect(fakeDoc.listeners.size).toBe(0)

    // Advance while inactive, then re-activate: immediately snaps to fresh Date.now().
    vi.advanceTimersByTime(45_000)
    clock.rerender({ c: 'relative', a: true })
    expect(clock.result).toBe(BASE_TIME + 76_000)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('keeps idle snapshots stable within render window and supports server rendering', () => {
    const first = track(
      ({ c, a }: { c: 'second' | 'relative'; a: boolean }) => useVisibleNow(c, a),
      { c: 'relative', a: false }
    )
    const initialNow = first.result

    // A few ms passing between render and commit does not destabilize idle getSnapshot.
    vi.setSystemTime(BASE_TIME + 15)
    first.rerender({ c: 'relative', a: false })
    expect(first.result).toBe(initialNow)

    function SsrProbe(): ReactElement {
      const rel = useRelativeTime(BASE_TIME - 120_000)
      const sec = useElapsed(BASE_TIME - 5000, true)
      const now = useVisibleNow('second', true)
      return createElement('span', null, `${rel}|${sec}|${now}`)
    }

    const html = renderToStaticMarkup(createElement(SsrProbe))
    expect(html).toContain('2m ago|5|')
  })
})
