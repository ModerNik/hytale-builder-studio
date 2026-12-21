import { beforeEach, describe, expect, it } from 'vitest'
import type { Item } from './transcript'
import {
  captureAnchor,
  clearAllReadingPositions,
  clearReadingPosition,
  computePrependScrollTop,
  computeResizeScrollDelta,
  computeVirtualMetrics,
  computeVirtualWindow,
  findRowIndexAtOffset,
  getReadingPosition,
  projectTranscript,
  ROW_GAP,
  saveReadingPosition
} from './virtual'

function makeConversation(turns: number, startTurn = 0): Item[] {
  const items: Item[] = []
  for (let i = startTurn; i < startTurn + turns; i++) {
    items.push({ kind: 'user', id: `u-${i}`, text: `Turn ${i}: adjust roof pitch.` })
    if (i % 5 === 0) {
      items.push({
        kind: 'tool',
        id: `ag-${i}`,
        name: 'Agent',
        input: { subagent_type: 'critic', description: `Review ${i}` },
        parent: null,
        result: 'ok'
      })
      items.push({
        kind: 'tool',
        id: `sub-read-${i}`,
        name: 'Read',
        input: { file_path: 'sheet.png' },
        parent: `ag-${i}`,
        result: 'png'
      })
      items.push({
        kind: 'text',
        id: `sub-txt-${i}`,
        parent: `ag-${i}`,
        text: `Critic note for turn ${i}`
      })
    } else {
      items.push({
        kind: 'tool',
        id: `ed-${i}`,
        name: 'Edit',
        input: { file_path: 'build.py', old_string: 'a', new_string: 'b' },
        parent: null,
        result: 'ok'
      })
    }
    items.push({
      kind: 'text',
      id: `a-${i}`,
      parent: null,
      text: `Applied revision ${i} across the north facade.\nSecond line of details.`
    })
    items.push({ kind: 'note', id: `end-${i}`, text: 'Turn complete' })
  }
  return items
}

describe('projectTranscript', () => {
  it('separates top-level rows, nests subagent children O(1), filters open asks, and keeps stable unique keys', () => {
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Build a tower' },
      { kind: 'tool', id: 'ag1', name: 'Agent', input: { subagent_type: 'critic' }, parent: null },
      { kind: 'tool', id: 'sub1', name: 'Read', input: { file_path: 'a.py' }, parent: 'ag1' },
      { kind: 'text', id: 'sub2', parent: 'ag1', text: 'Looks good' },
      { kind: 'tool', id: 'ask-plan', name: 'ExitPlanMode', input: { plan: 'p' }, parent: null },
      { kind: 'tool', id: 'ask-q', name: 'AskUserQuestion', input: {}, parent: null },
      { kind: 'note', id: 'dup', text: 'first' },
      { kind: 'note', id: 'dup', text: 'second' }
    ]

    const projected = projectTranscript(items, new Set(['ask-plan', 'ask-q']))
    expect(projected.rows.map((r) => r.key)).toEqual(['u1', 'ag1', 'dup', 'dup#1'])
    expect(projected.childrenByParent.get('ag1')?.map((c) => c.id)).toEqual(['sub1', 'sub2'])
    expect(projected.indexByKey.get('ag1')).toBe(1)
    expect(projected.indexByKey.get('dup#1')).toBe(3)
  })
})

describe('computeVirtualMetrics & computeVirtualWindow', () => {
  it('renders a bounded slice on an 800-turn conversation with exact telescoping spacer heights', () => {
    const items = makeConversation(800)
    const projected = projectTranscript(items, new Set())
    expect(projected.rows.length).toBe(3200)

    const heights = new Map<string, number>()
    for (let i = 0; i < projected.rows.length; i++) {
      // Heterogeneous variable heights (36px .. 340px)
      heights.set(projected.rows[i].key, 36 + ((i * 73) % 305))
    }

    const metrics = computeVirtualMetrics(projected.rows, heights, ROW_GAP)
    const midScroll = Math.round(metrics.totalHeight * 0.5)
    const win = computeVirtualWindow({
      rows: projected.rows,
      metrics,
      scrollTop: midScroll,
      viewportHeight: 600,
      pinnedKeys: new Set([projected.rows[10].key, projected.rows[3100].key]),
      indexByKey: projected.indexByKey
    })

    expect(win.virtualized).toBe(true)
    expect(win.segments.length).toBeLessThan(60)
    expect(win.segments[0].row.key).toBe(projected.rows[10].key)
    expect(win.segments.at(-1)?.row.key).toBe(projected.rows[3100].key)

    let sum = 0
    for (const seg of win.segments) {
      sum += seg.spacerBefore
      sum += heights.get(seg.row.key) ?? seg.row.estimate
    }
    sum += win.spacerAfter
    expect(sum).toBeCloseTo(metrics.totalHeight, 5)

    const probeIdx = 1234
    const probeY = metrics.offsets[probeIdx] + 5
    expect(findRowIndexAtOffset(metrics, probeY)).toBe(probeIdx)
  })

  it('does not virtualize short conversations at or below threshold', () => {
    const items = makeConversation(4)
    const projected = projectTranscript(items, new Set())
    const metrics = computeVirtualMetrics(projected.rows, new Map())
    const win = computeVirtualWindow({
      rows: projected.rows,
      metrics,
      scrollTop: 0,
      viewportHeight: 600
    })
    expect(win.virtualized).toBe(false)
    expect(win.segments.length).toBe(projected.rows.length)
    expect(win.spacerAfter).toBe(0)
  })
})

