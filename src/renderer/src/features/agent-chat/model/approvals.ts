import type { Draft } from '@/entities/review/model/review'

export type PendingApproval =
  | { kind: 'thread'; threadId: string; build: string | null; count: number }
  | { kind: 'variant'; build: string; lane: string; count: number }
  | { kind: 'review'; build: string; requestId: string; count: 1 }

export interface ApprovalSources {
  activeThreadId: string
  threads: Record<string, { id: string; build: string | null; asks: readonly unknown[] }>
  variants: Record<string, { lanes: Record<string, { asks: readonly unknown[] }> }> // by build
  reviews: Record<string, Pick<Draft, 'requestId'>>
}

/**
 * Collects all pending agent approvals across chat threads, variant lanes, and review requests,
 * ordered so the current build (and active thread) come first.
 */
export function collectPendingApprovals(
  sources: ApprovalSources,
  currentBuild: string | null
): PendingApproval[] {
  const items: PendingApproval[] = []
  const priority = (item: PendingApproval): number => {
    const sameBuild = currentBuild !== null && item.build === currentBuild
    if (item.kind === 'thread' && item.threadId === sources.activeThreadId && sameBuild) return 0
    if (item.kind === 'thread' && sameBuild) return 1
    if (item.kind === 'variant' && sameBuild) return 2
    if (item.kind === 'review' && sameBuild) return 3
    if (item.kind === 'thread' && item.threadId === sources.activeThreadId) return 4
    if (item.kind === 'thread') return 5
    if (item.kind === 'variant') return 6
    return 7
  }

  for (const thread of Object.values(sources.threads)) {
    if (thread.asks.length > 0) {
      items.push({
        kind: 'thread',
        threadId: thread.id,
        build: thread.build,
        count: thread.asks.length
      })
    }
  }

  for (const [build, { lanes }] of Object.entries(sources.variants)) {
    for (const [lane, state] of Object.entries(lanes)) {
      if (state.asks.length > 0) {
        items.push({
          kind: 'variant',
          build,
          lane,
          count: state.asks.length
        })
      }
    }
  }

  for (const [build, draft] of Object.entries(sources.reviews)) {
    if (draft.requestId) {
      items.push({
        kind: 'review',
        build,
        requestId: draft.requestId,
        count: 1
      })
    }
  }

  return items.sort((a, b) => priority(a) - priority(b))
}

export function totalPendingApprovals(sources: ApprovalSources): number {
  let total = 0
  for (const thread of Object.values(sources.threads)) total += thread.asks.length
  for (const { lanes } of Object.values(sources.variants)) {
    for (const lane of Object.values(lanes)) total += lane.asks.length
  }
  for (const draft of Object.values(sources.reviews)) {
    if (draft.requestId) total += 1
  }
  return total
}

export function nextPendingApproval(
  sources: ApprovalSources,
  currentBuild: string | null
): PendingApproval | null {
  return collectPendingApprovals(sources, currentBuild)[0] ?? null
}
