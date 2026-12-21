import { describe, expect, it } from 'vitest'
import type { AgentMsg } from '@shared/api'
import { sliceHistoryMessages } from './history-page'

function makeTurns(count: number): AgentMsg[] {
  const msgs: AgentMsg[] = []
  for (let i = 0; i < count; i++) {
    msgs.push({ type: 'user', id: `u-${i}`, text: `Turn ${i}`, point: `u-${i}` })
    msgs.push({
      type: 'tool',
      id: `t-${i}`,
      name: i % 3 === 0 ? 'Agent' : 'Read',
      input: i % 3 === 0 ? { subagent_type: 'critic' } : { file_path: 'build.py' },
      parent: null
    })
    if (i % 3 === 0) {
      msgs.push({ type: 'text', id: `sub-${i}`, parent: `t-${i}`, text: `Nested ${i}` })
    }
    msgs.push({ type: 'tool-result', id: `t-${i}`, text: `res-${i}`, error: false })
    msgs.push({ type: 'text', id: `a-${i}`, parent: null, text: `Reply ${i}` })
    msgs.push({ type: 'turn-end', id: `e-${i}`, text: 'done', error: false })
  }
  return msgs
}

describe('sliceHistoryMessages', () => {
  it('pages backward cleanly on turn boundaries and reconstructs the exact full history', () => {
    const all = makeTurns(10)
    const p1 = sliceHistoryMessages(all, { limit: 4 })
    expect(p1.hasMore).toBe(true)
    expect(p1.cursor).not.toBeNull()
    expect(p1.messages[0]).toMatchObject({ type: 'user', id: 'u-6' })
    expect(p1.messages.at(-1)).toMatchObject({ type: 'turn-end', id: 'e-9' })

    const p2 = sliceHistoryMessages(all, { cursor: p1.cursor, limit: 4 })
    expect(p2.hasMore).toBe(true)
    expect(p2.messages[0]).toMatchObject({ type: 'user', id: 'u-2' })
    expect(p2.messages.at(-1)).toMatchObject({ type: 'turn-end', id: 'e-5' })

    const p3 = sliceHistoryMessages(all, { cursor: p2.cursor, limit: 4 })
    expect(p3.hasMore).toBe(false)
    expect(p3.cursor).toBeNull()
    expect(p3.messages[0]).toMatchObject({ type: 'user', id: 'u-0' })
    expect(p3.messages.at(-1)).toMatchObject({ type: 'turn-end', id: 'e-1' })

    expect([...p3.messages, ...p2.messages, ...p1.messages]).toEqual(all)
  })

  it('keeps leading preamble notes attached to the earliest page and handles invalid cursors', () => {
    const msgs: AgentMsg[] = [
      { type: 'note', id: 'preamble', text: 'session started' },
      ...makeTurns(3)
    ]
    const p1 = sliceHistoryMessages(msgs, { limit: 2 })
    expect(p1.hasMore).toBe(true)
    expect(p1.messages[0]).toMatchObject({ type: 'user', id: 'u-1' })

    const p2 = sliceHistoryMessages(msgs, { cursor: p1.cursor, limit: 2 })
    expect(p2.hasMore).toBe(false)
    expect(p2.cursor).toBeNull()
    expect(p2.messages[0]).toMatchObject({ type: 'note', id: 'preamble' })
    expect([...p2.messages, ...p1.messages]).toEqual(msgs)

    expect(sliceHistoryMessages([], { limit: 10 })).toEqual({
      messages: [],
      cursor: null,
      hasMore: false
    })
    expect(sliceHistoryMessages(msgs, { cursor: '0' })).toEqual({
      messages: [],
      cursor: null,
      hasMore: false
    })
    expect(sliceHistoryMessages(msgs, { cursor: 'not-a-number' })).toEqual({
      messages: [],
      cursor: null,
      hasMore: false
    })
  })
})
