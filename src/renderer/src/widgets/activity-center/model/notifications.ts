import type { JobState } from '@shared/api'
import type { RuntimeRunStatus } from '@/entities/availability/model/runtime'

const MAX_KEYS = 500

/**
 * Deduplicates background notifications across concurrent work, replayed IPC snapshots,
 * cancellation/error races, and component remounts.
 */
export class NotificationDeduper {
  private readonly seen = new Set<string>()
  private readonly terminalJobs = new Set<number>()
  private readonly terminalRuntimes = new Set<number>()
  private readonly activeReviews = new Set<string>()

  private remember(set: Set<string>, key: string): boolean {
    if (set.has(key)) return false
    set.add(key)
    if (set.size > MAX_KEYS) {
      const oldest = set.values().next().value
      if (oldest !== undefined) set.delete(oldest)
    }
    return true
  }

  shouldNotify(key: string): boolean {
    return this.remember(this.seen, key)
  }

  forget(key: string): void {
    this.seen.delete(key)
  }

  /** Allows at most one terminal toast per job ID (ignoring duplicate end or post-cancel races). */
  markJobTerminal(jobId: number, state: JobState): boolean {
    if (state === 'running') return false
    if (this.terminalJobs.has(jobId)) return false
    this.terminalJobs.add(jobId)
    if (this.terminalJobs.size > MAX_KEYS) {
      const oldest = this.terminalJobs.values().next().value
      if (oldest !== undefined) this.terminalJobs.delete(oldest)
    }
    return true
  }

  /** Seeds already-finished jobs hydrated on startup so they never fire retroactive toasts. */
  seedTerminalJobs(jobIds: Iterable<number>): void {
    for (const id of jobIds) this.terminalJobs.add(id)
  }

  /** Allows at most one terminal toast per runtime setup runId. */
  markRuntimeTerminal(runId: number, status: RuntimeRunStatus): boolean {
    if (runId <= 0 || status === 'idle' || status === 'running') return false
    if (this.terminalRuntimes.has(runId)) return false
    this.terminalRuntimes.add(runId)
    if (this.terminalRuntimes.size > MAX_KEYS) {
      const oldest = this.terminalRuntimes.values().next().value
      if (oldest !== undefined) this.terminalRuntimes.delete(oldest)
    }
    return true
  }

  /** Deduplicates overlapping review.pending() hydration and live review.onRequest events. */
  markReviewRequested(requestId: string): boolean {
    if (!requestId) return true
    return this.remember(this.activeReviews, requestId)
  }

  forgetReview(requestId: string): void {
    this.activeReviews.delete(requestId)
  }

  reset(): void {
    this.seen.clear()
    this.terminalJobs.clear()
    this.terminalRuntimes.clear()
    this.activeReviews.clear()
  }
}

export const activityNotifier = new NotificationDeduper()
