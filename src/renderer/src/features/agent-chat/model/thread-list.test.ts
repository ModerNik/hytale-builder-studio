import { expect, it, vi } from 'vitest'
import type { AgentSession, PermissionAsk } from '@shared/api'
import { offState } from '@shared/constants'
import type { Thread } from './agent'
import type { Draft } from './drafts'

vi.mock('@/shared/api/studio', () => {
  const never = (): Promise<never> => new Promise(() => {})
  return {
    queryClient: { invalidateQueries: vi.fn(), getQueryData: vi.fn() },
    studio: {
      agent: { onMsg: vi.fn(), onState: vi.fn(), onAsk: vi.fn(), state: never, pending: never }
    }
  }
})
const { projectStatus, threadRows, threadStatus } = await import('./thread-list')

const thread = (id: string, over: Partial<Thread> = {}): Thread => ({
  id,
  build: 'tower',
  session: null,
  title: null,
  items: [],
  asks: [],
  suggestion: null,
  mode: 'default',
  state: offState('claude'),
  ...over
})
const ask = (kind?: PermissionAsk['kind']): PermissionAsk => ({ id: 'a', kind }) as PermissionAsk
const session = (id: string, modified: number): AgentSession => ({
  provider: 'claude',
  id,
  title: `Session ${id}`,
  tag: 'tower',
  modified
})
const draft = (id: string, over: Partial<Draft> = {}): Draft =>
  ({ id, build: 'tower', provider: 'claude', session: null, text: 'a stable', ...over }) as Draft
const none = { threads: {}, drafts: {}, settled: {}, unread: {} }

it('reports the most pressing status first', () => {
  const running = { ...offState('claude'), status: 'running' as const }
  const waiting = { ...offState('claude'), status: 'idle' as const, background: true }
  const done = { build: 'tower', outcome: 'done' as const }
  const status = (over: Partial<Thread>, unread?: typeof done): unknown =>
    threadStatus(thread('t', over), unread)
  expect(status({ state: running, asks: [ask('question'), ask('plan')] })).toBe('approval')
  expect(status({ state: running, asks: [ask('question')] })).toBe('input')
  expect(status({ state: running }, done)).toBe('working')
  expect(status({ sending: true })).toBe('working')
  expect(status({ state: waiting }, done)).toBe('waiting')
  expect(status({}, done)).toBe('done')
  expect(status({})).toBeNull()
})

it('lists each conversation of one build once, newest first', () => {
  const rows = threadRows('tower', [session('s1', 10), session('s2', 30), session('s3', 20)], {
    ...none,
    threads: {
      live: thread('live', { session: 's1', runEndedAt: 40 }),
      other: thread('other', { build: 'bridge', session: 's9' })
    },
    drafts: {
      d1: draft('d1'),
      d2: draft('d2', { session: 's3' }),
      d3: draft('d3', { build: 'bridge' })
    },
    settled: { 'claude:s3': true },
    unread: { 'claude:s2': { build: 'tower', outcome: 'failed' } }
  })
  expect(rows).toMatchObject([
    { key: 'd1', id: 'd1', ref: null, title: 'Draft · a stable', discardable: true },
    { key: 'claude:s1', id: 'live', title: 'Session s1', at: 40, discardable: false },
    { key: 'claude:s2', id: null, status: 'failed', settled: false },
    { key: 'claude:s3', title: 'Draft · a stable', settled: true }
  ])
})

it('keeps a chat that moves to another provider under its stored session until the new one starts', () => {
  const moved = thread('live', {
    from: { provider: 'claude', id: 's1' },
    state: offState('codex')
  })
  const marks = { settled: { 'claude:s1': true as const }, unread: {} }
  expect(
    threadRows('tower', [session('s1', 10)], { ...none, ...marks, threads: { live: moved } })
  ).toMatchObject([
    {
      key: 'claude:s1',
      id: 'live',
      ref: { provider: 'claude', id: 's1' },
      provider: 'codex',
      title: 'Session s1',
      settled: true,
      discardable: false
    }
  ])
})

it('sums up a project, including sessions that no thread shows', () => {
  const threads = {
    a: thread('a', { session: 's1' }),
    b: thread('b', { asks: [ask()] }),
    c: thread('c', { asks: [ask('question')], build: 'bridge' })
  }
  const unread = {
    'claude:s1': { build: 'tower', outcome: 'done' as const },
    'claude:s2': { build: 'mill', outcome: 'done' as const }
  }
  expect(projectStatus('tower', { threads, unread })).toEqual({ status: 'approval', count: 1 })
  expect(projectStatus('bridge', { threads, unread })).toEqual({ status: 'input', count: 1 })
  expect(projectStatus('mill', { threads, unread })).toEqual({ status: 'done', count: 1 })
  expect(projectStatus('empty', { threads, unread })).toBeNull()
})
