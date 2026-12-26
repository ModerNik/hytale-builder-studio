import { describe, expect, it } from 'vitest'
import { activityRows, endsWithReply, type ActivityOptions } from './activity-rows'
import { buildTranscript, type Item } from './transcript'
import { projectTranscript } from './virtual'

const T = 1_800_000_000_000
const user = (id: string, at = 0, steer?: 'read'): Item => ({
  kind: 'user',
  id,
  text: id,
  timestamp: T + at * 1000,
  ...(steer && { steer })
})
const text = (id: string, more: Partial<Extract<Item, { kind: 'text' }>> = {}): Item => ({
  kind: 'text',
  id,
  parent: null,
  text: id,
  ...more
})
const thought = (id: string): Item => text(id, { thought: true })
const tool = (id: string, more: Partial<Extract<Item, { kind: 'tool' }>> = {}): Item => ({
  kind: 'tool',
  id,
  name: 'Bash',
  input: { command: 'ls' },
  parent: null,
  result: '',
  ...more
})
const note = (id: string, text: string, error = false): Item => ({ kind: 'note', id, text, error })

/** Rows as short strings: an item's id, a group's step ids, a fold's label. */
function show(items: Item[], o: Partial<ActivityOptions> = {}): string[] {
  const { rows } = activityRows(projectTranscript(items, new Set()).rows, {
    working: false,
    open: new Set(),
    ...o
  })
  return rows.map((r) => {
    if (r.type === 'item') return r.item.id + (r.footer ? '*' : '')
    if (r.type === 'steps')
      return `${r.live ? 'live' : 'steps'}(${r.steps.map((s) => s.id).join()})`
    if (r.type === 'fold') return `[${r.label}]`
    return r.type === 'working' ? 'working' : r.label
  })
}

