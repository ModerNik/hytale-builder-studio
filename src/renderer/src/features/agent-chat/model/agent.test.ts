import { beforeEach, expect, it, vi } from 'vitest'
import { type AgentMsg, type AgentState, type ThreadEvent } from '@shared/api'
import { CAPABILITIES } from '@shared/constants'

const OFF: AgentState = {
  provider: 'claude',
  capabilities: CAPABILITIES.claude,
  build: null,
  sessionId: null,
  status: 'off',
  background: false,
  mode: 'default',
  model: null,
  effort: null,
  speed: null,
  context: null,
  usage: null,
  cost: 0,
  auth: null,
  error: null
}
const state = vi.hoisted(() => ({
  onState: (() => {}) as (e: ThreadEvent<AgentState>) => void,
  onMsg: (() => {}) as (e: ThreadEvent<AgentMsg>) => void,
  onAsk: (() => {}) as (
    e: ThreadEvent<import('@shared/api').PermissionAsk | { done: string }>
  ) => void,
  bootState: async () => ({ primary: OFF, threads: {} as Record<string, AgentState> }),
  bootPending: async () => [] as { thread: string; ask: import('@shared/api').PermissionAsk }[],
  api: {
    send: vi.fn(async () => 'turn-point-1' as string | undefined),
    history: vi.fn(async () => [] as AgentMsg[]),
    close: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    setMode: vi.fn(async () => {})
  }
}))
vi.mock('@/shared/api/studio', () => ({
  queryClient: {
    invalidateQueries: vi.fn(),
    getQueryData: vi.fn(),
    ensureQueryData: async () => [
      {
        value: 'fixture-codex',
        name: 'Fixture Codex',
        isDefault: true,
        speeds: [{ value: 'priority', name: 'Fast' }]
      }
    ]
  },
  studio: {
    agent: {
      ...state.api,
      state: () => state.bootState(),
      pending: () => state.bootPending(),
      onState: (cb: typeof state.onState) => {
        state.onState = cb
      },
      onMsg: (cb: typeof state.onMsg) => {
        state.onMsg = cb
      },
      onAsk: (cb: typeof state.onAsk) => {
        state.onAsk = cb
      }
    }
  }
}))

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  state.bootState = async () => ({ primary: OFF, threads: {} })
  state.bootPending = async () => []
  const entries = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key)
  })
  vi.stubGlobal('window', { localStorage })
})

it('starts with the assistant closed when no panel preference is saved', async () => {
  const { useAgentPrefs } = await import('./agent')
  expect(useAgentPrefs.getState().open).toBe(false)
})

it('preserves an existing open panel preference', async () => {
  localStorage.setItem('agent-prefs', JSON.stringify({ state: { open: true }, version: 0 }))
  const { useAgentPrefs } = await import('./agent')
  expect(useAgentPrefs.getState().open).toBe(true)
})

it('gives stable reads while no thread is active', async () => {
  // a new value per read makes useThread's subscribers re-render forever (React #185)
  const { activeThread, useAgent } = await import('./agent')
  const s = useAgent.getState()
  expect(activeThread(s)).toBe(activeThread(s))
  expect(activeThread(s).build).toBe('')
})

it('keeps started threads on their provider and moves an unstarted one with the primary', async () => {
  const { useAgent, setPick, send, openSession, follow, newThread, startMode, useAgentPrefs } =
    await import('./agent')
  await Promise.resolve()
  follow('tower')
  const old = useAgent.getState().active
  state.onMsg({ thread: old, data: { type: 'user', id: 'u', text: 'Claude history' } })
  setPick('claude', { model: 'opus', effort: 'high' })
  setPick('codex', { effort: 'low', speed: 'priority' })
  const codex: AgentState = {
    ...OFF,
    provider: 'codex',
    capabilities: CAPABILITIES.codex,
    cost: null
  }
  state.onState({ thread: null, data: codex })
  expect(useAgent.getState().active).toBe(old)
  expect(useAgent.getState().threads[old]).toMatchObject({
    state: { provider: 'claude' },
    items: [{ text: 'Claude history' }]
  })
  const next = newThread('tower')
  expect(useAgent.getState().threads[next].state.provider).toBe('codex')
  state.onState({ thread: null, data: OFF })
  expect(useAgent.getState().threads[next].state.provider).toBe('claude')
  // main reporting that the thread's earlier provider let go of it
  state.onState({ thread: next, data: codex })
  expect(useAgent.getState().threads[next].state.provider).toBe('claude')

  const ref = { provider: 'codex' as const, id: '019abcde-1234-7000-8000-000000000001' }
  await openSession(ref)
  expect(state.api.history).toHaveBeenCalledWith(ref)
  await send('hello', { attachments: ['builds/tower/attachments/a.png'] })
  const thread = useAgent.getState().active
  expect(state.api.send).toHaveBeenCalledWith(
    thread,
    expect.objectContaining({
      provider: 'codex',
      build: 'tower',
      resume: ref,
      mode: 'auto',
      model: 'fixture-codex',
      effort: 'low',
      speed: 'priority'
    })
  )
  expect(useAgent.getState().threads[thread].items.at(-1)).toMatchObject({
    kind: 'user',
    attachments: ['builds/tower/attachments/a.png'],
    point: 'turn-point-1'
  })
  expect(useAgentPrefs.getState().picks.claude).toEqual({ model: 'opus', effort: 'high' })
  // a remembered mode the provider lacks starts threads in Manual
  useAgentPrefs.setState({ mode: 'acceptEdits' })
  expect(startMode('codex')).toBe('default')
})

