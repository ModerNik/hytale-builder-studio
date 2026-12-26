import { expect, it, vi } from 'vitest'
import type { AgentMsg, AgentState, PermissionAsk, Provider } from '@shared/api'
import { offState } from '@shared/constants'
import { VariantService } from './variants'
import type { AgentDeps } from './agent'
import type { Service } from './provider-agent'

const lane = (provider: Provider): Service =>
  ({
    state: { provider, build: 'tower', sessionId: null, status: 'idle', model: null, effort: null },
    close: vi.fn(),
    fork: vi.fn(async () => '019abcde-1234-7000-8000-000000000001'),
    send: vi.fn(async () => {})
  }) as unknown as Service

it('starts the other lanes and resumes the stopped one after a stop closes its session', async () => {
  const made: Service[] = []
  const service = new VariantService(
    () => (made.push(lane('codex')), made.at(-1)!),
    () => 'codex',
    vi.fn(),
    () => 2
  )
  const start = service.start({
    build: 'tower',
    lanes: [
      { lane: 'A', text: 'build A' },
      { lane: 'B', text: 'build B' }
    ],
    from: '019abcde-1234-7000-8000-000000000009',
    model: 'fixture',
    effort: null
  })
  const a = made[0]
  a.state = { ...a.state, build: null, status: 'starting' } // as Codex starts
  a.interrupt = vi.fn(async () => {
    a.state = { ...a.state, build: null, sessionId: null, status: 'off' }
  })
  vi.mocked(a.send).mockImplementationOnce(async () => {
    await service.interrupt('tower', 'A')
    throw new Error('Agent start canceled')
  })
  await start
  expect(made[1].send).toHaveBeenCalled()
  vi.mocked(a.send).mockRejectedValueOnce(new Error('offline'))
  await expect(service.send('tower', 'A', 'go on')).rejects.toThrow('offline')
  await service.send('tower', 'A', 'go on')
  expect(a.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      build: 'tower',
      model: 'fixture',
      resume: { provider: 'codex', id: '019abcde-1234-7000-8000-000000000001' }
    })
  )
})

it('runs lanes on the selected provider, forks in each lane and keeps the cap', async () => {
  let provider: Provider = 'codex'
  const made: Service[] = []
  const make = vi.fn(() => {
    made.push(lane(provider))
    return made.at(-1)!
  })
  const service = new VariantService(
    make,
    () => provider,
    vi.fn(),
    () => 2
  )
  const request = {
    build: 'tower',
    lanes: [{ lane: 'A' as const, text: 'build A' }],
    from: '019abcde-1234-7000-8000-000000000009',
    model: null,
    effort: null
  }
  await expect(
    service.start({ ...request, lanes: [request.lanes[0], request.lanes[0]] })
  ).rejects.toThrow('own letter')
  await expect(
    service.start({
      ...request,
      lanes: ['A', 'B', 'C'].map((l) => ({ lane: l as 'A', text: 'hello' }))
    })
  ).rejects.toThrow('at most 2')
  await service.start(request)
  // the lane forks for itself, so the app-server holding the fork is the one that continues it
  expect(made[0].fork).toHaveBeenCalledWith(request.from, 'tower#A')
  expect(made[0].send).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'codex',
      build: 'tower',
      resume: { provider: 'codex', id: '019abcde-1234-7000-8000-000000000001' }
    })
  )
  // a provider switch replaces the lane instead of sending through the old one
  provider = 'claude'
  await service.start({ ...request, from: null })
  expect(make).toHaveBeenCalledTimes(2)
  expect(made[0].close).toHaveBeenCalled()
  expect(made[1].send).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }))

  // the cap and the letters are each build's own
  const running = (s: Service): void => void (s.state.status = 'running')
  running(made[1])
  await service.start({ ...request, build: 'castle', from: null })
  await service.start({
    ...request,
    build: 'castle',
    lanes: [{ lane: 'B', text: 'build B' }],
    from: null
  })
  made.slice(2).forEach(running)
  expect(service.state().map((l) => `${l.build}#${l.lane}`)).toEqual([
    'tower#A',
    'castle#A',
    'castle#B'
  ])
  await expect(
    service.start({ ...request, build: 'castle', lanes: [{ lane: 'C', text: 'x' }], from: null })
  ).rejects.toThrow('at most 2')
  vi.mocked(made[1].close).mockClear()
  service.closeAll('castle')
  expect(made[2].close).toHaveBeenCalled()
  expect(made[1].close).not.toHaveBeenCalled()
  running(made[1])

  provider = 'antigravity'
  await expect(service.start({ ...request, from: null })).rejects.toThrow(
    /isolate parallel variant/
  )
  provider = 'codex'
  await expect(service.start({ ...request, from: null, mode: 'acceptEdits' })).rejects.toThrow(
    /Permission mode/
  )
  provider = 'ollama'
  await expect(service.start({ ...request, from: null, effort: 'high' })).rejects.toThrow(
    /Reasoning effort/
  )
})