describe('activity rows', () => {
  const turn = [user('u'), thought('h'), tool('a'), text('mid'), tool('b'), tool('c')]

  it('folds a finished turn down to its answer and opens it again', () => {
    const items = [...turn, text('end'), note('n', 'done in 72 s · 2 turns')]
    expect(show(items)).toEqual(['u', '[Worked for 1m 12s]', 'end*'])
    expect(show(items, { open: new Set(['fold:u']) })).toEqual([
      'u',
      '[Worked for 1m 12s]',
      'steps(h,a)',
      'mid',
      'steps(b,c)',
      'end*'
    ])
    // nothing folded away: no fold line
    expect(show([user('u'), text('end'), note('n', 'completed')])).toEqual(['u', 'end*'])
  })

  it('keeps shown renders on their own when the turn folds', () => {
    const renders = tool('r', { name: 'show_sheet', input: { paths: ['builds/a/out/iso_se.png'] } })
    expect(show([user('u'), tool('a'), renders, tool('b'), text('end')])).toEqual([
      'u',
      '[Worked]',
      'r',
      'end*'
    ])
  })

  it('takes the time from the messages when the provider reports none', () => {
    const end = text('end', { timestamp: T + 5000 })
    expect(show([user('u'), tool('a'), end])).toContain('[Worked for 5s]')
    expect(show([user('u'), tool('a'), text('end')])).toContain('[Worked]')
  })

  it('shows the running turn as it goes and keeps its group in place', () => {
    const working = { working: true }
    expect(show([user('u')], working)).toEqual(['u', 'working', 'Thinking'])
    expect(show(turn, working)).toEqual(['u', 'working', 'steps(h,a)', 'mid', 'live(b,c)'])
    // a permission waits: nothing moves
    expect(show(turn, { ...working, asking: true }).at(-1)).toBe('steps(b,c)')
    expect(show([...turn, text('t', { live: true })], working).at(-1)).toBe('t')
    const agent = tool('ag', { name: 'Agent', result: undefined })
    expect(show([user('u'), agent], working).at(-1)).toBe('Waiting for the subagent')

    const key = (id: string): string | undefined =>
      activityRows(projectTranscript([user('u'), thought(id)], new Set()).rows, {
        working: true,
        open: new Set()
      }).rows.at(-1)?.key
    expect(key('live::thought')).toBe(key('final'))
  })

  it('leaves a stopped turn open until the next one', () => {
    const stopped = [user('u'), tool('a'), tool('b'), note('s', 'Stopped')]
    expect(show(stopped)).toEqual(['u', 'steps(a,b)', 's'])
    expect(show([...stopped, user('u2')], { working: true })).toEqual([
      'u',
      '[You stopped this response]',
      'u2',
      'working',
      'Thinking'
    ])
  })

  it('runs a /compact below the turn before it, which stays as it was', () => {
    const o = { working: true, compacting: true }
    const done = [...turn, text('end'), note('n', 'done in 72 s · 2 turns')]
    const finished = ['u', '[Worked for 1m 12s]', 'end*']
    expect(show(done, o)).toEqual([...finished, 'working'])
    const cut = [user('u'), tool('a'), tool('b', { result: undefined }), note('s', 'Stopped')]
    expect(show(cut, o)).toEqual(['u', 'steps(a,b)', 's', 'working'])
    expect(show([], o)).toEqual(['working'])

    // only the working row is active, so the cut-off call does not run again; its clock is the compaction's
    const view = activityRows(projectTranscript(cut, new Set()).rows, {
      ...o,
      startedAt: T,
      open: new Set()
    })
    expect(view.activeFrom).toBe(3)
    expect(view.rows[3]).toMatchObject({ type: 'working', since: T })
  })

  it('leaves a /compact out of the time of the turn before it', () => {
    const at = (item: Item, s: number): Item => ({ ...item, timestamp: T + s * 1000 })
    const compacted = at(note('c', 'context compacted'), 7200)
    const work = [user('u'), at(tool('a'), 10), at(text('end'), 300)]
    const codex = [...work, at(note('n', 'completed'), 300), compacted]
    expect(show([...codex, at(note('n2', 'completed'), 7205)])).toContain('[Worked for 5m 00s]')
    // Claude reopened from history: the turn itself has no end
    const claude = [...work, compacted, at(note('n', 'done in 12 s · 1 turns'), 7212)]
    expect(show(claude)).toContain('[Worked for 5m 00s]')
    const steered = [...work, user('s', 310, 'read'), at(tool('b'), 320), at(text('end2'), 330)]
    expect(
      show([...steered, at(note('n', 'completed'), 330), compacted, note('n2', 'completed')])
    ).toContain('[Continued for 20s]')

    // a failed turn ended as well
    const failed = [user('u'), at(tool('a'), 10), at(note('e', 'stopped: error', true), 300)]
    expect(show([...failed, compacted, at(note('n', 'done in 12 s · 1 turns'), 7212)])).toContain(
      '[Worked for 5m 00s]'
    )
    // an error the turn went on from does not hide the turn's own time
    const steerFailed = [...work, note('e', 'Could not send', true)]
    expect(show([...steerFailed, note('n', 'done in 72 s · 2 turns')])).toContain(
      '[Worked for 1m 12s]'
    )

    // a compaction in the middle of the turn is part of it
    const auto = [user('u'), at(tool('a'), 10), at(note('c', 'context compacted'), 40)]
    expect(show([...auto, at(note('s', 'Stopped'), 50), user('u2')])).toContain(
      '[You stopped after 50s]'
    )
    const resumed = [...auto, text('end'), note('n', 'done in 72 s · 2 turns')]
    expect(show(resumed)).toContain('[Worked for 1m 12s]')
  })

  it('never folds away errors, answers to questions, finished drafts or the last compaction', () => {
    const items = [
      user('u'),
      note('c1', 'context compacted'),
      tool('a'),
      note('e', 'error: overloaded', true),
      tool('q', { name: 'AskUserQuestion' }),
      tool('job', {
        events: [{ v: 1, event: 'wrote', path: 'p', shape: [1, 1, 1], paste: [0, 0, 0] }]
      }),
      note('c2', 'context compacted'),
      text('end'),
      tool('late')
    ]
    expect(show(items)).toEqual(['u', '[Worked]', 'e', 'q', 'job', 'c2', 'end*', 'late'])
  })

  it('folds the work after a steer below it, and keeps the answer the steer replied to', () => {
    const long = text('x'.repeat(130))
    const items = [
      user('u'),
      tool('a'),
      long,
      user('s', 10, 'read'),
      tool('b', { timestamp: T + 30_000 }),
      text('end')
    ]
    expect(show(items)).toEqual([
      'u',
      '[Worked for 30s]',
      long.id,
      's',
      '[Continued for 20s]',
      'end*'
    ])
  })

  it('keeps an answer that ended its turn when background work reports after it', () => {
    const long = text('x'.repeat(130))
    const report = text('y'.repeat(300))
    const wake = [thought('h'), tool('b'), text('mid'), tool('c'), report]
    const done = (id: string): Item => note(id, 'done in 5 s · 2 turns')
    expect(show([user('u'), tool('a'), long, done('n1'), ...wake, done('n2')])).toEqual([
      'u',
      '[Worked for 10s]',
      long.id,
      `${report.id}*`
    ])
    // the same reply in the middle of one turn is narration
    expect(show([user('u'), tool('a'), long, ...wake, done('n')])).toEqual([
      'u',
      '[Worked for 5s]',
      `${report.id}*`
    ])
  })

  it('keeps a long answer that only bookkeeping and a short sign-off followed', () => {
    const long = text('x'.repeat(600))
    const ending = (between: Item): string[] =>
      show([user('u'), tool('a'), long, between, text('end')])
    const kept = ['u', '[Worked]', long.id, 'end*']
    expect(ending(tool('t', { name: 'TodoWrite' }))).toEqual(kept)
    expect(ending(tool('l', { name: 'mcp__studio__log_round' }))).toEqual(kept)
    // real work in between makes it narration
    expect(ending(tool('b'))).toEqual(['u', '[Worked]', 'end*'])
  })

  it("knows a subagent's own items already hold its report", () => {
    expect(endsWithReply([tool('a'), text('report'), thought('h')])).toBe(true)
    expect(endsWithReply([text('narration'), tool('a')])).toBe(false)
    expect(endsWithReply([])).toBe(false)
  })

  it('works on what the reducer builds', () => {
    const items = buildTranscript([
      { type: 'user', id: 'u', text: 'hi' },
      { type: 'tool', id: 'a', name: 'Read', input: {}, parent: null },
      { type: 'tool-result', id: 'a', text: '', error: false },
      { type: 'text', id: 'r', parent: null, text: 'Done' },
      { type: 'turn-end', id: 'n', text: 'end_turn' }
    ])
    expect(show(items)).toEqual(['u', '[Worked]', 'r*'])
  })
})