it('switches provider in the same thread, before and after its first message', async () => {
  const { a, d, active } = await boot()
  const { id } = active()
  d.changeDraft(active(), { text: 'wall', refIds: ['x'] })
  expect(a.switchProvider('codex')).toBeNull()
  expect(active()).toMatchObject({ id, from: undefined, state: { provider: 'codex' } })
  expect(d.getDraft(id)).toMatchObject({ text: 'wall', provider: 'codex' })

  const codex = { provider: 'codex' as const, id: crypto.randomUUID() }
  const claude = { provider: 'claude' as const, id: crypto.randomUUID() }
  const report = (ref: typeof codex | typeof claude, status: AgentState['status']): void =>
    state.onState({
      thread: id,
      data: {
        ...OFF,
        provider: ref.provider,
        capabilities: CAPABILITIES[ref.provider],
        build: 'castle',
        sessionId: ref.id,
        status
      }
    })
  await a.send('build a wall')
  report(codex, 'running')
  expect(a.switchProvider('claude')).toMatch(/turn to finish/)
  report(codex, 'idle')
  const [upload] = d.beginUploads(active(), ['a.png'])
  expect(a.switchProvider('claude')).toMatch(/uploading/)
  d.finishUpload(active(), upload, 'builds/castle/attachments/a.png')
  expect(active()).toMatchObject({ session: codex.id, state: { provider: 'codex' } })

  // picked and picked back before a message: the session just goes on
  expect(a.switchProvider('claude')).toBeNull()
  expect(active()).toMatchObject({ id, session: null, from: codex, state: { provider: 'claude' } })
  expect(active().items).toHaveLength(1)
  a.switchProvider('codex')
  expect(active()).toMatchObject({ session: codex.id, from: undefined })

  // a message that fails leaves the chat where it was, even when the new session had begun
  a.switchProvider('claude')
  state.api.send.mockImplementationOnce(async () => {
    report(claude, 'starting')
    state.onState({ thread: id, data: { ...OFF, build: 'castle' } })
    throw new Error('offline')
  })
  await a.send('add a door')
  expect(active()).toMatchObject({ session: null, from: codex })
  expect(active().items).toMatchObject([{ text: 'build a wall' }, { text: 'offline', error: true }])

  state.api.send.mockResolvedValueOnce('point-2')
  await a.send('add a door')
  expect(state.api.send).toHaveBeenLastCalledWith(
    id,
    expect.objectContaining({ provider: 'claude', resume: null, handoff: codex })
  )
  // a steer sent before the new session has an id joins its turn
  state.onState({ thread: id, data: { ...OFF, build: 'castle', status: 'running' } })
  await a.send('with a lock')
  expect(state.api.send.mock.lastCall).toHaveProperty('1.steer')
  expect(state.api.send.mock.lastCall).not.toHaveProperty('1.handoff')
  report(claude, 'idle')
  expect(active()).toMatchObject({ id, session: claude.id, from: undefined })
  expect(active().items).toMatchObject([
    { text: 'build a wall', point: undefined },
    { text: 'offline' },
    { kind: 'note', text: 'Switched to Claude' },
    { text: 'add a door', point: 'point-2' }
  ])
  await a.send('and a roof')
  expect(state.api.send).toHaveBeenLastCalledWith(id, expect.objectContaining({ resume: claude }))
  expect(state.api.send.mock.lastCall).not.toHaveProperty('1.handoff')
})

it('reads the preferences saved by earlier versions', async () => {
  localStorage.setItem(
    'agent-prefs',
    JSON.stringify({
      state: {
        open: true,
        provider: 'codex',
        model: 'gpt',
        effort: 'high',
        picks: { claude: { model: 'opus', effort: 'max' } },
        mode: 'plan'
      },
      version: 0
    })
  )
  const { useAgentPrefs, toggleFavorite, modelKey } = await import('./agent')
  expect(useAgentPrefs.getState()).toEqual({
    open: true,
    picks: { claude: { model: 'opus', effort: 'max' }, codex: { model: 'gpt', effort: 'high' } },
    favorites: [],
    mode: 'plan'
  })
  toggleFavorite(modelKey('claude', 'opus'))
  expect(useAgentPrefs.getState().favorites).toEqual(['claude:opus'])
  toggleFavorite('claude:opus')
  expect(useAgentPrefs.getState().favorites).toEqual([])
})

it('resolves provider defaults without overwriting saved choices', async () => {
  const { resolveAgentPrefs } = await import('./agent')
  const empty = { model: null, effort: null }
  const saved = { model: 'opus', effort: 'high' } as const
  const first = { value: 'first', name: 'First' }
  const preferred = { value: 'preferred', name: 'Preferred', isDefault: true }
  expect(resolveAgentPrefs('claude', empty)).toMatchObject({ model: 'sonnet', effort: 'medium' })
  expect(resolveAgentPrefs('claude', saved)).toMatchObject(saved)
  expect(resolveAgentPrefs('codex', empty, [first, preferred])).toMatchObject({
    model: 'preferred',
    effort: 'medium'
  })
  expect(resolveAgentPrefs('codex', empty, [first])).toMatchObject({
    model: 'first',
    effort: 'medium'
  })
  expect(
    resolveAgentPrefs('codex', empty, [
      { ...first, efforts: ['low', 'high'], defaultEffort: 'high' }
    ])
  ).toMatchObject({ model: 'first', effort: 'high' })
  expect(resolveAgentPrefs('ollama', saved, [first])).toMatchObject({
    model: 'first',
    effort: null
  })
})

it('keeps threads running while the panel follows other builds', async () => {
  const { useAgent, follow, send, setMode, closeThread } = await import('./agent')
  await Promise.resolve()
  follow('tower')
  const tower = useAgent.getState().active
  await send('build it')
  state.onState({
    thread: tower,
    data: { ...OFF, build: 'tower', sessionId: 's1', status: 'running' }
  })
  follow('bridge')
  const bridge = useAgent.getState().active
  expect(bridge).not.toBe(tower)
  follow('castle') // the untouched bridge thread goes
  expect(Object.values(useAgent.getState().threads).map((t) => t.build)).toEqual([
    'tower',
    'castle'
  ])
  follow('tower')
  expect(useAgent.getState().active).toBe(tower)
  expect(useAgent.getState().threads[tower].session).toBe('s1')
  await setMode('plan')
  expect(state.api.setMode).toHaveBeenCalledWith(tower, 'plan')
  await closeThread(tower)
  expect(state.api.close).toHaveBeenCalledWith(tower)
  expect(useAgent.getState().threads[tower]).toBeUndefined()
  expect(useAgent.getState().threads[useAgent.getState().active].build).toBe('tower')
})

