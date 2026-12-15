import { beforeEach, expect, it, vi } from 'vitest'
import { type AgentMsg, type AgentState, type ThreadEvent } from '@shared/api'
import { CAPABILITIES } from '@shared/constants'

const OFF: AgentState = {
  provider: 'claude',
  capabilities: CAPABILITIES.claude,
  build: null,
  sessionId: null,
  status: 'off',
  mode: 'default',
  model: null,
  effort: null,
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
    setMode: vi.fn(async () => {})
  }
}))
vi.mock('@/shared/api/studio', () => ({
  queryClient: {
    invalidateQueries: vi.fn(),
    getQueryData: vi.fn(),
    ensureQueryData: async () => [
      { value: 'fixture-codex', name: 'Fixture Codex', isDefault: true }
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

it('clears threads on provider switch, restores provider model preferences and sends native references', async () => {
  const { useAgent, useAgentPrefs, send, openSession, follow, startMode } = await import('./agent')
  await Promise.resolve()
  follow('tower')
  const old = useAgent.getState().active
  state.onMsg({ thread: old, data: { type: 'user', id: 'u', text: 'Claude history' } })
  useAgentPrefs.setState({ model: 'opus', effort: 'high' })
  const codex: AgentState = {
    ...OFF,
    provider: 'codex',
    capabilities: CAPABILITIES.codex,
    cost: null
  }
  state.onState({ thread: null, data: codex })
  const { active, threads } = useAgent.getState()
  expect(active).not.toBe(old)
  expect(Object.values(threads)).toMatchObject([{ build: 'tower', session: null, items: [] }])
  expect(useAgentPrefs.getState()).toMatchObject({ model: null, effort: null })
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
      effort: 'medium'
    })
  )
  // a remembered mode the provider lacks starts threads in Manual
  useAgentPrefs.setState({ mode: 'acceptEdits' })
  expect(startMode(codex)).toBe('default')
  useAgentPrefs.setState({ mode: 'auto' })
  expect(useAgent.getState().threads[thread].items.at(-1)).toMatchObject({
    kind: 'user',
    attachments: ['builds/tower/attachments/a.png'],
    point: 'turn-point-1'
  })
  useAgentPrefs.setState({ model: 'fixture-codex' })
  state.onState({
    thread: null,
    data: { ...codex, provider: 'claude', capabilities: CAPABILITIES.claude }
  })
  expect(useAgentPrefs.getState()).toMatchObject({ model: 'opus', effort: 'high' })
  expect(Object.values(useAgent.getState().threads)).toMatchObject([{ items: [] }])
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
