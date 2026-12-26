import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMsg, SessionRef } from '@shared/api'
import { batchDeltas } from './delta-batch'
import { ToolOutputStore } from './tool-output'

const tempDirs: string[] = []
function makeSpillDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hbs-tool-output-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ToolOutputStore', () => {
  it.each(['mcp__studio__ask_questions', 'ask_questions', 'request_user_input', 'AskUserQuestion'])(
    'keeps the answers of %s inline: the chat reads them back from the result',
    (name) => {
      const store = new ToolOutputStore({ inlineBytes: 16 })
      const msgs: AgentMsg[] = [
        { type: 'tool', id: 'q', name, input: {}, parent: null },
        { type: 'tool-result', id: 'q', text: 'a long answer '.repeat(20), error: false }
      ]
      expect(msgs.map((m) => store.compactMessage(m, { scope: 'live' }))).toEqual(msgs)
      expect(store.compactMessages(msgs, { scope: 'history' })).toEqual(msgs)
    }
  )

  it('keeps small tool results inline and offloads large outputs while retaining @hyb build events', () => {
    const store = new ToolOutputStore({ inlineBytes: 256 })
    const bigBuildLog = [
      '@hyb {"v":1,"event":"stage","name":"generate"}',
      ...Array.from({ length: 40 }, (_, i) => `info line ${i}: placing Rock_Stone_Brick batch`),
      '@hyb {"v":1,"event":"lint","counts":{"floating":2,"palette":18}}',
      '@hyb {"v":1,"event":"wrote","path":"builds/keep/out/keep_v2.prefab.json","shape":[16,20,16],"paste":[0,0,0]}',
      '@hyb {"v":1,"event":"sheet","path":"builds/keep/out/keep_v2_3d/sheet.png"}',
      '@hyb {"v":1,"event":"done","seconds":12.4}'
    ].join('\n')

    const msgs: AgentMsg[] = [
      {
        type: 'tool',
        id: 'small-1',
        name: 'Edit',
        input: { file_path: 'builds/keep/build.py' },
        parent: null
      },
      { type: 'tool-result', id: 'small-1', text: 'The file was updated.', error: false },
      {
        type: 'tool',
        id: 'build-1',
        name: 'Bash',
        input: { command: 'python builds/keep/build.py proto' },
        parent: null
      },
      { type: 'tool-result', id: 'build-1', text: bigBuildLog, error: false },
      {
        type: 'tool',
        id: 'read-1',
        name: 'Read',
        input: { file_path: 'src/shared/events.test.ts' },
        parent: null
      },
      {
        type: 'tool-result',
        id: 'read-1',
        text: `@hyb {"v":1,"event":"done","seconds":1}\n${'x'.repeat(500)}`,
        error: false
      }
    ]

    const rawBytes = Buffer.byteLength(JSON.stringify(msgs), 'utf8')
    const compacted = store.compactMessages(msgs, { scope: 'session:claude:s1' })
    const compactedBytes = Buffer.byteLength(JSON.stringify(compacted), 'utf8')

    expect(compacted[1]).toEqual(msgs[1])

    const buildRes = compacted[3]
    expect(buildRes.type).toBe('tool-result')
    if (buildRes.type === 'tool-result') {
      expect(buildRes.text).toBe('')
      expect(buildRes.output).toMatchObject({
        bytes: Buffer.byteLength(bigBuildLog, 'utf8'),
        chars: bigBuildLog.length,
        lines: 45,
        truncated: true
      })
      expect(buildRes.events?.map((e) => e.event)).toEqual([
        'stage',
        'lint',
        'wrote',
        'sheet',
        'done'
      ])
    }

    const readRes = compacted[5]
    expect(readRes.type).toBe('tool-result')
    if (readRes.type === 'tool-result') {
      expect(readRes.text).toBe('')
      expect(readRes.events).toBeUndefined()
      expect(readRes.output?.truncated).toBe(true)
    }

    expect(compactedBytes).toBeLessThan(rawBytes * 0.5)
  })

  it('reads chunked output with exact byte-for-byte fidelity including Unicode and CRLF', async () => {
    const store = new ToolOutputStore({ inlineBytes: 64 })
    const original = [
      'Line 1: café — 🧱 stone bricks\r\n',
      'Line 2: @hyb {"v":1,"event":"stage","name":"build"}\r\n',
      'Line 3: '.padEnd(400, 'αβγ') + '\n',
      'Line 4: final trailing line'
    ].join('')

    const compacted = store.compactMessage(
      { type: 'tool-result', id: 'u1', text: original, error: false },
      { scope: 'thread:t1', isBuild: false }
    )
    expect(compacted.type === 'tool-result' && compacted.output).toBeTruthy()
    const id = compacted.type === 'tool-result' ? compacted.output!.id : ''

    let reassembled = ''
    let offset = 0
    let guard = 0
    while (guard++ < 100) {
      const chunk = await store.read(id, { offset, limit: 73 })
      expect(chunk.offset).toBe(offset)
      expect(chunk.totalChars).toBe(original.length)
      expect(chunk.totalBytes).toBe(Buffer.byteLength(original, 'utf8'))
      reassembled += chunk.text
      offset += chunk.text.length
      if (!chunk.hasMore) break
    }

    expect(reassembled).toBe(original)
    expect(await store.readFull(id)).toBe(original)
  })

  it('evicts RAM cache to disk spill under memory pressure and preserves exact fidelity on reload', async () => {
    const spillDir = makeSpillDir()
    const store = new ToolOutputStore({
      inlineBytes: 32,
      maxMemoryBytes: 500,
      maxEntries: 2,
      spillDir
    })

    const payloads = Array.from({ length: 6 }, (_, i) => `output-${i}: ${'A'.repeat(200)}-${i}`)
    const ids: string[] = []
    for (let i = 0; i < payloads.length; i++) {
      const m = store.compactMessage(
        { type: 'tool-result', id: `t-${i}`, text: payloads[i], error: false },
        { scope: 'thread:t1', isBuild: false }
      )
      ids.push(m.type === 'tool-result' ? m.output!.id : '')
    }

    expect(store.stats().memoryBytes).toBeLessThanOrEqual(500)
    expect(store.stats().cachedEntries).toBeLessThanOrEqual(2)

    for (let cycle = 0; cycle < 5; cycle++) {
      for (let i = 0; i < ids.length; i++) {
        const full = await store.readFull(ids[i])
        expect(full).toBe(payloads[i])
        expect(store.stats().memoryBytes).toBeLessThanOrEqual(500)
      }
    }

    expect(readdirSync(spillDir).some((f) => f.endsWith('.log'))).toBe(true)

    store.dispose()
    expect(store.stats()).toEqual({
      entries: 0,
      cachedEntries: 0,
      memoryBytes: 0,
      spillEntries: 0,
      spillBytes: 0
    })
    expect(existsSync(spillDir)).toBe(false)
  })

  it('falls back to reloadFromSession when RAM cache evicts without disk spill', async () => {
    const ref: SessionRef = { provider: 'claude', id: '00000000-0000-4000-8000-000000000001' }
    const reload = vi.fn(
      async (_ref: SessionRef, toolId: string) => `reloaded:${toolId}:${'Z'.repeat(300)}`
    )
    const store = new ToolOutputStore({
      inlineBytes: 32,
      maxMemoryBytes: 350,
      maxEntries: 1,
      reloadFromSession: reload
    })

    const m1 = store.compactMessage(
      { type: 'tool-result', id: 't-old', text: `reloaded:t-old:${'Z'.repeat(300)}`, error: false },
      { scope: `session:claude:${ref.id}`, sessionRef: ref, isBuild: false }
    )
    store.compactMessage(
      { type: 'tool-result', id: 't-new', text: `new:${'Y'.repeat(300)}`, error: false },
      { scope: `session:claude:${ref.id}`, sessionRef: ref, isBuild: false }
    )

    const oldId = m1.type === 'tool-result' ? m1.output!.id : ''
    expect(await store.readFull(oldId)).toBe(`reloaded:t-old:${'Z'.repeat(300)}`)
    expect(reload).toHaveBeenCalledWith(ref, 't-old')
  })

  it('deduplicates re-registered (scope, toolId) entries and frees memory on clearScope', () => {
    const store = new ToolOutputStore({ inlineBytes: 32 })
    const a = store.compactMessage(
      { type: 'tool-result', id: 't1', text: 'x'.repeat(200), error: false },
      { scope: 'thread:a', isBuild: false }
    )
    const b = store.compactMessage(
      { type: 'tool-result', id: 't1', text: 'y'.repeat(250), error: false },
      { scope: 'thread:a', isBuild: false }
    )
    expect(
      a.type === 'tool-result' && b.type === 'tool-result' && a.output?.id === b.output?.id
    ).toBe(true)
    expect(store.stats().entries).toBe(1)
    expect(store.stats().memoryBytes).toBe(250)

    store.clearScope('thread:a')
    expect(store.stats().entries).toBe(0)
    expect(store.stats().memoryBytes).toBe(0)
  })

  it('preserves ordered text delta batching when compacting live agent and variant tool results', () => {
    vi.useFakeTimers()
    const sent: [string, unknown][] = []
    const batched = batchDeltas((ch, payload) => sent.push([ch, payload]), 50)
    const store = new ToolOutputStore({ inlineBytes: 64 })

    const emitLive = (
      channel: 'agent:msg' | 'variant:msg',
      scope: string,
      target: Record<string, string>,
      msg: AgentMsg
    ): void => {
      const compact = store.compactMessage(msg, { scope })
      batched(channel, { ...target, data: compact })
    }

    emitLive(
      'agent:msg',
      'thread:t1',
      { thread: 't1' },
      {
        type: 'text',
        id: 'live:',
        text: 'Building ',
        parent: null,
        delta: true
      }
    )
    emitLive(
      'agent:msg',
      'thread:t1',
      { thread: 't1' },
      {
        type: 'text',
        id: 'live:',
        text: 'tower...',
        parent: null,
        delta: true
      }
    )
    emitLive(
      'agent:msg',
      'thread:t1',
      { thread: 't1' },
      {
        type: 'tool',
        id: 'b1',
        name: 'Bash',
        input: { command: 'python builds/tower/build.py full' },
        parent: null
      }
    )
    emitLive(
      'agent:msg',
      'thread:t1',
      { thread: 't1' },
      {
        type: 'tool-result',
        id: 'b1',
        text: `@hyb {"v":1,"event":"done","seconds":4.2}\n${'log '.repeat(40)}`,
        error: false
      }
    )
    emitLive(
      'agent:msg',
      'thread:t1',
      { thread: 't1' },
      {
        type: 'text',
        id: 'live:after',
        text: 'Done!',
        parent: null,
        delta: true
      }
    )

    expect(sent.map(([, p]) => (p as { data: AgentMsg }).data.type)).toEqual([
      'text',
      'tool',
      'tool-result'
    ])
    expect((sent[0][1] as { data: Extract<AgentMsg, { type: 'text' }> }).data.text).toBe(
      'Building tower...'
    )
    const toolRes = (sent[2][1] as { data: Extract<AgentMsg, { type: 'tool-result' }> }).data
    expect(toolRes.text).toBe('')
    expect(toolRes.output?.truncated).toBe(true)
    expect(toolRes.events).toEqual([{ v: 1, event: 'done', seconds: 4.2 }])

    vi.advanceTimersByTime(50)
    expect(sent).toHaveLength(4)
    expect((sent[3][1] as { data: Extract<AgentMsg, { type: 'text' }> }).data.text).toBe('Done!')
    vi.useRealTimers()
  })
})