it('manages prompt suggestion lifecycle and plan revision/implementation actions', async () => {
  const { follow, useAgent, dismissSuggestion, send, revisePlan, implementPlan } =
    await import('./agent')
  follow('tower')
  const id = useAgent.getState().active
  state.onState({ thread: id, data: { ...OFF, build: 'tower', status: 'idle' } })
  state.onMsg({ thread: id, data: { type: 'suggestion', id: 's1', text: 'Run proto build' } })
  expect(useAgent.getState().threads[id].suggestion).toBe('Run proto build')
  dismissSuggestion()
  expect(useAgent.getState().threads[id].suggestion).toBeNull()

  state.onMsg({ thread: id, data: { type: 'suggestion', id: 's2', text: 'Check lint' } })
  await send('Do something else')
  expect(useAgent.getState().threads[id].suggestion).toBeNull()

  await revisePlan('Make the roof steeper')
  expect(useAgent.getState().threads[id].mode).toBe('plan')
  expect(state.api.send).toHaveBeenLastCalledWith(
    id,
    expect.objectContaining({ text: 'Make the roof steeper', mode: 'plan' })
  )

  await implementPlan('1. Custom edited plan')
  expect(useAgent.getState().threads[id].mode).toBe('auto')
  expect(state.api.send).toHaveBeenLastCalledWith(
    id,
    expect.objectContaining({
      text: 'Implement this updated plan:\n\n1. Custom edited plan',
      mode: 'auto'
    })
  )
})

it('chains pending() after state() and deduplicates asks by id', async () => {
  let resolveState!: (v: { primary: AgentState; threads: Record<string, AgentState> }) => void
  const stateReady = new Promise<{ primary: AgentState; threads: Record<string, AgentState> }>(
    (r) => {
      resolveState = r
    }
  )
  const pendingAsk = {
    id: 'ask-1',
    build: 'tower',
    tool: 'Bash',
    input: { command: 'ls' },
    title: null,
    reason: 'check',
    guard: null,
    rule: null,
    agent: null
  }
  const pendingSpy = vi.fn(async () => [{ thread: 't1', ask: pendingAsk }])
  state.bootState = () => stateReady
  state.bootPending = pendingSpy

  const { useAgent } = await import('./agent')
  // pending() must not run before state() resolves
  expect(pendingSpy).not.toHaveBeenCalled()

  // Simulate live ask arriving right as state resolves
  resolveState({
    primary: OFF,
    threads: { t1: { ...OFF, build: 'tower', status: 'running' } }
  })
  await Promise.resolve()
  state.onAsk({ thread: 't1', data: pendingAsk })
  await new Promise((r) => setTimeout(r, 0))

  expect(pendingSpy).toHaveBeenCalledTimes(1)
  expect(useAgent.getState().threads.t1.asks).toEqual([pendingAsk])
})

it('guards openSession() with a request sequence so stale history responses are ignored', async () => {
  let resolveFirst!: (msgs: AgentMsg[]) => void
  let resolveSecond!: (msgs: AgentMsg[]) => void
  state.api.history
    .mockImplementationOnce(() => new Promise<AgentMsg[]>((r) => (resolveFirst = r)))
    .mockImplementationOnce(() => new Promise<AgentMsg[]>((r) => (resolveSecond = r)))

  const { useAgent, follow, openSession } = await import('./agent')
  await new Promise((r) => setTimeout(r, 0))
  follow('tower')

  const p1 = openSession({ provider: 'claude', id: 'sess-old' })
  const p2 = openSession({ provider: 'claude', id: 'sess-new' })

  // Newer session resolves first, then older stale session resolves second
  resolveSecond([{ type: 'user', id: 'u2', text: 'New session' }])
  await p2
  expect(useAgent.getState().loading).toBe(false)
  const activeAfterNew = useAgent.getState().active
  expect(useAgent.getState().threads[activeAfterNew].session).toBe('sess-new')

  resolveFirst([{ type: 'user', id: 'u1', text: 'Old session' }])
  await p1
  expect(useAgent.getState().active).toBe(activeAfterNew)
  expect(useAgent.getState().threads[useAgent.getState().active].session).toBe('sess-new')
})

it('marks a thread as compacting from /compact until its turn ends or the send fails', async () => {
  const { useAgent, follow, send } = await import('./agent')
  await Promise.resolve()
  follow('tower')
  const id = useAgent.getState().active
  const compacting = (): boolean => !!useAgent.getState().threads[id].compacting
  const status = (status: AgentState['status']): void =>
    state.onState({ thread: id, data: { ...OFF, build: 'tower', sessionId: 's1', status } })

  await send('/compact', { command: true })
  // resuming a stored session reports off before it starts
  for (const s of ['off', 'starting', 'running'] as const) {
    status(s)
    expect(compacting()).toBe(true)
  }
  status('idle')
  expect(compacting()).toBe(false)

  // Claude goes straight on with a turn of its own, such as the report of a background command
  await send('/compact', { command: true })
  status('running')
  state.onMsg({ thread: id, data: { type: 'note', id: 'n', text: 'context compacted' } })
  expect(compacting()).toBe(true)
  state.onMsg({
    thread: id,
    data: { type: 'tool', id: 't', name: 'Bash', input: {}, parent: null }
  })
  expect(compacting()).toBe(false)
  status('idle')

  await send('build it')
  status('running')
  expect(compacting()).toBe(false)
  status('idle')

  state.api.send.mockRejectedValueOnce(new Error('no'))
  await send('/compact', { command: true })
  expect(compacting()).toBe(false)
})

// A module reload simulates a fresh renderer over the same profile.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- test helper
async function boot(workspace = 'one') {
  vi.resetModules()
  const { queryClient } = await import('@/shared/api/studio')
  vi.mocked(queryClient.getQueryData).mockImplementation((key) =>
    key[0] === 'settings' ? { workspace } : undefined
  )
  const a = await import('./agent')
  const d = await import('./drafts')
  a.follow('castle')
  return { a, d, active: () => a.activeThread(a.useAgent.getState()) }
}

