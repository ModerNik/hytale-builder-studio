/** Faster actions finish without a flash of the spinner. */
export const SPINNER_DELAY = 150

/**
 * Follows what a click handler returned. For a promise: calls `show` if it still runs after
 * SPINNER_DELAY and `done` when it settles, and returns true. Anything else returns false.
 */
export function trackPending(result: unknown, show: () => void, done: () => void): boolean {
  if (!(result instanceof Promise)) return false
  const timer = setTimeout(show, SPINNER_DELAY)
  // a rejection still surfaces as unhandled, as it would without the tracking
  void result.finally(() => {
    clearTimeout(timer)
    done()
  })
  return true
}
