import { describe, expect, it } from 'vitest'
import { claudeEvents } from '../../../../../main/agent/claude-events'
import { codexEvents, type CodexItem } from '../../../../../main/agent/codex-events'
import type { AgentMsg } from '@shared/api'
import {
  activity,
  appendTranscriptItem,
  buildTranscript,
  findToolById,
  jobSummary,
  patchUserPoint,
  prependOlderItems,
  reduce,
  reduceLive,
  TranscriptBuilder,
  type Item
} from './transcript'

// recorded shapes of SDK 0.3.311 messages, trimmed to the fields the reducer reads
const CHECK = '.venv/Scripts/python builds/narkina5/build.py check --x0 40 --sx 30'
const MSGS: Parameters<typeof claudeEvents>[0][] = [
  {
    type: 'system',
    subtype: 'init',
    session_id: '0b5e1f3a-1111-2222-3333-444455556666',
    model: 'claude-haiku-5-5',
    apiKeySource: 'ANTHROPIC_API_KEY',
    uuid: 'u0'
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u1',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Status says ' }
    }
  },
  {
    type: 'stream_event',
    parent_tool_use_id: null,
    uuid: 'u2',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'round 15.' }
    }
  },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u3',
    message: { id: 'msg1', content: [{ type: 'text', text: 'Status says round 15.' }] }
  },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u4',
    message: {
      id: 'msg1',
      content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: CHECK } }]
    }
  },
  {
    type: 'user',
    parent_tool_use_id: null,
    uuid: 'u5',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_bash',
          content: [
            {
              type: 'text',
              text: [
                '@hyb {"v":1,"event":"stage","name":"lint"}',
                'lint: floating 0, dark 2',
                '@hyb {"v":1,"event":"lint","counts":{"floating":0,"dark":2}}',
                '@hyb {"v":1,"event":"done","seconds":3.4}'
              ].join('\n')
            }
          ]
        }
      ]
    }
  },
  {
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u6',
    message: {
      id: 'msg2',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_task',
          name: 'Agent',
          input: { subagent_type: 'render-critic', description: 'critique' }
        }
      ]
    }
  },
  {
    type: 'assistant',
    parent_tool_use_id: 'toolu_task',
    uuid: 'u7',
    message: {
      id: 'msg3',
      content: [
        { type: 'text', text: '1. east frame thin' },
        { type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: 'x.png' } }
      ]
    }
  },
  {
    type: 'user',
    parent_tool_use_id: null,
    uuid: 'u8',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_task', content: 'verdict: fix first' }]
    }
  },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 12345,
    num_turns: 4,
    uuid: 'u9',
    total_cost_usd: 0.01
  }
]

const run = (msgs: Parameters<typeof claudeEvents>[0][]): Item[] =>
  msgs.flatMap(claudeEvents).reduce(reduce, [] as Item[])

