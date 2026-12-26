import { describe, expect, it } from 'vitest'
import {
  collectPendingApprovals,
  nextPendingApproval,
  totalPendingApprovals,
  type ApprovalSources
} from './approvals'

const emptySources = (): ApprovalSources => ({
  activeThreadId: 't1',
  threads: {},
  variants: {},
  reviews: {}
})

describe('pending approvals aggregation', () => {
  it('returns empty and 0 when no approvals are pending', () => {
    const s = emptySources()
    expect(totalPendingApprovals(s)).toBe(0)
    expect(collectPendingApprovals(s, 'castle')).toEqual([])
    expect(nextPendingApproval(s, 'castle')).toBeNull()
  })

  it('prioritizes current build active thread, sibling thread, variant lane, review, then other builds', () => {
    const s: ApprovalSources = {
      activeThreadId: 't-active',
      threads: {
        't-other-build': { id: 't-other-build', build: 'tower', asks: [{ id: 'a1' }] },
        't-sibling': { id: 't-sibling', build: 'castle', asks: [{ id: 'a2' }, { id: 'a3' }] },
        't-active': { id: 't-active', build: 'castle', asks: [{ id: 'a4' }] }
      },
      variants: {
        harbor: { lanes: { B: { asks: [{ id: 'v2' }] } } },
        castle: { lanes: { A: { asks: [] }, B: { asks: [{ id: 'v1' }] } } }
      },
      reviews: {
        tower: { requestId: 'rev-tower' },
        castle: { requestId: 'rev-castle' }
      }
    }

    expect(totalPendingApprovals(s)).toBe(8)
    const ordered = collectPendingApprovals(s, 'castle')
    expect(ordered).toEqual([
      { kind: 'thread', threadId: 't-active', build: 'castle', count: 1 },
      { kind: 'thread', threadId: 't-sibling', build: 'castle', count: 2 },
      { kind: 'variant', build: 'castle', lane: 'B', count: 1 },
      { kind: 'review', build: 'castle', requestId: 'rev-castle', count: 1 },
      { kind: 'thread', threadId: 't-other-build', build: 'tower', count: 1 },
      { kind: 'variant', build: 'harbor', lane: 'B', count: 1 },
      { kind: 'review', build: 'tower', requestId: 'rev-tower', count: 1 }
    ])
    expect(nextPendingApproval(s, 'castle')).toEqual(ordered[0])
  })

  it('falls back cleanly to other builds when current build has no pending approvals', () => {
    const s: ApprovalSources = {
      activeThreadId: 't1',
      threads: {},
      variants: {
        harbor: { lanes: { A: { asks: [{ id: 'v1' }] } } }
      },
      reviews: {
        bridge: { requestId: 'rev-1' }
      }
    }

    expect(totalPendingApprovals(s)).toBe(2)
    expect(nextPendingApproval(s, 'castle')).toEqual({
      kind: 'variant',
      build: 'harbor',
      lane: 'A',
      count: 1
    })
  })
})