it('keeps unsent threads, selections, context and late uploads in their workspace and provider', async () => {
  const { a, d, active } = await boot()
  const first = active()
  d.changeDraft(first, {
    text: 'castle',
    selection: [1, 5, 'backward'],
    ask: {
      version: 'east',
      mtime: 4,
      parts: [
        {
          name: 'wall',
          blocks: 4,
          box: [
            [0, 0, 0],
            [1, 1, 1]
          ],
          sources: []
        }
      ]
    }
  })
  d.toggleRef(first, 'x')
  d.toggleRef(first, 'y')
  d.toggleRef(first, 'x')
  const [upload] = d.beginUploads(first, ['screenshot.png'])
  const second = a.newThread('castle')
  d.changeDraft(active(), { text: 'second' })
  a.follow('castle-2')
  d.finishUpload(first, upload, 'builds/castle/attachments/screenshot.png')
  expect(d.getDraft(active().id)).toBeUndefined()
  expect(d.getDraft(second)?.files).toEqual([])
  a.follow('castle')
  expect(active().id).toBe(second)
  a.activate(first.id)
  state.onState({
    thread: null,
    data: { ...OFF, provider: 'antigravity', capabilities: CAPABILITIES.antigravity }
  })
  // unsent work follows the provider picked for new threads
  expect(d.getDraft(first.id)).toMatchObject({ provider: 'antigravity', text: 'castle' })
  state.onState({ thread: null, data: OFF })
  expect(d.matchingDrafts('castle')).toHaveLength(2)
  expect((await boot('two')).d.matchingDrafts('castle')).toEqual([])
  const restored = await boot()
  expect(restored.d.getDraft(first.id)).toMatchObject({
    text: 'castle',
    selection: [1, 5, 'backward'],
    refIds: ['y'],
    files: ['builds/castle/attachments/screenshot.png'],
    ask: { version: 'east', mtime: 4 }
  })
  expect(restored.d.getDraft(second)?.text).toBe('second')
  expect(state.api.send).not.toHaveBeenCalled()
})

it('associates the first session once, including edits made before acceptance, and restores plan feedback', async () => {
  const { a, d, active } = await boot()
  const t = active()
  const session = crypto.randomUUID()
  const pending = Promise.withResolvers<string>()
  state.api.send.mockReturnValueOnce(pending.promise)
  d.changeDraft(t, { text: 'first' })
  const result = d.submitDraft(t, () => a.send('first'))
  expect(d.getDraft(t.id)).toBeUndefined()
  await vi.waitFor(() => expect(state.api.send).toHaveBeenCalledOnce())
  d.changeDraft(t, { text: 'next' })
  d.updatePlan(t, 'one', {
    key: 'one',
    note: 'change',
    editedText: 'edited',
    pendingQuote: 'wall',
    commentDraft: 'here',
    comments: [{ id: 'a', text: 'revise', quote: 'door' }]
  })
  state.onState({
    thread: t.id,
    data: { ...OFF, build: t.build, sessionId: session, status: 'idle' }
  })
  pending.resolve('point')
  await result
  const restored = await boot()
  await restored.a.openSession({ id: session, provider: 'claude' })
  expect(restored.active().id).toBe(t.id)
  expect(restored.d.matchingDrafts('castle')).toMatchObject([
    {
      text: 'next',
      session,
      plans: [{ key: 'one', note: 'change', commentDraft: 'here', comments: [{ quote: 'door' }] }]
    }
  ])
  expect(state.api.send).toHaveBeenCalledOnce()
  await restored.d.submitDraft(restored.active(), () => restored.a.send('next'))
  expect(restored.d.getDraft(t.id)).toMatchObject({ text: '', plans: [{ note: 'change' }] })
  await restored.a.closeThread(t.id)
  expect((await boot()).d.matchingDrafts('castle')).toEqual([])
})

it('keeps rejected prompts for explicit retry and only clears the submitted revision', async () => {
  const { a, d, active } = await boot()
  const t = active()
  d.changeDraft(t, { text: 'retry', refIds: ['a'] })
  state.api.send.mockRejectedValueOnce(Error('rejected'))
  await d.submitDraft(t, () => a.send('retry'))
  expect(d.getDraft(t.id)).toMatchObject({ text: 'retry', refIds: ['a'] })
  expect(active().items).toMatchObject([{ kind: 'note', error: true }])
  const p = Promise.withResolvers<boolean>()
  const accepted = d.submitDraft(t, () => p.promise)
  d.discardDraft(t.id)
  d.changeDraft(t, { text: 'retry' })
  p.resolve(true)
  await accepted
  expect(d.getDraft(t.id)?.text).toBe('retry')
  await d.submitDraft(t, () => a.send('retry'))
  expect(state.api.send).toHaveBeenCalledTimes(2)
  expect(d.getDraft(t.id)).toBeUndefined()
})

it('returns a message stopped before it was accepted to the composer without an error', async () => {
  const { a, d, active } = await boot()
  const t = active()
  d.changeDraft(t, { text: 'too early' })
  const sent = Promise.withResolvers<string>()
  state.api.send.mockReturnValueOnce(sent.promise)
  const submitted = d.submitDraft(t, () => a.send('too early'))
  await a.interrupt()
  sent.reject(Error('Agent start canceled'))
  await submitted
  expect(active().items).toEqual([])
  expect(d.getDraft(t.id)).toMatchObject({ text: 'too early' })
})