describe('transcript', () => {
  it('streams text, then replaces it with the final message', () => {
    const live = run(MSGS.slice(0, 3))
    expect(live.at(-1)).toMatchObject({ kind: 'text', live: true, text: 'Status says round 15.' })
    const done = run(MSGS.slice(0, 4))
    expect(done.filter((i) => i.kind === 'text')).toEqual([
      { kind: 'text', id: 'u3:0', text: 'Status says round 15.', parent: null }
    ])
    expect(done[0]).toMatchObject({
      kind: 'note',
      text: expect.stringContaining('key from ANTHROPIC_API_KEY')
    })
  })

  it('turns a Bash run of build.py into a job card with its @hyb events', () => {
    const items = run(MSGS)
    const bash = items.find((i) => i.id === 'toolu_bash')
    expect(bash).toMatchObject({ kind: 'tool', name: 'Bash', error: false })
    const s = jobSummary(bash?.kind === 'tool' ? bash.events! : [])
    expect(s.lint?.counts).toEqual({ floating: 0, dark: 2 })
    expect(s.done?.seconds).toBe(3.4)
  })

  it('nests subagent items under their Agent call and fills its result', () => {
    const items = run(MSGS)
    const nested = items.filter(
      (i) => i.kind !== 'user' && i.kind !== 'note' && i.parent === 'toolu_task'
    )
    expect(nested.map((i) => i.id)).toEqual(['u7:0', 'toolu_read'])
    expect(items.find((i) => i.id === 'toolu_task')).toMatchObject({ result: 'verdict: fix first' })
    expect(items.at(-1)).toMatchObject({ kind: 'note', text: 'done in 12.3 s · 4 turns' })
  })

  it('shows stored user turns but not injected context', () => {
    const items = run([
      {
        type: 'user',
        parent_tool_use_id: null,
        uuid: 'a',
        message: { role: 'user', content: 'crown B, thicker frames' }
      },
      {
        type: 'user',
        parent_tool_use_id: null,
        uuid: 'b',
        message: { role: 'user', content: '<system-reminder>x</system-reminder>' }
      }
    ])
    expect(items).toEqual([
      { kind: 'user', id: 'a:0', text: 'crown B, thicker frames', point: 'a' }
    ])
  })

  it('flags a plan proposal, replacing its streamed text', () => {
    const msgs: AgentMsg[] = [
      { type: 'text', id: 'p1', text: '1. Walls', parent: null, delta: true },
      { type: 'text', id: 'p1', text: '1. Walls, 2. Roof', parent: null, plan: true }
    ]
    expect(msgs.reduce(reduce, [] as Item[])).toEqual([
      { kind: 'text', id: 'p1', text: '1. Walls, 2. Roof', parent: null, plan: true }
    ])
  })

  it('ignores suggestion messages so they stay out of the transcript history', () => {
    const base: Item[] = [{ kind: 'user', id: 'u1', text: 'hi' }]
    expect(reduce(base, { type: 'suggestion', id: 's1', text: 'Next step' })).toBe(base)
  })

  it('stamps live events via reduceLive and preserves timestamps across streamed replacement', () => {
    const t0 = 1_700_000_000_000
    let items = reduceLive(
      [],
      { type: 'text', id: 'live:', parent: null, text: 'Hi ', delta: true },
      t0
    )
    items = reduceLive(
      items,
      { type: 'text', id: 'live:', parent: null, text: 'there', delta: true },
      t0 + 1000
    )
    expect(items).toEqual([
      { kind: 'text', id: 'live:', parent: null, text: 'Hi there', live: true, timestamp: t0 }
    ])
    items = reduce(items, {
      type: 'text',
      id: 'final:0',
      parent: null,
      text: 'Hi there',
      replaceLive: true
    })
    expect(items).toEqual([
      { kind: 'text', id: 'final:0', parent: null, text: 'Hi there', timestamp: t0 }
    ])
  })
})

const HYB_OUT = [
  '@hyb {"v":1,"event":"stage","name":"lint"}',
  'lint: floating 0, dark 2',
  '@hyb {"v":1,"event":"lint","counts":{"floating":0,"dark":2}}',
  '@hyb {"v":1,"event":"done","seconds":3.4}'
].join('\n')

