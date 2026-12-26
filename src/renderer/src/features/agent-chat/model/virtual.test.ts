import { beforeEach, describe, expect, it } from 'vitest'
import { clearAllReadingPositions, clearReadingPosition } from './reading-position'
import type { Item } from './transcript'
import {
  captureAnchor,
  computePrependScrollTop,
  computeResizeScrollDelta,
  computeVirtualMetrics,
  computeVirtualWindow,
  createTranscriptProjector,
  createVirtualMetricsCalculator,
  estimateRowHeight,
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
  it('shows just the interactive card while the provider tool waits, then its history row', () => {
    const project = createTranscriptProjector()
    const quiz: Item = {
      kind: 'tool',
      id: 'provider-call',
      name: 'ask_questions',
      input: {},
      parent: null
    }
    const open = new Set(['studio-ask'])
    expect(project([quiz], open).rows).toHaveLength(0)
    expect(project([{ ...quiz, result: 'answered' }], open).rows.map((r) => r.key)).toEqual([
      'provider-call'
    ])
  })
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

  it('reuses unchanged ProjectedRow, childrenByParent, and indexByKey references across live updates and prepends', () => {
    const base = makeConversation(10)
    const emptyAsks = new Set<string>()
    const project = createTranscriptProjector()

    const p0 = project(base, emptyAsks)
    expect(project(base, new Set())).toBe(p0)

    const withLive: Item[] = [
      ...base,
      { kind: 'text', id: 'live:', parent: null, text: 'Draft ', live: true }
    ]
    const p1 = project(withLive, emptyAsks)
    expect(p1).toEqual(projectTranscript(withLive, emptyAsks))
    for (let i = 0; i < p0.rows.length; i++) expect(p1.rows[i]).toBe(p0.rows[i])
    expect(p1.childrenByParent).toBe(p0.childrenByParent)

    const afterDelta = withLive.with(withLive.length - 1, {
      kind: 'text',
      id: 'live:',
      parent: null,
      text: 'Draft updated with more text',
      live: true
    })
    const p2 = project(afterDelta, emptyAsks)
    expect(p2).toEqual(projectTranscript(afterDelta, emptyAsks))
    for (let i = 0; i < p1.rows.length - 1; i++) expect(p2.rows[i]).toBe(p1.rows[i])
    expect(p2.rows.at(-1)).not.toBe(p1.rows.at(-1))
    expect(p2.childrenByParent).toBe(p1.childrenByParent)
    expect(p2.indexByKey).toBe(p1.indexByKey)

    const toolIdx = afterDelta.findIndex((x) => x.kind === 'tool' && x.id === 'ed-3')
    const afterToolResult = afterDelta.with(toolIdx, {
      ...(afterDelta[toolIdx] as Extract<Item, { kind: 'tool' }>),
      result: 'updated result'
    })
    const p3 = project(afterToolResult, emptyAsks)
    expect(p3).toEqual(projectTranscript(afterToolResult, emptyAsks))
    expect(p3.indexByKey).toBe(p2.indexByKey)
    expect(p3.childrenByParent).toBe(p2.childrenByParent)
    const toolRowIdx = p3.indexByKey.get('ed-3')!
    for (let i = 0; i < p3.rows.length; i++) {
      if (i === toolRowIdx) expect(p3.rows[i]).not.toBe(p2.rows[i])
      else expect(p3.rows[i]).toBe(p2.rows[i])
    }

    const afterReplaceLive = afterToolResult.with(afterToolResult.length - 1, {
      kind: 'text',
      id: 'a-10',
      parent: null,
      text: 'Finalized text'
    })
    const p4 = project(afterReplaceLive, emptyAsks)
    expect(p4).toEqual(projectTranscript(afterReplaceLive, emptyAsks))
    for (let i = 0; i < p3.rows.length - 1; i++) expect(p4.rows[i]).toBe(p3.rows[i])
    expect(p4.childrenByParent).toBe(p3.childrenByParent)
    expect(p4.indexByKey.has('live:')).toBe(false)
    expect(p4.indexByKey.get('a-10')).toBe(p4.rows.length - 1)

    const liveBeforeEnd: Item[] = [
      ...afterReplaceLive,
      { kind: 'text', id: 'live:', parent: null, text: 'Trailing', live: true }
    ]
    const p5a = project(liveBeforeEnd, emptyAsks)
    const afterTurnEnd: Item[] = [
      ...liveBeforeEnd.slice(0, -1),
      { kind: 'text', id: 'live:', parent: null, text: 'Trailing', live: false },
      { kind: 'note', id: 'end-10', text: 'Done' }
    ]
    const p5b = project(afterTurnEnd, emptyAsks)
    expect(p5b).toEqual(projectTranscript(afterTurnEnd, emptyAsks))
    for (let i = 0; i < p5a.rows.length - 1; i++) expect(p5b.rows[i]).toBe(p5a.rows[i])
    expect(p5b.childrenByParent).toBe(p5a.childrenByParent)

    const withNestedAppend: Item[] = [
      ...afterTurnEnd,
      { kind: 'text', id: 'sub-extra-0', parent: 'ag-0', text: 'Extra critic note' }
    ]
    const p6 = project(withNestedAppend, emptyAsks)
    expect(p6).toEqual(projectTranscript(withNestedAppend, emptyAsks))
    expect(p6.childrenByParent.get('ag-0')).not.toBe(p5b.childrenByParent.get('ag-0'))
    expect(p6.childrenByParent.get('ag-5')).toBe(p5b.childrenByParent.get('ag-5'))
    for (let i = 0; i < p6.rows.length; i++) expect(p6.rows[i]).toBe(p5b.rows[i])

    const prepended = [...makeConversation(3, 100), ...withNestedAppend]
    const p7 = project(prepended, emptyAsks)
    expect(p7).toEqual(projectTranscript(prepended, emptyAsks))
    expect(p7.childrenByParent.get('ag-0')).toBe(p6.childrenByParent.get('ag-0'))
    expect(p7.childrenByParent.get('ag-5')).toBe(p6.childrenByParent.get('ag-5'))
    const shift = p7.rows.length - p6.rows.length
    for (let i = 0; i < p6.rows.length; i++) {
      expect(p7.rows[shift + i]).toBe(p6.rows[i])
    }

    const mutableAsks = new Set<string>(['ask-1'])
    const itemsWithAsk: Item[] = [
      ...base.slice(0, 4),
      { kind: 'tool', id: 'ask-1', name: 'ExitPlanMode', input: {}, parent: null }
    ]
    const pAsk1 = projectTranscript(itemsWithAsk, mutableAsks)
    expect(pAsk1.indexByKey.has('ask-1')).toBe(false)
    mutableAsks.delete('ask-1')
    const pAsk2 = projectTranscript(itemsWithAsk, mutableAsks, pAsk1)
    expect(pAsk2.indexByKey.has('ask-1')).toBe(true)
    for (let i = 0; i < pAsk1.rows.length; i++) expect(pAsk2.rows[i]).toBe(pAsk1.rows[i])
  })

  it('matches fresh computeVirtualMetrics incrementally across deltas, appends, shrinks, and height changes', () => {
    const calc = createVirtualMetricsCalculator()
    const base = makeConversation(10)
    const p0 = projectTranscript(base, new Set())
    const heights = new Map<string, number>([[p0.rows.at(-1)!.key, 80]])

    const m0 = calc(p0.rows, heights)
    expect(m0).toEqual(computeVirtualMetrics(p0.rows, heights))

    const updatedLast = base.with(base.length - 1, {
      kind: 'note',
      id: base.at(-1)!.id,
      text: 'Updated note'
    })
    const p1 = projectTranscript(updatedLast, new Set(), p0)
    const m1 = calc(p1.rows, heights)
    expect(m1).toBe(m0)

    const appended: Item[] = [
      ...updatedLast,
      { kind: 'text', id: 'tail-new', parent: null, text: 'Hi' }
    ]
    const p2 = projectTranscript(appended, new Set(), p1)
    const m2 = calc(p2.rows, heights)
    expect(m2).toEqual(computeVirtualMetrics(p2.rows, heights))

    const p3 = projectTranscript(base, new Set(), p2)
    const m3 = calc(p3.rows, heights)
    expect(m3).toEqual(computeVirtualMetrics(p3.rows, heights))
  })

  it('handles in-place nested child updates, non-tail subagent replaceLive, and colliding key renames with exact parity', () => {
    const project = createTranscriptProjector()
    const emptyAsks = new Set<string>()
    const items0: Item[] = [
      { kind: 'tool', id: 'ag-1', name: 'Agent', input: { subagent_type: 'critic' }, parent: null },
      { kind: 'text', id: 'live:ag-1', parent: 'ag-1', text: 'Draft ', live: true },
      { kind: 'tool', id: 'sub-1', name: 'Read', input: { file_path: 'a.py' }, parent: 'ag-1' },
      { kind: 'tool', id: 'ag-2', name: 'Agent', input: { subagent_type: 'scout' }, parent: null },
      { kind: 'text', id: 'other', parent: 'ag-2', text: 'Unchanged' }
    ]
    const p0 = project(items0, emptyAsks)

    const items1 = items0.with(1, {
      kind: 'text',
      id: 'live:ag-1',
      parent: 'ag-1',
      text: 'Draft updated',
      live: true
    })
    const p1 = project(items1, emptyAsks)
    expect(p1).toEqual(projectTranscript(items1, emptyAsks))
    expect(p1.rows).toBe(p0.rows)
    expect(p1.indexByKey).toBe(p0.indexByKey)
    expect(p1.childrenByParent.get('ag-1')).not.toBe(p0.childrenByParent.get('ag-1'))
    expect(p1.childrenByParent.get('ag-2')).toBe(p0.childrenByParent.get('ag-2'))

    const items2: Item[] = [
      items1[0],
      items1[2],
      { kind: 'text', id: 'sub-final', parent: 'ag-1', text: 'Draft updated' },
      items1[3],
      items1[4]
    ]
    const p2 = project(items2, emptyAsks)
    expect(p2).toEqual(projectTranscript(items2, emptyAsks))
    expect(p2.childrenByParent.get('ag-2')).toBe(p1.childrenByParent.get('ag-2'))

    const colliding0: Item[] = [
      { kind: 'note', id: 'x', text: 'first' },
      { kind: 'note', id: 'x', text: 'second' },
      { kind: 'note', id: 'x#1', text: 'third' }
    ]
    const colliding1 = colliding0.with(2, { kind: 'note', id: 'z', text: 'third renamed' })
    const pc0 = projectTranscript(colliding0, emptyAsks)
    const pc1 = projectTranscript(colliding1, emptyAsks, pc0)
    expect(pc1).toEqual(projectTranscript(colliding1, emptyAsks))
    expect(pc1.indexByKey.get('x#1')).toBe(1)
    expect(pc1.indexByKey.get('z')).toBe(2)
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

describe('estimateRowHeight', () => {
  it('reserves extra height for Markdown images in assistant replies', () => {
    const plain = estimateRowHeight({ kind: 'text', id: 'a1', parent: null, text: 'Two views:' })
    const withImages = estimateRowHeight({
      kind: 'text',
      id: 'a2',
      parent: null,
      text: 'Two views:\n![A](builds/end/out/a.png)\n![B](builds/end/out/b.png)'
    })
    expect(withImages).toBeGreaterThan(plain + 200)
  })
})