it('returns an unaccepted message to the composer after a failure or a restart, not after a close', async () => {
  const { a, d, active } = await boot()
  const t = active()
  const session = crypto.randomUUID()
  const rejected = Promise.withResolvers<boolean>()
  d.changeDraft(t, { text: 'first', files: ['builds/castle/attachments/a.png'], refIds: ['a'] })
  const failed = d.submitDraft(t, () => rejected.promise)
  expect(d.getDraft(t.id)).toBeUndefined()
  d.associate(t, session)
  d.changeDraft(t, { text: 'second', selection: [6, 6, 'none'], refIds: ['b'] })
  d.flushDrafts()
  const both = {
    text: 'first\n\nsecond',
    selection: [13, 13, 'none'],
    files: ['builds/castle/attachments/a.png'],
    refIds: ['a', 'b']
  }
  expect((await boot()).d.getDraft(t.id)).toMatchObject(both)
  rejected.resolve(false)
  await failed
  expect(d.getDraft(t.id)).toMatchObject(both)

  const closed = Promise.withResolvers<boolean>()
  const dropped = d.submitDraft(t, () => closed.promise)
  await a.closeThread(t.id)
  closed.resolve(false)
  await dropped
  expect(d.getDraft(t.id)).toBeUndefined()
  expect((await boot()).d.matchingDrafts('castle')).toEqual([])
})

it('offers to discard a thread whose message is on its way, but not to settle it', async () => {
  const { a, d, active } = await boot()
  const { threadRows } = await import('./thread-list')
  const { removeRow, settleThread } = await import('./threads')
  const t = active()
  const row = (): ReturnType<typeof threadRows>[number] =>
    threadRows('castle', [], {
      threads: a.useAgent.getState().threads,
      drafts: d.useDrafts.getState().byId,
      settled: {},
      unread: {}
    })[0]
  const refused = Promise.withResolvers<undefined>()
  state.api.send.mockReturnValueOnce(refused.promise)
  d.changeDraft(t, { text: 'first' })
  const sent = d.submitDraft(t, () => a.send('first'))
  expect(row()).toMatchObject({ id: t.id, status: 'working', discardable: true, hasDraft: false })
  await expect(settleThread(row())).rejects.toThrow(/busy/)
  await vi.waitFor(() => expect(state.api.send).toHaveBeenCalled())
  await removeRow(row(), 'castle')
  refused.reject(new Error('refused'))
  await sent
  expect(d.matchingDrafts('castle')).toEqual([])
})

it('says which files a refused message no longer has room for', async () => {
  const { toast } = await import('sonner')
  const warning = vi.spyOn(toast, 'warning').mockReturnValue('')
  const { d, active } = await boot()
  const t = active()
  const file = (n: number): string => `builds/castle/attachments/${n}.png`
  const refused = Promise.withResolvers<boolean>()
  d.changeDraft(t, { files: Array.from({ length: 10 }, (_, n) => file(n)) })
  const sent = d.submitDraft(t, () => refused.promise)
  d.changeDraft(t, { files: [file(10)] })
  refused.resolve(false)
  await sent
  expect(d.getDraft(t.id)?.files).toHaveLength(10)
  expect(warning).toHaveBeenCalledWith('Up to 10 files per message: 1 file was left out.')
})

it("does not bring back a deleted session's message when its send fails late", async () => {
  const { a, d, active } = await boot()
  const { threadRows } = await import('./thread-list')
  const { removeRow } = await import('./threads')
  const session = crypto.randomUUID()
  state.onState({
    thread: active().id,
    data: { ...OFF, build: 'castle', sessionId: session, status: 'idle' }
  })
  const t = active()
  const refused = Promise.withResolvers<boolean>()
  d.changeDraft(t, { text: 'too late' })
  const sent = d.submitDraft(t, () => refused.promise)
  const { threads } = a.useAgent.getState()
  const [row] = threadRows('castle', [], { threads, drafts: {}, settled: {}, unread: {} })
  await removeRow(row, 'castle')
  expect(state.api.remove).toHaveBeenCalledOnce()
  refused.resolve(false)
  await sent
  expect(d.matchingDrafts('castle')).toEqual([])
})

it('reserves upload slots and ignores late completions after discard', async () => {
  const { d, active } = await boot()
  const t = active()
  const batch = d.beginUploads(t, Array(11).fill('image.png'))
  expect(batch).toHaveLength(10)
  expect(d.beginUploads(t, ['another'])).toHaveLength(0)
  d.finishUpload(t, batch[0])
  expect(d.getDraft(t.id)?.uploads).toHaveLength(9)
  d.discardDraft(t.id)
  d.finishUpload(t, batch[1], 'builds/castle/attachments/file.png')
  expect(d.getDraft(t.id)).toBeUndefined()
})

it('ignores a delayed history result after switching builds or opening a new thread', async () => {
  const { a, d, active } = await boot()
  for (const switchTo of [() => a.follow('castle-2'), () => a.newThread('castle-2')]) {
    const p = Promise.withResolvers<AgentMsg[]>()
    state.api.history.mockReturnValueOnce(p.promise)
    const loading = a.openSession({ id: crypto.randomUUID(), provider: 'claude' })
    switchTo()
    const t = active()
    d.changeDraft(t, { text: 'keep' })
    p.resolve([])
    await loading
    expect(active().id).toBe(t.id)
    expect(d.getDraft(t.id)?.text).toBe('keep')
  }
  d.flushDrafts()
})

it('isolates malformed records, rejects foreign files and survives unavailable storage', async () => {
  const key = 'agent-drafts:v1:one'
  localStorage.setItem(key, '{')
  const { active, d } = await boot()
  expect(d.useDrafts.getState().warning).toBeTruthy()
  const t = active()
  d.changeDraft(t, { text: 'valid' })
  d.flushDrafts()
  const [valid] = JSON.parse(localStorage.getItem(key)!)
  localStorage.setItem(
    key,
    JSON.stringify([
      null,
      valid,
      { ...valid, id: crypto.randomUUID(), files: ['builds/other/attachments/file.txt'] }
    ])
  )
  const restored = await boot()
  expect(restored.d.matchingDrafts('castle')).toHaveLength(1)
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw Error('quota')
  })
  restored.d.changeDraft(restored.active(), { text: 'in memory' })
  restored.d.flushDrafts()
  expect(restored.d.useDrafts.getState().warning).toContain('could not be saved')
  expect(restored.d.getDraft(t.id)?.text).toBe('in memory')
})