it('closes idle sessions of other builds and resumes them on the next message', async () => {
  const made: Service[] = []
  const sessions: { s: Service; emit: AgentDeps['emit'] }[] = []
  const broadcast = vi.fn()
  const service = new VariantService(
    (build, l, provider, emit) => {
      const s = lane(provider)
      const set = (state: Service['state']): void => {
        s.state = state
        emit('agent:state', state)
      }
      s.close = vi.fn(() => set(offState(provider)))
      s.send = vi.fn(async () => {
        set({ ...offState(provider), build, sessionId: `${build}-${l}`, status: 'idle' })
        return undefined
      })
      s.pending = vi.fn(() => [])
      sessions.push({ s, emit })
      made.push(s)
      return s
    },
    () => 'claude',
    broadcast,
    () => 2
  )
  const start = (build: string): Promise<void> =>
    service.start({
      build,
      lanes: [{ lane: 'A', text: 'x' }],
      from: null,
      model: null,
      effort: null
    })
  await start('tower')
  broadcast.mockClear()
  await start('castle')
  expect(made[0].state.status).toBe('off')
  // the closed lane still reads as finished, with nothing announced about it
  expect(service.state()[0].data).toMatchObject({ status: 'idle', sessionId: 'tower-A' })
  expect(broadcast.mock.calls.some(([, e]) => e.build === 'tower')).toBe(false)

  vi.mocked(made[0].send).mockRejectedValueOnce(new Error('offline'))
  await expect(service.send('tower', 'A', 'more')).rejects.toThrow('offline')
  await service.send('tower', 'A', 'more')
  expect(made[0].send).toHaveBeenLastCalledWith(
    expect.objectContaining({ build: 'tower', resume: { provider: 'claude', id: 'tower-A' } })
  )
  expect(made[0].state.status).toBe('idle')
  expect(broadcast.mock.calls.some(([, e]) => e.build === 'tower')).toBe(true)

  // a start that fails late, for example signed out, clears the session's state twice in a row
  const signedOut = async (): Promise<never> => {
    const { emit, s } = sessions[0]
    emit('agent:state', (s.state = { ...s.state, build: 'tower', status: 'starting' }))
    s.close()
    throw new Error('Sign in')
  }
  await start('castle')
  vi.mocked(made[0].send).mockImplementationOnce(signedOut).mockImplementationOnce(signedOut)
  await expect(service.send('tower', 'A', 'more')).rejects.toThrow('Sign in')
  expect(service.round('tower')[0]).toMatchObject({ state: 'failed', error: 'Sign in' })
  await expect(service.send('tower', 'A', 'more')).rejects.toThrow('Sign in')
  await service.send('tower', 'A', 'more')
  expect(made[0].send).toHaveBeenLastCalledWith(
    expect.objectContaining({ resume: { provider: 'claude', id: 'tower-A' } })
  )
  expect(service.round('tower')[0].state).toBe('done')
  expect(made[1].state.status).toBe('off')

  // a working lane is never closed
  made[0].state = { ...made[0].state, status: 'running' }
  await service.send('castle', 'A', 'more')
  expect(made[0].state.status).toBe('running')

  // nor is an idle one whose background work still runs, unless it is named
  const background = (backgroundWork: boolean): void =>
    void Object.assign(made[1], { backgroundWork })
  background(true)
  await service.send('tower', 'A', 'more')
  await start('tower')
  expect(made[1].state.status).toBe('idle')
  background(false)
  await start('tower')
  expect(made[1].state.status).toBe('off')
  await service.send('castle', 'A', 'more')
  background(true)
  service.park((build) => build === 'castle')
  expect(made[1].state.status).toBe('off')
})

