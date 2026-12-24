import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SPINNER_DELAY, trackPending } from './pending'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test('a slow promise shows the spinner until it settles', async () => {
  const show = vi.fn()
  const done = vi.fn()
  let finish = (): void => {}
  expect(trackPending(new Promise<void>((r) => (finish = r)), show, done)).toBe(true)
  expect(show).not.toHaveBeenCalled()
  vi.advanceTimersByTime(SPINNER_DELAY)
  expect(show).toHaveBeenCalledOnce()
  expect(done).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalledOnce()
})

test('a fast promise never shows it, and a plain value is not tracked', async () => {
  const show = vi.fn()
  const done = vi.fn()
  trackPending(Promise.resolve(), show, done)
  await vi.advanceTimersByTimeAsync(SPINNER_DELAY * 2)
  expect(show).not.toHaveBeenCalled()
  expect(done).toHaveBeenCalledOnce()
  expect(trackPending(undefined, show, done)).toBe(false)
})