it('ignores unsupported modes in setMode and respects modelSelect/effort capabilities', async () => {
  const { useAgent, follow, setMode, resolveAgentPrefs } = await import('./agent')
  await Promise.resolve()
  follow('tower')
  state.onState({
    thread: null,
    data: { ...OFF, provider: 'codex', capabilities: CAPABILITIES.codex, cost: null }
  })
  await setMode('acceptEdits')
  expect(useAgent.getState().threads[useAgent.getState().active].mode).not.toBe('acceptEdits')
  expect(state.api.setMode).not.toHaveBeenCalled()
  await setMode('plan')
  expect(useAgent.getState().threads[useAgent.getState().active].mode).toBe('plan')

  expect(
    resolveAgentPrefs('ollama', { model: 'ignored', effort: 'high' }, [
      { value: 'qwen3:8b', name: 'qwen3:8b' }
    ])
  ).toMatchObject({ model: 'qwen3:8b', effort: null, efforts: [] })
  expect(
    resolveAgentPrefs('antigravity', { model: null, effort: 'high' }, [
      { value: 'gemini', name: 'Gemini', isDefault: true }
    ])
  ).toMatchObject({ model: 'gemini', effort: null, efforts: [] })
  // a speed the model no longer offers falls back to standard
  const speeds = [{ value: 'fast', name: 'Fast' }]
  const models = [
    { value: 'opus', name: 'Opus', speeds },
    { value: 'haiku', name: 'Haiku' }
  ]
  expect(resolveAgentPrefs('claude', { model: 'opus', speed: 'fast' }, models).speed).toBe('fast')
  expect(resolveAgentPrefs('claude', { model: 'haiku', speed: 'fast' }, models)).toMatchObject({
    speed: null,
    speeds: []
  })
})

it('hydrates stored session history via indexed builder in both openSession and restoreHistory', async () => {
  const { reduce } = await import('./transcript')
  const historyMsgs: AgentMsg[] = [
    { type: 'user', id: 'u1', text: 'Build tower', point: 'u1', timestamp: 1000 },
    {
      type: 'tool',
      id: 't1',
      name: 'Bash',
      input: { command: 'python builds/tower/build.py full' },
      parent: null
    },
    {
      type: 'tool-result',
      id: 't1',
      text: '@hyb {"v":1,"event":"done","seconds":1.2}',
      error: false
    },
    { type: 'tool', id: 'ag1', name: 'Agent', input: { description: 'critic' }, parent: null },
    { type: 'text', id: 'sub1', parent: 'ag1', text: 'Tighten roof', timestamp: 1100 },
    { type: 'tool-result', id: 'ag1', text: 'verdict ok', error: false },
    { type: 'text', id: 'live:', parent: null, text: 'All set', delta: true, timestamp: 1200 },
    { type: 'text', id: 'a1', parent: null, text: 'All set', replaceLive: true },
    { type: 'turn-end', id: 'end1', text: 'done', error: false }
  ]
  const expected = historyMsgs.reduce(reduce, [])

  const { a, d, active } = await boot()
  const sessionId = crypto.randomUUID()
  state.api.history.mockResolvedValueOnce(historyMsgs)
  await a.openSession({ provider: 'claude', id: sessionId })
  expect(active().items).toEqual(expected)

  // Save a draft tied to the session, reboot, and restore via follow -> activate(restoreHistory)
  d.changeDraft(active(), { text: 'follow-up edit' })
  d.flushDrafts()
  const pending = Promise.withResolvers<AgentMsg[]>()
  state.api.history.mockReturnValueOnce(pending.promise)
  const restored = await boot()
  state.onMsg({
    thread: restored.active().id,
    data: { type: 'note', id: 'live-note', text: 'arrived during load' }
  })
  pending.resolve(historyMsgs)
  await vi.waitFor(() => expect(restored.a.useAgent.getState().loading).toBe(false))
  expect(restored.active().restoreHistory).toBe(false)
  expect(restored.active().items).toEqual([
    ...expected,
    {
      kind: 'note',
      id: 'live-note',
      text: 'arrived during load',
      error: undefined,
      timestamp: expect.any(Number)
    }
  ])
})

it('pages older history via historyPage, prepends without duplicates, and clears reading position on close', async () => {
  const { a, active } = await boot()
  const v = await import('./virtual')
  const { studio } = await import('@/shared/api/studio')
  const historyPage = vi.fn()
  studio.agent.historyPage = historyPage

  const sessionId = crypto.randomUUID()
  historyPage.mockResolvedValueOnce({
    messages: [
      { type: 'user', id: 'u-2', text: 'Second turn', timestamp: 2000 },
      { type: 'text', id: 'a-2', parent: null, text: 'Reply 2', timestamp: 2100 }
    ],
    cursor: 'cursor-1',
    hasMore: true
  })

  await a.openSession({ provider: 'claude', id: sessionId })
  expect(historyPage).toHaveBeenCalledWith({ provider: 'claude', id: sessionId }, undefined)
  expect(active().hasOlderHistory).toBe(true)
  expect(active().historyCursor).toBe('cursor-1')
  expect(active().items.map((x) => x.id)).toEqual(['u-2', 'a-2'])

  historyPage.mockResolvedValueOnce({
    messages: [
      { type: 'user', id: 'u-1', text: 'First turn', timestamp: 1000 },
      { type: 'text', id: 'a-1', parent: null, text: 'Reply 1', timestamp: 1100 },
      { type: 'user', id: 'u-2', text: 'Second turn', timestamp: 2000 }
    ],
    cursor: null,
    hasMore: false
  })

  const threadId = active().id
  v.saveReadingPosition(threadId, {
    stick: false,
    scrollTop: 80,
    anchorKey: 'u-2',
    anchorOffset: 0,
    heights: new Map()
  })

  await a.loadOlderHistory(threadId)
  expect(historyPage).toHaveBeenLastCalledWith(
    { provider: 'claude', id: sessionId },
    { cursor: 'cursor-1' }
  )
  expect(active().hasOlderHistory).toBe(false)
  expect(active().historyCursor).toBeNull()
  expect(active().loadingOlderHistory).toBe(false)
  expect(active().items.map((x) => x.id)).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])

  await a.closeThread(threadId)
  expect(v.getReadingPosition(threadId)).toBeUndefined()
  delete (studio.agent as { historyPage?: unknown }).historyPage
})

