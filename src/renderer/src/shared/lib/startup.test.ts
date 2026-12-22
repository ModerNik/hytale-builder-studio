import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  STARTUP_MARKS,
  markStartupOnce,
  readStartupTimings,
  scheduleFirstUsableFrame
} from './startup'

afterEach(() => {
  performance.clearMarks()
  vi.unstubAllGlobals()
})

describe('startup waterfall instrumentation', () => {
  it('records each startup mark at most once', () => {
    const first = markStartupOnce(STARTUP_MARKS.rendererEntry)
    expect(first).toBeTypeOf('number')
    const second = markStartupOnce(STARTUP_MARKS.rendererEntry)
    expect(second).toBe(first)
    expect(performance.getEntriesByName(STARTUP_MARKS.rendererEntry)).toHaveLength(1)
  })

  it('schedules first usable frame on a double rAF and supports cancellation', () => {
    const queue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      queue.push(cb)
      return queue.length
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      if (id > 0 && id <= queue.length) queue[id - 1] = () => {}
    })

    const onMarked = vi.fn()
    const cancel = scheduleFirstUsableFrame(onMarked)
    expect(queue).toHaveLength(1)
    cancel()
    queue.shift()?.(16)
    expect(onMarked).not.toHaveBeenCalled()
    expect(performance.getEntriesByName(STARTUP_MARKS.firstUsableFrame)).toHaveLength(0)

    scheduleFirstUsableFrame(onMarked)
    expect(queue).toHaveLength(1)
    queue.shift()?.(16)
    expect(performance.getEntriesByName(STARTUP_MARKS.firstUsableFrame)).toHaveLength(0)
    expect(queue).toHaveLength(1)
    queue.shift()?.(32)
    expect(onMarked).toHaveBeenCalledTimes(1)
    expect(performance.getEntriesByName(STARTUP_MARKS.firstUsableFrame)).toHaveLength(1)
  })

  it('reads recorded marks alongside preload timing', () => {
    markStartupOnce(STARTUP_MARKS.rendererEntry)
    markStartupOnce(STARTUP_MARKS.shellMounted)
    markStartupOnce(STARTUP_MARKS.galleryReady)
    const timings = readStartupTimings({ startMs: 1.5, endMs: 3.25, durationMs: 1.75 })
    expect(timings.preload).toEqual({ startMs: 1.5, endMs: 3.25, durationMs: 1.75 })
    expect(timings.rendererEntryMs).toBeTypeOf('number')
    expect(timings.shellMountedMs).toBeTypeOf('number')
    expect(timings.galleryReadyMs).toBeTypeOf('number')
  })
})