it('reports how each lane of the current round stands and what it said last', async () => {
  const made: { service: Service; emit: AgentDeps['emit'] }[] = []
  const service = new VariantService(
    (_build, _lane, provider, emit) => {
      const s = Object.assign(lane(provider), { pending: vi.fn(() => []), interrupt: vi.fn() })
      s.state.status = 'off'
      made.push({ service: s, emit })
      return s
    },
    () => 'claude',
    vi.fn(),
    () => 3
  )
  const [a, b, c] = ['A', 'B', 'C'] as const
  await expect(
    service.start({
      build: 'tower',
      lanes: [a, b].map((l) => ({ lane: l, text: 'x' })),
      from: null,
      model: null,
      effort: null
    })
  ).resolves.toBeUndefined()
  const status = (i: number, state: Partial<Service['state']>): void =>
    void Object.assign(made[i].service.state, state)
  status(0, { status: 'running' })
  status(1, { status: 'running' })
  vi.mocked(made[1].service.pending).mockReturnValue([{} as PermissionAsk])
  const say = (m: Partial<AgentMsg>): void =>
    made[0].emit('agent:msg', { type: 'text', id: 'x', parent: null, ...m })
  say({ text: 'Copper roof.' })
  say({ text: 'Dra', delta: true })
  say({ text: 'Hmm.', thought: true })
  say({ text: 'From a subagent.', parent: 'task-1' })
  expect(service.round('tower')).toMatchObject([
    { lane: 'A', state: 'running', said: 'Copper roof.' },
    { lane: 'B', state: 'waiting' }
  ])
  expect(service.round('castle')).toEqual([])

  status(0, { status: 'idle' })
  expect(service.round('tower')[0].state).toBe('done')
  await service.interrupt('tower', b)
  status(1, { status: 'idle' })
  expect(service.round('tower')[1].state).toBe('stopped')
  // Claude reports a failed turn only in its last message
  made[0].emit('agent:msg', {
    type: 'turn-end',
    id: 'e',
    text: 'stopped: usage limit',
    error: true
  })
  expect(service.round('tower')[0]).toMatchObject({
    state: 'failed',
    error: 'stopped: usage limit'
  })
  await service.send('tower', a, 'again')
  expect(service.round('tower')[0].state).toBe('done')
  vi.mocked(made[0].service.send).mockRejectedValueOnce(new Error('offline'))
  await expect(service.send('tower', a, 'again')).rejects.toThrow('offline')
  expect(service.round('tower')[0]).toMatchObject({ state: 'failed', error: 'offline' })

  // a new round leaves out the closed lanes, and a lane counts as working before its session says so
  service.closeAll('tower')
  expect(service.round('tower')).toEqual([])
  const start = service.start({
    build: 'tower',
    lanes: [{ lane: c, text: 'x' }],
    from: null,
    model: null,
    effort: null
  })
  expect(service.busy('tower')).toBe(true)
  await start
  expect(service.round('tower').map((l) => l.lane)).toEqual(['C'])
})