it('keeps a steer waiting until the agent reads it, drops it or answers it as a new turn', async () => {
  const { a, d, active } = await boot()
  await a.send('build a keep')
  const thread = active().id
  const running: AgentState = { ...OFF, build: 'castle', sessionId: 's', status: 'running' }
  state.onState({ thread, data: running })
  state.api.send.mockResolvedValue(undefined)
  const steer = async (text: string): Promise<string> => {
    await a.send(text)
    const [, sent] = state.api.send.mock.lastCall as unknown as [string, { steer: string }]
    return sent.steer
  }
  await a.send('/compact', { command: true })
  const read = await steer('use spruce')
  const dropped = await steer('add a window')
  const turn = await steer('and a door')
  expect(active().compacting).toBe(true)
  expect(active().steers?.map((i) => i.text)).toEqual(['use spruce', 'add a window', 'and a door'])
  expect(active().items).toHaveLength(1)

  state.onMsg({ thread, data: { type: 'steer', id: read, state: 'read' } })
  state.onMsg({ thread, data: { type: 'steer', id: dropped, state: 'dropped' } })
  state.onMsg({ thread, data: { type: 'steer', id: turn, state: 'turn', point: turn } })
  expect(active().steers).toEqual([])
  expect(active().items.slice(1)).toMatchObject([
    { text: 'use spruce', steer: 'read' },
    { text: 'add a window', steer: 'dropped' },
    { text: 'and a door', point: turn }
  ])
  expect(active().items.at(-1)).not.toHaveProperty('steer')
  expect(active().compacting).toBe(false) // the turn it opened is an ordinary one

  // a refused steer returns to the composer
  d.changeDraft(active(), { text: 'use $castle' })
  state.api.send.mockRejectedValueOnce(new Error('Skills start with a new turn.'))
  await d.submitDraft(active(), () => a.send('use $castle'))
  expect(active().steers).toEqual([])
  expect(d.getDraft(thread)?.text).toBe('use $castle')
})

it('gives a turn opened by a steer its own clock and outcome', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  try {
    const { a, active } = await boot()
    const thread = active().id
    const running: AgentState = { ...OFF, build: 'castle', sessionId: 's', status: 'running' }
    const idle: AgentState = { ...running, status: 'idle' }
    state.api.send.mockResolvedValue(undefined)
    const steer = async (at: number): Promise<string> => {
      now.mockReturnValue(at)
      await a.send('and a door')
      const [, sent] = state.api.send.mock.lastCall as unknown as [string, { steer: string }]
      return sent.steer
    }
    const open = (id: string, at: number): void => {
      now.mockReturnValue(at)
      state.onMsg({ thread, data: { type: 'steer', id, state: 'turn', point: id } })
    }

    // Stop, then a message: the Stop belongs to the previous turn
    state.onState({ thread, data: running })
    now.mockReturnValue(2_000)
    await a.interrupt()
    open(await steer(3_000), 4_000)
    expect(active().runStartedAt).toBe(4_000)
    now.mockReturnValue(5_000)
    state.onState({ thread, data: idle })
    expect(active()).toMatchObject({ runStartedAt: 4_000, runEndedAt: 5_000, lastOutcome: 'done' })

    // a message, then Stop before the turn it opens has answered: that turn was stopped
    state.onState({ thread, data: running })
    const stopped = await steer(6_000)
    now.mockReturnValue(7_000)
    await a.interrupt()
    open(stopped, 8_000)
    state.onState({ thread, data: idle })
    expect(active().lastOutcome).toBe('canceled')
  } finally {
    now.mockRestore()
  }
})

it('starts the clock of a steer that missed its turn when the next run begins', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  try {
    const { a, active } = await boot()
    const thread = active().id
    const running: AgentState = { ...OFF, build: 'castle', sessionId: 's', status: 'running' }
    state.onState({ thread, data: running })
    state.api.send.mockResolvedValue(undefined)
    await a.send('and a door')
    const [, sent] = state.api.send.mock.lastCall as unknown as [string, { steer: string }]
    now.mockReturnValue(2_000)
    state.onState({ thread, data: { ...running, status: 'idle' } })
    now.mockReturnValue(3_000)
    state.onMsg({ thread, data: { type: 'steer', id: sent.steer, state: 'turn' } })
    // still the finished run, not one that starts after its end
    expect(active()).toMatchObject({ runStartedAt: 1_000, runEndedAt: 2_000, lastOutcome: 'done' })
    now.mockReturnValue(4_000)
    state.onState({ thread, data: running })
    expect(active()).toMatchObject({ runStartedAt: 4_000, runEndedAt: undefined })
    expect(active().lastOutcome).toBeUndefined()
  } finally {
    now.mockRestore()
  }
})