describe('buildTranscript & TranscriptBuilder', () => {
  it('matches reduce exactly on the recorded Claude SDK fixture', () => {
    const msgs = MSGS.flatMap(claudeEvents)
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))
    for (let i = 1; i <= MSGS.length; i++) {
      const slice = MSGS.slice(0, i).flatMap(claudeEvents)
      expect(buildTranscript(slice)).toEqual(slice.reduce(reduce, [] as Item[]))
    }
  })

  it('matches reduce exactly on recorded Codex items, streamed plans, tools and compaction', () => {
    const codexItems: [CodexItem, boolean][] = [
      [
        {
          type: 'userMessage',
          id: 'u-1',
          createdAt: 1_700_000_000,
          content: [{ type: 'text', text: 'Plan the keep walls' }]
        },
        true
      ],
      [{ type: 'commandExecution', id: 'cmd-1', command: CHECK, cwd: 'repo' }, false],
      [
        {
          type: 'commandExecution',
          id: 'cmd-1',
          command: CHECK,
          cwd: 'repo',
          aggregatedOutput: HYB_OUT,
          exitCode: 0,
          status: 'completed'
        },
        true
      ],
      [
        {
          type: 'mcpToolCall',
          id: 'mcp-1',
          server: 'studio',
          tool: 'show',
          arguments: { path: 'out/v1.lpf' },
          error: 'file missing',
          status: 'failed'
        },
        true
      ],
      [{ type: 'contextCompaction', id: 'cmp-1' }, true]
    ]
    const msgs: AgentMsg[] = [
      ...codexItems.flatMap(([item, done]) => codexEvents(item, done)),
      { type: 'text', id: 'plan-1', parent: null, text: '1. Stone ', delta: true, timestamp: 5000 },
      { type: 'text', id: 'plan-1', parent: null, text: 'walls', delta: true },
      ...codexEvents({ type: 'plan', id: 'plan-1', text: '1. Stone walls\n2. Timber roof' }, true),
      { type: 'turn-end', id: 'end-1', text: 'done', error: false }
    ]
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))
  })

  it('matches reduceLive step-by-step including nested subagent streams and timestamps', () => {
    const stream: [AgentMsg, number][] = [
      [{ type: 'user', id: 'u1', text: 'Inspect tower' }, 1000],
      [{ type: 'text', id: 'live:', parent: null, text: 'Checking ', delta: true }, 1100],
      [
        { type: 'tool', id: 'ag1', name: 'Agent', input: { description: 'critic' }, parent: null },
        1150
      ],
      [{ type: 'text', id: 'live:ag1', parent: 'ag1', text: 'Sub ', delta: true }, 1200],
      [{ type: 'text', id: 'live:ag1', parent: 'ag1', text: 'note', delta: true }, 1250],
      [{ type: 'text', id: 'sub-final', parent: 'ag1', text: 'Sub note', replaceLive: true }, 1300],
      [{ type: 'tool-result', id: 'ag1', text: 'looks good', error: false }, 1350],
      [{ type: 'text', id: 'live:', parent: null, text: 'now.', delta: true }, 1400],
      [
        { type: 'text', id: 'root-final', parent: null, text: 'Checking now.', replaceLive: true },
        1500
      ],
      [{ type: 'text', id: 'live:', parent: null, text: 'Dangling live', delta: true }, 1600],
      [{ type: 'turn-end', id: 'end1', text: 'done', error: false }, 1700]
    ]
    const builder = new TranscriptBuilder()
    let reduced: Item[] = []
    for (const [msg, now] of stream) {
      builder.pushLive(msg, now)
      reduced = reduceLive(reduced, msg, now)
      expect(builder.toItems()).toEqual(reduced)
    }
  })

  it('handles duplicate ids from turn-end, self-replacing live ids, tool replacements and snapshots', () => {
    const msgs: AgentMsg[] = [
      { type: 'suggestion', id: 's0', text: 'ignored' },
      { type: 'tool-result', id: 'missing', text: 'orphan', error: true },
      { type: 'tool', id: 'dup', name: 'Read', input: { file_path: 'a.py' }, parent: null },
      { type: 'text', id: 'live:', parent: null, text: 'Part 1', delta: true, timestamp: 10 },
      { type: 'turn-end', id: 'dup', text: 'first turn', error: false },
      { type: 'tool-result', id: 'dup', text: 'contents', error: false },
      { type: 'text', id: 'live:', parent: null, text: 'Replaced self', replaceLive: true },
      { type: 'turn-end', id: 'live:', text: 'colliding note', error: false },
      { type: 'text', id: 'final', parent: null, text: 'Clears all live:', replaceLive: true },
      { type: 'user', id: 'dup', text: 'replaces tool at first slot', timestamp: 42 },
      {
        type: 'tool-result',
        id: 'dup',
        text: 'should be ignored after non-tool replacement',
        error: true
      },
      { type: 'user', id: 'dup', text: 'keeps prior user timestamp' }
    ]
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))

    const initial: Item[] = [
      { kind: 'tool', id: 't1', name: 'Read', input: {}, parent: null },
      { kind: 'tool', id: 't1', name: 'Bash', input: { command: CHECK }, parent: null }
    ]
    const b = new TranscriptBuilder(initial)
    const snap1 = b.toItems()
    b.push({ type: 'note', id: 't1', text: 'replaces first t1' })
    b.push({ type: 'tool-result', id: 't1', text: HYB_OUT, error: false })
    const expected = [
      { type: 'note', id: 't1', text: 'replaces first t1' } as AgentMsg,
      { type: 'tool-result', id: 't1', text: HYB_OUT, error: false } as AgentMsg
    ].reduce(reduce, initial)
    expect(b.toItems()).toEqual(expected)
    expect(snap1).toEqual(initial)
    expect(buildTranscript([])).toEqual([])
  })

  it('matches reduce across a 200-turn mixed history with subagents, deltas, plans and build runs', () => {
    const msgs: AgentMsg[] = []
    for (let i = 0; i < 200; i++) {
      const t = 1_700_000_000_000 + i * 1000
      msgs.push({ type: 'user', id: `u-${i}`, text: `Turn ${i}`, point: `u-${i}`, timestamp: t })
      msgs.push({ type: 'suggestion', id: `sug-${i}`, text: 'skip me' })
      msgs.push({
        type: 'text',
        id: 'live:',
        parent: null,
        text: 'Draft ',
        delta: true,
        timestamp: t + 10
      })
      msgs.push({ type: 'text', id: 'live:', parent: null, text: `${i}`, delta: true })
      msgs.push({ type: 'text', id: `a-${i}`, parent: null, text: `Draft ${i}`, replaceLive: true })
      if (i % 4 === 0) {
        msgs.push({
          type: 'tool',
          id: `bash-${i}`,
          name: 'Bash',
          input: { command: CHECK },
          parent: null
        })
        msgs.push({ type: 'tool-result', id: `bash-${i}`, text: HYB_OUT, error: false })
      } else if (i % 4 === 1) {
        msgs.push({
          type: 'tool',
          id: `ag-${i}`,
          name: 'Agent',
          input: { subagent_type: 'critic' },
          parent: null
        })
        msgs.push({
          type: 'text',
          id: `live:ag-${i}`,
          parent: `ag-${i}`,
          text: 'Reviewing',
          delta: true,
          timestamp: t + 20
        })
        msgs.push({
          type: 'tool',
          id: `sub-${i}`,
          name: 'Read',
          input: { file_path: 'x.png' },
          parent: `ag-${i}`
        })
        msgs.push({ type: 'tool-result', id: `sub-${i}`, text: 'png', error: false })
        msgs.push({
          type: 'text',
          id: `sub-t-${i}`,
          parent: `ag-${i}`,
          text: 'Done',
          replaceLive: true
        })
        msgs.push({ type: 'tool-result', id: `ag-${i}`, text: 'ok', error: false })
      } else if (i % 4 === 2) {
        msgs.push({
          type: 'text',
          id: `plan-${i}`,
          parent: null,
          text: 'Plan ',
          delta: true,
          timestamp: t + 30
        })
        msgs.push({ type: 'text', id: `plan-${i}`, parent: null, text: `Plan ${i}`, plan: true })
      } else {
        msgs.push({
          type: 'text',
          id: 'live:',
          parent: null,
          text: 'Unfinished stream',
          delta: true
        })
      }
      msgs.push({ type: 'turn-end', id: `end-${i}`, text: 'Turn complete', error: i % 10 === 9 })
    }
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))
  })

  it('retains pre-extracted build events and lazy output refs on compacted tool results', () => {
    const output = {
      id: 'out-build-1',
      bytes: 48_000,
      chars: 48_000,
      lines: 900,
      truncated: true as const
    }
    const msgs: AgentMsg[] = [
      { type: 'tool', id: 'b1', name: 'Bash', input: { command: CHECK }, parent: null },
      {
        type: 'tool-result',
        id: 'b1',
        text: '',
        error: false,
        events: [
          { v: 1, event: 'stage', name: 'lint' },
          {
            v: 1,
            event: 'wrote',
            path: 'builds/castle/out/v2.prefab.json',
            shape: [16, 20, 16],
            paste: [0, 0, 0]
          },
          { v: 1, event: 'done', seconds: 9.4 }
        ],
        output
      }
    ]
    const built = buildTranscript(msgs)
    expect(built).toEqual(msgs.reduce(reduce, [] as Item[]))
    expect(built).toHaveLength(1)
    const tool = built[0]
    expect(tool.kind).toBe('tool')
    if (tool.kind === 'tool') {
      expect(tool.result).toBe('')
      expect(tool.output).toEqual(output)
      expect(jobSummary(tool.events ?? []).done).toEqual({ v: 1, event: 'done', seconds: 9.4 })
      expect(jobSummary(tool.events ?? []).wrote).toEqual({
        v: 1,
        event: 'wrote',
        path: 'builds/castle/out/v2.prefab.json',
        shape: [16, 20, 16],
        paste: [0, 0, 0]
      })
    }
    expect(activity(built, 0)).toBe('Thinking')
  })

  it('preserves exact parity with unindexed reference semantics across non-tail replaceLive, snapshot branching, and helpers', () => {
    const refReduce = (items: Item[], m: AgentMsg): Item[] => {
      if (m.type === 'suggestion') return items
      if (m.type === 'tool-result') {
        const at = items.findIndex((x) => x.kind === 'tool' && x.id === m.id)
        if (at < 0) return items
        const t = items[at] as Extract<Item, { kind: 'tool' }>
        return items.with(at, {
          ...t,
          result: m.text,
          error: m.error,
          events: m.events ?? undefined,
          ...(m.output ? { output: m.output } : {})
        })
      }
      if (m.type === 'text') {
        const liveId = `live:${m.parent ?? ''}`
        const liveItem = m.replaceLive
          ? (items.find((x) => x.kind === 'text' && x.id === liveId) as
              Extract<Item, { kind: 'text' }> | undefined)
          : undefined
        const kept = m.replaceLive ? items.filter((x) => x.id !== liveId) : items
        const at = kept.findIndex((x) => x.id === m.id)
        const prev = kept[at]
        const timestamp =
          m.timestamp ?? (prev?.kind === 'text' ? prev.timestamp : undefined) ?? liveItem?.timestamp
        const item: Item = {
          kind: 'text',
          id: m.id,
          parent: m.parent,
          text: m.delta && prev?.kind === 'text' ? prev.text + m.text : m.text,
          ...(m.delta ? { live: true } : {}),
          ...(m.plan ? { plan: true } : {}),
          ...(timestamp !== undefined ? { timestamp } : {})
        }
        return at < 0 ? [...kept, item] : kept.with(at, item)
      }
      if (m.type === 'turn-end') {
        return [
          ...items.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)),
          { kind: 'note', id: m.id, text: m.text, error: m.error }
        ]
      }
      const at = items.findIndex((x) => x.id === m.id)
      const prev = items[at]
      const item: Item =
        m.type === 'tool'
          ? { kind: 'tool', id: m.id, name: m.name, input: m.input, parent: m.parent }
          : m.type === 'user'
            ? {
                kind: 'user',
                id: m.id,
                text: m.text,
                ...(m.point ? { point: m.point } : {}),
                ...(m.timestamp !== undefined
                  ? { timestamp: m.timestamp }
                  : prev?.kind === 'user' && prev.timestamp !== undefined
                    ? { timestamp: prev.timestamp }
                    : {})
              }
            : { kind: 'note', id: m.id, text: m.text, error: m.error }
      return at < 0 ? [...items, item] : items.with(at, item)
    }

    const events: [AgentMsg, number][] = [
      [{ type: 'user', id: 'u1', text: 'Start' }, 100],
      [{ type: 'text', id: 'dup', parent: null, text: 'First dup' }, 110],
      [{ type: 'text', id: 'live:', parent: null, text: 'Root draft ', delta: true }, 120],
      [{ type: 'tool', id: 'ag1', name: 'Agent', input: {}, parent: null }, 130],
      [{ type: 'text', id: 'live:ag1', parent: 'ag1', text: 'Sub draft', delta: true }, 140],
      [{ type: 'turn-end', id: 'dup', text: 'colliding note', error: false }, 150],
      [
        { type: 'tool', id: 'after', name: 'Read', input: { file_path: 'a.py' }, parent: null },
        160
      ],
      [{ type: 'text', id: 'live:', parent: null, text: 'more', delta: true }, 170],
      [{ type: 'text', id: 'root-final', parent: null, text: 'Root done', replaceLive: true }, 180],
      [{ type: 'tool-result', id: 'after', text: 'read ok', error: false }, 190],
      [{ type: 'tool-result', id: 'nonexistent', text: 'noop', error: true }, 195],
      [{ type: 'text', id: 'sub-final', parent: 'ag1', text: 'Sub done', replaceLive: true }, 200],
      [{ type: 'tool-result', id: 'ag1', text: 'ag ok', error: false }, 210],
      [{ type: 'text', id: 'live:', parent: null, text: 'Trailing live', delta: true }, 220],
      [{ type: 'turn-end', id: 'end-2', text: 'finished', error: false }, 230]
    ]

    let indexed: Item[] = []
    let expected: Item[] = []
    let branchPoint: Item[] = []
    let expectedBranchPoint: Item[] = []
    for (let i = 0; i < events.length; i++) {
      const [msg, now] = events[i]
      const before = indexed
      indexed = reduceLive(indexed, msg, now)
      if (msg.type === 'tool-result' && msg.id === 'nonexistent') {
        expect(indexed).toBe(before)
      }
      const stamped =
        msg.type === 'user' && msg.timestamp === undefined
          ? { ...msg, timestamp: now }
          : msg.type === 'text' && msg.timestamp === undefined
            ? {
                ...msg,
                timestamp:
                  (
                    expected.find(
                      (x) =>
                        x.kind === 'text' &&
                        x.id === (msg.replaceLive ? `live:${msg.parent ?? ''}` : msg.id)
                    ) as Extract<Item, { kind: 'text' }> | undefined
                  )?.timestamp ?? now
              }
            : msg
      expected = refReduce(expected, stamped)
      expect(indexed).toEqual(expected)
      if (i === 7) {
        branchPoint = indexed
        expectedBranchPoint = expected
      }
    }

    const altMsg: AgentMsg = { type: 'tool-result', id: 'after', text: 'alt branch', error: false }
    expect(reduce(branchPoint, altMsg)).toEqual(refReduce(expectedBranchPoint, altMsg))
    expect(findToolById(indexed, 'after')).toMatchObject({ id: 'after', result: 'read ok' })
    expect(findToolById(indexed, 'missing')).toBeUndefined()

    const unindexed: Item[] = [{ kind: 'tool', id: 'raw', name: 'Read', input: {}, parent: null }]
    expect(findToolById(unindexed, 'raw')).toBe(unindexed[0])
  })

  it('preserves warm index across appendTranscriptItem, patchUserPoint, and deduplicates prependOlderItems', () => {
    let items = buildTranscript([
      { type: 'user', id: 'u-2', text: 'Turn 2', timestamp: 200 },
      { type: 'tool', id: 't-2', name: 'Read', input: { file_path: 'b.py' }, parent: null }
    ])
    items = appendTranscriptItem(items, { kind: 'user', id: 'u-3', text: 'Turn 3', timestamp: 300 })
    items = patchUserPoint(items, 'u-3', 'cp-3')
    expect(items.at(-1)).toMatchObject({ kind: 'user', id: 'u-3', point: 'cp-3' })
    items = reduceLive(items, { type: 'tool-result', id: 't-2', text: 'ok', error: false }, 310)
    expect(findToolById(items, 't-2')).toMatchObject({ id: 't-2', result: 'ok' })

    const older: Item[] = [
      { kind: 'user', id: 'u-1', text: 'Turn 1', timestamp: 100 },
      { kind: 'user', id: 'u-2', text: 'Turn 2 duplicate', timestamp: 200 }
    ]
    const mergedIndexed = prependOlderItems(older, items)
    expect(mergedIndexed.map((x) => x.id)).toEqual(['u-1', 'u-2', 't-2', 'u-3'])

    const coldCurrent = items.slice()
    const mergedCold = prependOlderItems(older, coldCurrent)
    expect(mergedCold.map((x) => x.id)).toEqual(['u-1', 'u-2', 't-2', 'u-3'])

    const allDup = [{ kind: 'user' as const, id: 'u-2', text: 'Turn 2' }]
    expect(prependOlderItems(allDup, items)).toBe(items)
    expect(prependOlderItems(allDup, coldCurrent)).toBe(coldCurrent)
    expect(prependOlderItems([], items)).toBe(items)
  })

  it('isolates TranscriptBuilder after finish(), handles tail replaceLive into an existing id, and patches duplicate user points', () => {
    const b = new TranscriptBuilder()
    b.push({ type: 'tool', id: 't1', name: 'Read', input: {}, parent: null })
    b.push({ type: 'text', id: 'live:', parent: null, text: 'draft', delta: true, timestamp: 10 })
    const built = b.finish()
    expect(b.toItems()).toEqual([])
    const afterLive = reduceLive(
      built,
      { type: 'text', id: 't1', parent: null, text: 'replaces earlier id', replaceLive: true },
      20
    )
    expect(afterLive).toEqual([
      { kind: 'text', id: 't1', parent: null, text: 'replaces earlier id', timestamp: 10 }
    ])
    expect(findToolById(afterLive, 't1')).toBeUndefined()

    b.push({ type: 'note', id: 'n1', text: 'fresh after finish' })
    expect(b.toItems()).toEqual([{ kind: 'note', id: 'n1', text: 'fresh after finish' }])
    expect(findToolById(built, 't1')).toMatchObject({ kind: 'tool', id: 't1' })

    const base = buildTranscript([
      { type: 'note', id: 'dup-u', text: 'colliding note' },
      { type: 'tool', id: 'only-tool', name: 'Read', input: {}, parent: null }
    ])
    expect(patchUserPoint(base, 'missing', 'cp-0')).toBe(base)
    expect(patchUserPoint(base, 'only-tool', 'cp-0')).toBe(base)
    const withDupUser = appendTranscriptItem(base, {
      kind: 'user',
      id: 'dup-u',
      text: 'second item with dup id'
    })
    const patched = patchUserPoint(withDupUser, 'dup-u', 'cp-dup')
    expect(patched[0]).toEqual({ kind: 'note', id: 'dup-u', text: 'colliding note' })
    expect(patched[2]).toEqual({
      kind: 'user',
      id: 'dup-u',
      text: 'second item with dup id',
      point: 'cp-dup'
    })
  })
})

describe('activity', () => {
  const tool = (name: string, input: Record<string, unknown> = {}, result?: string): Item => ({
    kind: 'tool',
    id: name,
    name,
    input,
    parent: null,
    result
  })
  it.each([
    [[], 0, 'Thinking'],
    [[tool('Edit')], 0, 'Editing'],
    [[tool('Bash', { command: 'ls' })], 0, 'Running'],
    [[tool('Bash', { command: CHECK })], 0, 'Building'],
    [[tool('Grep')], 0, 'Searching'],
    [[tool('AskUserQuestion')], 0, 'Asking'],
    [[tool('ExitPlanMode')], 0, 'Planning'],
    [[tool('mcp__studio__request_review')], 0, 'Waiting for review'],
    [[tool('mcp__other__thing')], 0, 'Working'],
    [[tool('Edit', {}, 'ok')], 0, 'Thinking'],
    [[{ kind: 'text', id: 't', text: 'Hi', parent: null, live: true }], 0, 'Writing'],
    [[tool('Edit')], 1, 'Waiting for you']
  ] as [Item[], number, string][])('%j with %i asks reads %s', (items, asks, label) => {
    expect(activity(items, asks)).toBe(label)
  })
})