/** Lanes whose sessions report their state like the real ones. */
function rounds(provider: Provider): {
  service: VariantService
  sent: Record<string, ReturnType<typeof vi.fn>>
  fork: ReturnType<typeof vi.fn>
  set: (lane: string, state: Partial<AgentState>) => void
  start: (lanes: ('A' | 'B')[], from?: string | null) => Promise<void>
} {
  const sets: Record<string, (state: Partial<AgentState>) => void> = {}
  const sent: Record<string, ReturnType<typeof vi.fn>> = {}
  const fork = vi.fn(async () => '019abcde-1234-7000-8000-000000000001')
  const service = new VariantService(
    (build, l, p, emit) => {
      const s = lane(p)
      s.state = offState(p)
      sets[l] = (state) => emit('agent:state', (s.state = { ...s.state, ...state }))
      s.close = vi.fn(() => sets[l](offState(p)))
      s.interrupt = vi.fn(async () => s.close())
      s.fork = fork
      s.pending = () => []
      sent[l] = vi.fn(async (m) => {
        const sessionId = m.resume?.id ?? `${build}-${l}`
        sets[l]({ ...offState(p), build, sessionId, status: 'running', model: m.model })
      })
      s.send = sent[l] as unknown as Service['send']
      return s
    },
    () => provider,
    vi.fn(),
    () => 3
  )
  return {
    service,
    sent,
    fork,
    set: (l, state) => sets[l](state),
    start: (lanes, from = null) =>
      service.start({
        build: 'tower',
        lanes: lanes.map((l) => ({ lane: l, text: `task ${l}` })),
        from,
        model: 'fixture',
        effort: null
      })
  }
}

it('gives a variant stopped while it starts its task with the next message', async () => {
  const t = rounds('claude')
  await t.start(['A'])
  t.service.closeAll()
  t.sent.A.mockImplementationOnce(async () => {
    t.set('A', { build: 'tower', status: 'starting' })
    await t.service.interrupt('tower', 'A')
    throw new Error('Agent start canceled')
  })
  await t.start(['A'])
  expect(t.service.round('tower')[0].state).toBe('stopped')
  await t.service.send('tower', 'A', 'go on')
  expect(t.sent.A).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: 'task A\n\ngo on', resume: null, model: 'fixture' })
  )
  t.set('A', { status: 'idle' })
  await t.service.send('tower', 'A', 'steeper')
  expect(t.sent.A).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: 'steeper', resume: { provider: 'claude', id: 'tower-A' } })
  )
})

it('goes on in the same session after its app-server exits mid-turn', async () => {
  const t = rounds('codex')
  await t.start(['A'])
  t.set('A', { mode: 'auto', effort: 'high' })
  t.set('A', offState('codex')) // CodexAgent.fail closes the session, then says why
  t.set('A', { error: 'Codex app-server exited (1).' })
  expect(t.service.round('tower')[0]).toMatchObject({
    state: 'failed',
    error: 'Codex app-server exited (1).'
  })
  await t.service.send('tower', 'A', 'go on')
  expect(t.sent.A).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: 'go on',
      resume: { provider: 'codex', id: 'tower-A' },
      model: 'fixture',
      effort: 'high',
      mode: 'auto'
    })
  )
})

it('starts a variant whose first start failed, or was never reached, with the next message', async () => {
  const from = '019abcde-1234-7000-8000-000000000009'
  const t = rounds('codex')
  t.fork.mockRejectedValueOnce(new Error('not signed in'))
  await expect(t.start(['A', 'B'], from)).rejects.toThrow('not signed in')
  expect(t.service.round('tower')).toMatchObject([
    { lane: 'A', state: 'failed', error: 'not signed in' },
    { lane: 'B', state: 'failed', error: 'not signed in' }
  ])
  expect(t.sent.B).not.toHaveBeenCalled()
  for (const l of ['A', 'B']) {
    await t.service.send('tower', l, 'try again')
    expect(t.fork).toHaveBeenLastCalledWith(from, `tower#${l}`)
    expect(t.sent[l]).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: `task ${l}\n\ntry again`,
        resume: { provider: 'codex', id: '019abcde-1234-7000-8000-000000000001' }
      })
    )
  }
})

it('adds up what a variant cost over all its sessions', async () => {
  const t = rounds('claude')
  const cost = (): number | null => t.service.state()[0].data.cost
  await t.start(['A'])
  t.set('A', { status: 'idle', cost: 0.5 })
  t.service.park(() => true)
  expect(cost()).toBe(0.5)
  await t.service.send('tower', 'A', 'more')
  expect(cost()).toBe(0.5)
  t.set('A', { cost: 0.25 })
  expect(cost()).toBe(0.75)
  // a new round counts from 0
  t.set('A', { status: 'idle' })
  await t.start(['A'])
  expect(cost()).toBe(0)

  const codex = rounds('codex')
  await codex.start(['A'])
  expect(codex.service.state()[0].data.cost).toBeNull() // this provider reports none
})
