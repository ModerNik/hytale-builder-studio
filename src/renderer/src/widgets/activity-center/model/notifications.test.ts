import { describe, expect, it } from 'vitest'
import { NotificationDeduper } from './notifications'

describe('NotificationDeduper', () => {
  it('allows at most one terminal notification per job even across duplicate ends or post-cancel races', () => {
    const deduper = new NotificationDeduper()
    expect(deduper.markJobTerminal(10, 'running')).toBe(false)
    expect(deduper.markJobTerminal(10, 'canceled')).toBe(true)
    expect(deduper.markJobTerminal(10, 'failed')).toBe(false)
    expect(deduper.markJobTerminal(10, 'canceled')).toBe(false)

    expect(deduper.markJobTerminal(11, 'done')).toBe(true)
    expect(deduper.markJobTerminal(11, 'done')).toBe(false)
  })

  it('prevents retroactive toasts for already-finished jobs hydrated at startup', () => {
    const deduper = new NotificationDeduper()
    deduper.seedTerminalJobs([1, 2])
    expect(deduper.markJobTerminal(1, 'done')).toBe(false)
    expect(deduper.markJobTerminal(2, 'failed')).toBe(false)
    expect(deduper.markJobTerminal(3, 'done')).toBe(true)
  })

  it('deduplicates overlapping review.pending() and review.onRequest events and resets on close', () => {
    const deduper = new NotificationDeduper()
    expect(deduper.markReviewRequested('rev-1')).toBe(true)
    expect(deduper.markReviewRequested('rev-1')).toBe(false)
    deduper.forgetReview('rev-1')
    expect(deduper.markReviewRequested('rev-1')).toBe(true)
  })

  it('deduplicates runtime setup completion and failure notifications by runId', () => {
    const deduper = new NotificationDeduper()
    expect(deduper.markRuntimeTerminal(0, 'done')).toBe(false)
    expect(deduper.markRuntimeTerminal(1, 'running')).toBe(false)
    expect(deduper.markRuntimeTerminal(1, 'done')).toBe(true)
    expect(deduper.markRuntimeTerminal(1, 'done')).toBe(false)
    expect(deduper.markRuntimeTerminal(2, 'failed')).toBe(true)
  })
})