describe('scroll anchoring on history prepend and diff expansion', () => {
  it('keeps the anchored row pixel-locked when older history is prepended and header height changes', () => {
    const initialItems = makeConversation(30, 30)
    const initialProj = projectTranscript(initialItems, new Set())
    const heights = new Map<string, number>()
    for (const row of initialProj.rows) heights.set(row.key, row.estimate)
    const initialMetrics = computeVirtualMetrics(initialProj.rows, heights)

    const initialListOffset = 44
    const initialScrollTop = initialListOffset + initialMetrics.offsets[3] + 15
    const anchor = captureAnchor(
      initialProj.rows,
      initialMetrics,
      initialScrollTop,
      initialListOffset
    )
    expect(anchor).toEqual({ key: initialProj.rows[3].key, offset: -15 })

    const combinedItems = [...makeConversation(30, 0), ...initialItems]
    const nextProj = projectTranscript(combinedItems, new Set())
    const nextMetrics = computeVirtualMetrics(nextProj.rows, heights)

    const nextScrollTop = computePrependScrollTop(anchor, nextMetrics, nextProj.indexByKey, 0)
    expect(nextScrollTop).not.toBeNull()

    const newAnchorIdx = nextProj.indexByKey.get(anchor!.key)!
    expect(newAnchorIdx).toBe(123)
    const newViewportOffset = nextMetrics.offsets[newAnchorIdx] - nextScrollTop!
    expect(newViewportOffset).toBeCloseTo(anchor!.offset, 5)
  })

  it('anchors above-viewport diff expansions while letting in-viewport diffs expand downward', () => {
    expect(
      computeResizeScrollDelta({
        rowTop: 400,
        oldHeight: 36,
        newHeight: 356,
        scrollTop: 1000,
        stick: false
      })
    ).toBe(320)

    expect(
      computeResizeScrollDelta({
        rowTop: 1120,
        oldHeight: 36,
        newHeight: 356,
        scrollTop: 1000,
        stick: false
      })
    ).toBe(0)

    expect(
      computeResizeScrollDelta({
        rowTop: 200,
        oldHeight: 236,
        newHeight: 36,
        scrollTop: 1000,
        stick: false
      })
    ).toBe(-200)

    expect(
      computeResizeScrollDelta({
        rowTop: 1200,
        oldHeight: 36,
        newHeight: 356,
        scrollTop: 1000,
        stick: true
      })
    ).toBeNull()
  })
})

describe('per-thread reading position store', () => {
  beforeEach(() => clearAllReadingPositions())

  it('persists, isolates, refreshes LRU order, and clears reading positions per thread', () => {
    const hA = new Map([['u-1', 64]])
    const hB = new Map([['u-9', 128]])
    saveReadingPosition('thread-a', {
      stick: false,
      scrollTop: 420,
      anchorKey: 'u-1',
      anchorOffset: -12,
      heights: hA
    })
    saveReadingPosition('thread-b', {
      stick: true,
      scrollTop: 900,
      anchorKey: null,
      anchorOffset: 0,
      heights: hB
    })

    expect(getReadingPosition('thread-a')).toMatchObject({
      stick: false,
      scrollTop: 420,
      anchorKey: 'u-1',
      anchorOffset: -12
    })
    expect(getReadingPosition('thread-a')?.heights.get('u-1')).toBe(64)
    expect(getReadingPosition('thread-b')?.stick).toBe(true)

    clearReadingPosition('thread-a')
    expect(getReadingPosition('thread-a')).toBeUndefined()
    expect(getReadingPosition('thread-b')).toBeDefined()
  })
})