it('captures build tool artifacts via indexed lookup on live tool-result and deduplicates older pages after live streaming', async () => {
  const { a, active } = await boot()
  const { useTurnArtifacts, threadArtifactScope } = await import('./turn-artifacts')
  const { studio } = await import('@/shared/api/studio')
  const historyPage = vi.fn()
  studio.agent.historyPage = historyPage

  const sessionId = crypto.randomUUID()
  historyPage.mockResolvedValueOnce({
    messages: [{ type: 'user', id: 'u-2', text: 'Second turn', timestamp: 2000 }],
    cursor: 'cursor-older',
    hasMore: true
  })

  await a.openSession({ provider: 'claude', id: sessionId })
  const threadId = active().id

  state.onMsg({
    thread: threadId,
    data: {
      type: 'tool',
      id: 'build-1',
      name: 'Bash',
      input: { command: 'python builds/castle/build.py full' },
      parent: null
    }
  })
  state.onMsg({
    thread: threadId,
    data: {
      type: 'tool-result',
      id: 'build-1',
      text: '@hyb {"v":1,"event":"wrote","path":"builds/castle/out/v1.prefab.json","shape":[4,4,4],"paste":[0,0,0]}',
      error: false
    }
  })

  const scope = useTurnArtifacts.getState().byScope[threadArtifactScope(threadId)]
  expect(scope?.tools['build-1']?.afterPath).toBe('builds/castle/out/v1.prefab.json')

  historyPage.mockResolvedValueOnce({
    messages: [
      { type: 'user', id: 'u-1', text: 'First turn', timestamp: 1000 },
      { type: 'user', id: 'u-2', text: 'Second turn', timestamp: 2000 }
    ],
    cursor: null,
    hasMore: false
  })
  await a.loadOlderHistory(threadId)
  expect(active().items.map((x) => x.id)).toEqual(['u-1', 'u-2', 'build-1'])

  delete (studio.agent as { historyPage?: unknown }).historyPage
})

it('remembers how an unseen turn ended until the next run, and forgets a stopped one', async () => {
  const { useAgent, newThread, interruptThread } = await import('./agent')
  const { useThreadMarks } = await import('./thread-marks')
  const id = newThread('tower')
  const run = (over: Partial<AgentState>): void =>
    state.onState({ thread: id, data: { ...OFF, build: 'tower', sessionId: 's1', ...over } })
  const unread = (): unknown => useThreadMarks.getState().unread

  run({ status: 'running' })
  run({ status: 'idle' })
  expect(unread()).toEqual({ 'claude:s1': { build: 'tower', outcome: 'done' } })
  run({ status: 'running' })
  expect(unread()).toEqual({})
  run({ status: 'off', error: 'No connection' })
  expect(unread()).toEqual({ 'claude:s1': { build: 'tower', outcome: 'failed' } })
  run({ status: 'running' })
  await interruptThread(id)
  run({ status: 'idle' })
  expect(useAgent.getState().threads[id].lastOutcome).toBe('canceled')
  expect(unread()).toEqual({})
})

it('settles an idle thread with its draft, refuses a busy one, and reopens it on the next message', async () => {
  const { useAgent, newThread, openSession, send } = await import('./agent')
  const { useThreadMarks } = await import('./thread-marks')
  const { threadRows } = await import('./thread-list')
  const { settleThread } = await import('./threads')
  const { changeDraft, getDraft, useDrafts } = await import('./drafts')
  const id = newThread('tower')
  const run = (over: Partial<AgentState>): void =>
    state.onState({ thread: id, data: { ...OFF, build: 'tower', sessionId: 's1', ...over } })
  const row = (): ReturnType<typeof threadRows>[number] =>
    threadRows('tower', [], {
      threads: useAgent.getState().threads,
      drafts: useDrafts.getState().byId,
      ...useThreadMarks.getState()
    }).find((r) => r.key === 'claude:s1')!

  run({ status: 'running' })
  await expect(settleThread(row())).rejects.toThrow(/busy/)
  run({ status: 'idle', background: true })
  expect(row().status).toBe('waiting')
  await expect(settleThread(row())).rejects.toThrow(/busy/)
  expect(state.api.close).not.toHaveBeenCalled()

  run({ status: 'idle' })
  changeDraft(useAgent.getState().threads[id], { text: 'later' })
  const { queryClient } = await import('@/shared/api/studio')
  vi.mocked(queryClient.invalidateQueries).mockClear()
  await settleThread(row())
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: ['agent-sessions', 'tower']
  })
  expect(state.api.close).toHaveBeenCalledWith(id)
  expect(useAgent.getState().threads[id]).toBeUndefined()
  expect(getDraft(id)?.text).toBe('later')
  expect(useThreadMarks.getState()).toMatchObject({ settled: { 'claude:s1': true }, unread: {} })

  await openSession({ provider: 'claude', id: 's1' })
  expect(row().settled).toBe(true) // reading it does not reopen it
  await send('one more thing')
  expect(row().settled).toBe(false)
})

it('discards an unsent thread, also in a project that was not opened yet', async () => {
  const { newThread, useAgent } = await import('./agent')
  const { changeDraft, getDraft, useDrafts } = await import('./drafts')
  const { threadRows } = await import('./thread-list')
  const { removeRow } = await import('./threads')
  const id = newThread('tower')
  changeDraft(useAgent.getState().threads[id], { text: 'a stable' })
  useAgent.setState({ threads: {}, active: '' })
  const [row] = threadRows('tower', [], {
    threads: {},
    drafts: useDrafts.getState().byId,
    settled: {},
    unread: {}
  })
  await removeRow(row, 'tower')
  expect(getDraft(id)).toBeUndefined()
})

it('keeps a draft written outside the chat with the conversation when a moved chat is settled', async () => {
  const { a, d, active } = await boot()
  const { threadRows } = await import('./thread-list')
  const { openRow, settleThread } = await import('./threads')
  const { useThreadMarks } = await import('./thread-marks')
  state.onState({
    thread: active().id,
    data: { ...OFF, build: 'castle', sessionId: 's1', status: 'idle' }
  })
  expect(a.switchProvider('codex')).toBeNull()
  d.toggleRef(active(), 'ref-1') // the reference board and "Ask the assistant" pass the thread itself
  const sessions = [
    { provider: 'claude' as const, id: 's1', title: 'Keep', tag: 'castle', modified: 1 }
  ]
  const rows = (): ReturnType<typeof threadRows> =>
    threadRows('castle', sessions, {
      threads: a.useAgent.getState().threads,
      drafts: d.useDrafts.getState().byId,
      ...useThreadMarks.getState()
    }).filter((r) => r.ref || r.hasDraft)
  await settleThread(rows()[0])
  expect(rows()).toMatchObject([{ key: 'claude:s1', settled: true, hasDraft: true }])
  expect(await openRow(rows()[0], 'castle')).toBe(true)
  expect(d.getDraft(active().id)?.refIds).toEqual(['ref-1'])
})
