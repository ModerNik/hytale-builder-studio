import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CAPABILITIES,
  SettingsSchema,
  type AgentMsg,
  type AgentSend,
  type AgentState,
  type HistoryPage,
  type Provider,
  type ThreadEvent
} from '@shared/api'
import type { AgentDeps } from './agent'
import { CodexAgent } from './codex-agent'

vi.mock('../app/settings', () => ({ pythonEnv: () => ({}) }))
// a thread's service: send makes it live and running; tests set it idle by hand
const fake = vi.hoisted(() => ({
  made: [] as {
    state: { status: string; sessionId: string | null; build: string | null }
    completeTurn?: (turn: string | undefined, more?: boolean) => Promise<void>
    keepOnClose?: string
  }[],
  steer: vi.fn(async () => undefined),
  fork: vi.fn<(id: string, tag: string, point?: string) => Promise<string>>(
    async () => '00000000-0000-4000-8000-000000000099'
  ),
  rewindPoints: vi.fn<(id: string) => Promise<{ id: string; text: string }[]>>(async () => []),
  rewind: vi.fn<(id: string, tag: string, point: string) => Promise<string | null>>(
    async () => null
  ),
  sessions: vi.fn<(build: string) => Promise<{ id: string }[]>>(async () => []),
  remove: vi.fn<(id: string) => Promise<void>>(async () => undefined),
  sent: vi.fn<(a: AgentSend) => Promise<void>>(async () => undefined),
  history: vi.fn<(id: string) => Promise<AgentMsg[]>>(async () => [])
}))
vi.mock('./agent', () => ({
  AgentService: class {
    readonly capabilities = CAPABILITIES.claude
    state = {
      provider: 'claude',
      status: 'off',
      sessionId: null as string | null,
      build: null as string | null,
      capabilities: CAPABILITIES.claude,
      cost: 0
    }
    constructor(
      private d: {
        emit(ch: string, p: unknown): void
        checkpoint?(session: string, turn: string | undefined, more?: boolean): void | Promise<void>
      }
    ) {
      fake.made.push(this)
    }
    keepOnClose?: string // a complete turn whose subagents still run
    async completeTurn(turn: string | undefined, more = false): Promise<void> {
      if (this.state.sessionId) await this.d.checkpoint?.(this.state.sessionId, turn, more)
      this.state = { ...this.state, status: more ? 'running' : 'idle' }
      this.d.emit('agent:state', this.state)
    }
    async send(a: AgentSend): Promise<string> {
      this.state = {
        provider: 'claude',
        status: 'running',
        build: a.build,
        sessionId: a.resume?.id ?? crypto.randomUUID(),
        capabilities: CAPABILITIES.claude,
        cost: 0
      }
      this.d.emit('agent:state', this.state)
      await fake.sent(a)
      return 'turn-1'
    }
    history = fake.history
    async historyPage(id: string): Promise<HistoryPage> {
      return { messages: await fake.history(id), cursor: null, hasMore: false }
    }
    steer = fake.steer
    interrupt = vi.fn(async () => undefined)
    fork(id: string, tag: string, point?: string): Promise<string> {
      return fake.fork(id, tag, point)
    }
    rewindPoints(id: string): Promise<{ id: string; text: string }[]> {
      return fake.rewindPoints(id)
    }
    rewind(id: string, tag: string, point: string): Promise<string | null> {
      return fake.rewind(id, tag, point)
    }
    sessions(build: string): Promise<{ id: string }[]> {
      return fake.sessions(build)
    }
    remove(id: string): Promise<void> {
      return fake.remove(id)
    }
    setMode = vi.fn(async () => undefined)
    configure = vi.fn(async () => undefined)
    close(): void {
      if (this.keepOnClose) void this.d.checkpoint?.(this.state.sessionId!, this.keepOnClose)
      this.state = {
        provider: 'claude',
        status: 'off',
        build: null,
        sessionId: null,
        capabilities: CAPABILITIES.claude,
        cost: 0
      }
      this.d.emit('agent:state', this.state)
    }
    pending(): unknown[] {
      return []
    }
  }
}))

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const S1 = '00000000-0000-4000-8000-000000000001'
type Emitted = { channel: string; payload: ThreadEvent<AgentState> }
const pool = async (
  selected: { provider: Provider } = { provider: 'claude' }
): Promise<{
  agent: import('./provider-agent').ProviderAgent
  emitted: Emitted[]
  send(thread: string, resume?: string): Promise<string | undefined>
}> => {
  root = mkdtempSync(join(tmpdir(), 'studio pool '))
  const s = SettingsSchema.parse({
    workspace: root,
    python: '',
    pack: '',
    jar: '',
    schematics: '',
    claude: ''
  })
  const emitted: Emitted[] = []
  const { ProviderAgent } = await import('./provider-agent')
  const agent = new ProviderAgent(
    {
      settings: () => ({ ...s, provider: selected.provider }),
      emit: (channel, payload) => void emitted.push({ channel, payload } as Emitted)
    } as Partial<AgentDeps> as AgentDeps,
    root,
    async () => {}
  )
  const send = (thread: string, resume?: string): Promise<string | undefined> =>
    agent.send(thread, {
      provider: 'claude',
      build: 'tower',
      text: 'go',
      resume: resume ? { provider: 'claude', id: resume } : null,
      model: null,
      effort: null
    })
  return { agent, emitted, send }
}

it('never limits working threads and closes the oldest sessions beyond four idle ones', async () => {
  const { agent, emitted, send } = await pool()
  const all = Array.from({ length: 12 }, (_, i) => `t${i + 1}`)
  for (const t of all) await send(t)
  expect(emitted.at(-1)).toMatchObject({
    channel: 'agent:state',
    payload: { thread: 't12', data: { status: 'running' } }
  })
  expect(agent.busy()).toBe(true)
  expect(agent.busyOn('tower')).toBe(true)
  expect(agent.busyOn('castle')).toBe(false)
  const threads = agent.state().threads
  const service = (t: string): { state: { status: string } } =>
    fake.made.find((m) => m.state === threads[t])!
  for (const t of ['t2', 't3', 't4', 't5', 't6']) service(t).state.status = 'idle'
  await send('t13')
  // t2 was sent to first, so it goes; its session stays resumable in the store
  expect(Object.keys(agent.state().threads)).toEqual([...all.filter((t) => t !== 't2'), 't13'])
  expect(emitted).toContainEqual({
    channel: 'agent:state',
    payload: { thread: 't2', data: expect.objectContaining({ status: 'off' }) }
  })
  agent.reset()
  expect(agent.state().threads).toEqual({})
  expect(agent.busy()).toBe(false)
  expect(emitted.at(-1)?.payload.thread).toBeNull()
})

it('keeps an idle session open while its background work runs', async () => {
  const { agent, send } = await pool()
  const idle = ['t1', 't2', 't3', 't4', 't5']
  for (const t of idle) await send(t)
  const threads = agent.state().threads
  for (const t of idle) threads[t].status = 'idle'
  threads.t1.background = true
  await send('t6')
  expect(Object.keys(agent.state().threads)).toEqual([...idle, 't6'])
  threads.t1.background = false
  await send('t7')
  expect(Object.keys(agent.state().threads)).toEqual(['t2', 't3', 't4', 't5', 't6', 't7'])
  agent.closeAll()
})

it('opens a stored session in one thread only', async () => {
  const { agent, send } = await pool()
  await send('t1', S1)
  await expect(send('t2', S1)).rejects.toThrow(/already open in another thread/)
  await expect(agent.remove({ provider: 'claude', id: S1 })).rejects.toThrow(/Close the thread/)
  await send('t1', S1)
  agent.close('t1')
  await send('t2', S1)
  expect(Object.keys(agent.state().threads)).toEqual(['t2'])
})

it('keeps threads on their provider when another one is selected', async () => {
  const selected: { provider: Provider } = { provider: 'claude' }
  const { agent, emitted, send } = await pool(selected)
  await send('t1', S1)
  selected.provider = 'antigravity'
  agent.select()
  expect(emitted.at(-1)).toMatchObject({
    payload: { thread: null, data: { provider: 'antigravity', status: 'off' } }
  })
  expect(agent.state()).toMatchObject({
    primary: { provider: 'antigravity' },
    threads: { t1: { provider: 'claude', status: 'running' } }
  })
  // Antigravity has no reasoning effort, but this thread is Claude's
  await expect(agent.configure('t1', 'opus', 'high')).resolves.toBeUndefined()
  await expect(send('t2')).resolves.toBe('turn-1')
  await expect(
    agent.send('t3', {
      provider: 'codex',
      build: 'tower',
      text: 'go',
      resume: { provider: 'claude', id: S1 },
      model: null,
      effort: null
    })
  ).rejects.toThrow(/another provider/)
  // stored sessions of every provider are listed; Codex and Antigravity have none here
  fake.sessions.mockResolvedValueOnce([{ id: S1 }])
  await expect(agent.sessions('tower')).resolves.toEqual([{ id: S1 }])
  agent.closeAll()
})

it('refuses targeted fork while session is busy and forwards point when idle', async () => {
  fake.fork.mockClear()
  const { agent, send } = await pool()
  await expect(send('t1', S1)).resolves.toBe('turn-1')
  await expect(agent.fork({ provider: 'claude', id: S1 }, 'tower', 'u1')).rejects.toThrow(
    /Wait for the current turn.*forking/
  )
  const service = fake.made.find((m) => m.state === agent.state().threads.t1)!
  service.state.status = 'idle'
  await expect(agent.fork({ provider: 'claude', id: S1 }, 'tower', 'u1')).resolves.toEqual({
    provider: 'claude',
    id: '00000000-0000-4000-8000-000000000099'
  })
  expect(fake.fork).toHaveBeenCalledWith(S1, 'tower', 'u1')
})

it('enforces capabilities consistently across providers, modes and unavailable actions', async () => {
  root = mkdtempSync(join(tmpdir(), 'studio caps '))
  const { ProviderAgent } = await import('./provider-agent')
  const makeAgent = (provider: Provider): import('./provider-agent').ProviderAgent => {
    const s = SettingsSchema.parse({
      workspace: root,
      python: '',
      pack: '',
      claude: '',
      provider
    })
    return new ProviderAgent(
      { settings: () => s, emit: () => {} } as unknown as AgentDeps,
      root,
      async () => {}
    )
  }

  for (const provider of ['claude', 'codex', 'antigravity', 'ollama'] as const) {
    const agent = makeAgent(provider)
    expect(agent.capabilities).toEqual(CAPABILITIES[provider])
    expect(agent.state().primary.capabilities).toEqual(CAPABILITIES[provider])
    expect(agent.state().primary.cost).toBe(CAPABILITIES[provider].cost ? 0 : null)
    agent.closeAll()
  }

  // Antigravity rejects unavailable operations consistently in main
  const agy = makeAgent('antigravity')
  const agyRef = { provider: 'antigravity' as const, id: S1 }
  expect(() => agy.lane('tower', 'A', 'antigravity', () => {})).toThrow(/isolate parallel variant/)
  await expect(agy.fork(agyRef, 'tower')).rejects.toThrow(/Forking/)
  await expect(agy.rewindPoints(agyRef)).rejects.toThrow(/Rewinding/)
  await expect(agy.rewind(agyRef, 'tower', 'u1', null, () => {})).rejects.toThrow(/Rewinding/)
  await expect(agy.rewindPreview(agyRef, 'tower', 'u1')).resolves.toEqual({
    files: [],
    unavailable: expect.stringMatching(/Rewinding/)
  })
  await expect(agy.mcpToggle('t1', 'docs', false)).rejects.toThrow(/Switching MCP/)
  await expect(agy.commands('antigravity', 't1')).resolves.toEqual([])
  await expect(agy.configure('t1', 'model-a', 'high')).rejects.toThrow(/Reasoning effort/)
  await expect(
    agy.send('t1', {
      provider: 'antigravity',
      build: 'tower',
      text: '/compact',
      resume: null,
      model: null,
      effort: null
    })
  ).rejects.toThrow(/compaction/i)
  await expect(
    agy.send('t1', {
      provider: 'antigravity',
      build: 'tower',
      text: 'hi',
      resume: null,
      model: null,
      effort: 'medium'
    })
  ).rejects.toThrow(/Reasoning effort/)

  // Codex rejects unsupported modes and compact arguments
  const codex = makeAgent('codex')
  await expect(codex.setMode('t1', 'acceptEdits')).rejects.toThrow(/Permission mode/)
  await expect(
    codex.send('t1', {
      provider: 'codex',
      build: 'tower',
      text: 'hi',
      resume: null,
      model: null,
      effort: null,
      mode: 'acceptEdits'
    })
  ).rejects.toThrow(/Permission mode/)
  await expect(
    codex.send('t1', {
      provider: 'codex',
      build: 'tower',
      text: '/compact keep roof notes',
      resume: null,
      model: null,
      effort: null
    })
  ).rejects.toThrow(/Compact instructions/)

  // Ollama rejects effort, model switching and unsupported modes
  const ollama = makeAgent('ollama')
  await expect(ollama.setMode('t1', 'acceptEdits')).rejects.toThrow(/Permission mode/)
  await expect(ollama.configure('t1', 'llama3', null)).rejects.toThrow(/Changing the model/)
  await expect(ollama.configure('t1', null, 'low')).rejects.toThrow(/Reasoning effort/)

  // Claude allows live mode switch while running
  const { agent: claude, send } = await pool()
  await send('t1', S1)
  await expect(claude.setMode('t1', 'auto')).resolves.toBeUndefined()
  await expect(
    claude.send('t1', {
      provider: 'claude',
      build: 'tower',
      text: '/compact keep roof notes',
      resume: { provider: 'claude', id: S1 },
      model: null,
      effort: 'high',
      mode: 'acceptEdits'
    })
  ).resolves.toBe('turn-1')
})

it('steers a running turn, starts one when it just ended, and checkpoints a follow-on turn', async () => {
  const { agent, emitted, send } = await pool()
  mkdirSync(join(root, 'builds', 'tower'), { recursive: true })
  const file = join(root, 'builds', 'tower', 'build.py')
  writeFileSync(file, 'v0')
  const steer = (text = 'use spruce'): Promise<string | undefined> =>
    agent.send('t1', {
      provider: 'claude',
      build: 'tower',
      text,
      resume: null,
      model: null,
      effort: null,
      steer: S1
    })
  await send('t1', S1)
  const svc = fake.made.find((m) => m.state === agent.state().threads.t1)!
  await expect(steer()).resolves.toBeUndefined()
  expect(fake.steer).toHaveBeenCalledWith(expect.objectContaining({ steer: S1 }))
  await expect(steer('/compact')).rejects.toThrow(/before compacting/)

  // the turn goes on with a steer it had not read: both turns can be rewound
  writeFileSync(file, 'v1')
  await svc.completeTurn!('u1', true)
  writeFileSync(file, 'v2')
  await svc.completeTurn!('u2')
  fake.rewindPoints.mockResolvedValueOnce([
    { id: 'u1', text: 'go' },
    { id: 'u2', text: 'use spruce' }
  ])
  expect(await agent.rewindPoints({ provider: 'claude', id: S1 }, 'tower')).toMatchObject([
    { checkpoint: { status: 'available', changedFiles: 1 } },
    { checkpoint: { status: 'available', changedFiles: 1 } }
  ])

  await send('t1', S1)
  fake.steer.mockRejectedValueOnce(new Error('refused'))
  await expect(steer()).rejects.toThrow('refused')
  fake.steer.mockImplementationOnce(async () => {
    svc.state = { ...svc.state, status: 'idle' }
    throw new Error('No turn is running.')
  })
  await expect(steer()).resolves.toBe('turn-1')
  expect(emitted).toContainEqual({
    channel: 'agent:msg',
    payload: { thread: 't1', data: { type: 'steer', id: S1, state: 'turn' } }
  })

  // Stop, then the turn's result, both while the steer still waits: nothing may start again
  fake.steer.mockImplementationOnce(async () => {
    await agent.interrupt('t1')
    svc.state = { ...svc.state, status: 'idle' }
    throw new Error('No turn is running.')
  })
  await expect(steer()).rejects.toThrow('No turn is running.')
})

it('checkpoints a message a self-started turn left unread, and a complete turn whose chat closes', async () => {
  const { agent, send } = await pool()
  mkdirSync(join(root, 'builds', 'tower'), { recursive: true })
  const file = join(root, 'builds', 'tower', 'build.py')
  writeFileSync(file, 'v0')
  await send('t1', S1)
  const svc = fake.made.find((m) => m.state === agent.state().threads.t1)!
  writeFileSync(file, 'v1')
  await svc.completeTurn!('u1')

  // Claude goes on by itself, so nothing was captured; a second request keeps the first capture
  await svc.completeTurn!(undefined, true)
  await svc.completeTurn!(undefined, true)
  writeFileSync(file, 'v2')
  svc.keepOnClose = 'u2'
  agent.close('t1')

  const points = [
    { id: 'u1', text: 'go' },
    { id: 'u2', text: 'use spruce' }
  ]
  fake.rewindPoints.mockResolvedValueOnce(points)
  await expect(agent.rewindPreview({ provider: 'claude', id: S1 }, 'tower', 'u1')).resolves.toEqual(
    { files: ['build.py'], unavailable: null }
  )
})

it('persists turn checkpoints across ProviderAgent restarts and coordinates rewind aliasing', async () => {
  const S2 = '00000000-0000-4000-8000-000000000002'
  const { agent, send } = await pool()
  const buildDir = join(root, 'builds', 'tower')
  mkdirSync(buildDir, { recursive: true })
  const file = join(buildDir, 'build.py')
  writeFileSync(file, 'v0')

  await send('t1', S1)
  const svc = fake.made.find((m) => m.state === agent.state().threads.t1)!
  writeFileSync(file, 'v1')
  await svc.completeTurn!('u1')

  await send('t1', S1)
  writeFileSync(file, 'v2')
  await svc.completeTurn!('u2')
  agent.close('t1')

  const { ProviderAgent } = await import('./provider-agent')
  const s = SettingsSchema.parse({
    workspace: root,
    python: '',
    pack: '',
    schematics: '',
    claude: ''
  })
  const restarted = new ProviderAgent(
    { settings: () => s, emit: () => {} } as Partial<AgentDeps> as AgentDeps,
    root,
    async () => {}
  )

  fake.sessions.mockResolvedValue([{ id: S1 }, { id: S2 }])
  fake.rewindPoints.mockImplementation(async (id) =>
    id === S1
      ? [
          { id: 'u1', text: 'First turn' },
          { id: 'u2', text: 'Second turn' }
        ]
      : [{ id: 'fork-u1', text: 'First turn' }]
  )
  fake.rewind.mockResolvedValue(S2)

  const points = await restarted.rewindPoints({ provider: 'claude', id: S1 }, 'tower')
  expect(points).toEqual([
    { id: 'u1', text: 'First turn', checkpoint: { status: 'available', changedFiles: 1 } },
    { id: 'u2', text: 'Second turn', checkpoint: { status: 'available', changedFiles: 1 } }
  ])

  const preview = await restarted.rewindPreview({ provider: 'claude', id: S1 }, 'tower', 'u2')
  expect(preview).toEqual({ files: ['build.py'], unavailable: null })

  const forked = await restarted.rewind(
    { provider: 'claude', id: S1 },
    'tower',
    'u2',
    ['build.py'],
    () => {}
  )
  expect(forked).toEqual({ provider: 'claude', id: S2 })
  expect(readFileSync(file, 'utf8')).toBe('v1')

  const forkPoints = await restarted.rewindPoints({ provider: 'claude', id: S2 }, 'tower')
  expect(forkPoints).toEqual([
    { id: 'fork-u1', text: 'First turn', checkpoint: { status: 'available', changedFiles: 1 } }
  ])
  fake.rewind.mockResolvedValueOnce(null)
  await expect(
    restarted.rewind({ provider: 'claude', id: S2 }, 'tower', 'fork-u1', ['build.py'], () => {})
  ).resolves.toBeNull()
  expect(readFileSync(file, 'utf8')).toBe('v0')

  await restarted.remove({ provider: 'claude', id: S1 })
  const afterRemove = await restarted.rewindPoints({ provider: 'claude', id: S1 }, 'tower')
  expect(afterRemove[0].checkpoint?.status).toBe('unavailable')
})

it('hands a chat over to another provider and still shows it as one', async () => {
  const codexRef = { provider: 'codex' as const, id: '00000000-0000-4000-8000-0000000000c0' }
  const codexMsgs: AgentMsg[] = [
    { type: 'user', id: 'u1', text: 'Build a keep', point: 'p1' },
    { type: 'text', id: 'a1', parent: null, text: 'Keep built.' }
  ]
  const codexSession = { ...codexRef, title: 'Keep', tag: 'tower', modified: 1 }
  const codex = {
    sessions: vi.spyOn(CodexAgent.prototype, 'sessions').mockImplementation(async function (
      this: CodexAgent
    ) {
      return this.state.provider === 'codex' ? [codexSession] : [] // Ollama runs on the same class
    }),
    history: vi.spyOn(CodexAgent.prototype, 'history').mockResolvedValue(codexMsgs),
    page: vi
      .spyOn(CodexAgent.prototype, 'historyPage')
      .mockResolvedValue({ messages: codexMsgs, cursor: null, hasMore: false }),
    remove: vi.spyOn(CodexAgent.prototype, 'remove').mockResolvedValue(undefined)
  }
  fake.sessions.mockReset().mockResolvedValue([])
  fake.sent.mockClear()
  const { agent, emitted } = await pool()
  const send = (thread: string, more: Partial<AgentSend>): Promise<string | undefined> =>
    agent.send(thread, {
      provider: 'claude',
      build: 'tower',
      text: 'Add a door',
      resume: null,
      model: null,
      effort: null,
      ...more
    })

  await expect(send('t1', { handoff: codexRef, text: '/compact' })).rejects.toThrow(/compact yet/)
  const foreign = { ...codexRef, id: S1 }
  await expect(send('t1', { handoff: foreign })).rejects.toThrow(/does not belong/)

  // a message that never went out leaves the Codex session as the end of the chat
  fake.sent.mockRejectedValueOnce(new Error('offline'))
  await expect(send('t1', { handoff: codexRef })).rejects.toThrow('offline')
  expect(agent.state().threads).toEqual({})
  const states = emitted.filter((e) => e.channel === 'agent:state').map((e) => e.payload.data)
  const lost = states.findLast((s) => s.sessionId)!.sessionId!
  fake.sessions.mockResolvedValue([{ id: lost }])
  expect((await agent.sessions('tower')).map((s) => s.id).sort()).toEqual(
    [codexRef.id, lost].sort()
  )

  await send('t1', { handoff: codexRef })
  const sent = fake.sent.mock.lastCall![0]
  expect(sent).toMatchObject({ resume: null, title: 'Keep' })
  expect(sent.text).toMatch(/Build a keep[^]*Keep built\.[^]*Add a door$/)
  const claudeRef = { provider: 'claude' as const, id: agent.state().threads.t1.sessionId! }

  // the list has the chat once; its history goes on in Codex, where turns cannot be rewound from here
  fake.sessions.mockResolvedValue([{ id: claudeRef.id }])
  expect((await agent.sessions('tower')).map((s) => s.id)).toEqual([claudeRef.id])
  fake.history.mockResolvedValue([{ type: 'user', id: 'u2', text: sent.text, point: 'p2' }])
  const page = await agent.historyPage(claudeRef)
  expect(page.messages).toMatchObject([
    { type: 'note', text: 'Switched to Claude' },
    { text: 'Add a door', point: 'p2' }
  ])
  const older = await agent.historyPage(claudeRef, { cursor: page.cursor })
  expect(older).toMatchObject({ cursor: null, hasMore: false })
  expect(older.messages.map((m) => ('text' in m ? m.text : ''))).toEqual([
    'Build a keep',
    'Keep built.'
  ])
  expect(older.messages[0]).toMatchObject({ point: undefined })
  codex.page.mockRejectedValueOnce(new Error('gone'))
  await expect(agent.historyPage(claudeRef, { cursor: page.cursor })).resolves.toMatchObject({
    messages: [{ type: 'note', text: 'Earlier messages could not be loaded: gone' }],
    hasMore: false
  })

  // before the first turn after the switch comes the Codex session
  agent.close('t1')
  fake.rewind.mockResolvedValueOnce(null)
  await expect(agent.rewind(claudeRef, 'tower', 'p2', null, () => {})).resolves.toEqual(codexRef)

  // a session that another one continues is never written to again: the next message starts a new one
  fake.sessions.mockResolvedValue([{ id: claudeRef.id }])
  await send('t2', { handoff: claudeRef })
  const third = agent.state().threads.t2.sessionId!
  expect(fake.sent.mock.lastCall![0].text).toMatch(/Build a keep[^]*Add a door[^]*Add a door$/)
  await send('t3', { resume: claudeRef })
  const fourth = agent.state().threads.t3.sessionId!
  expect(fourth).not.toBe(claudeRef.id)
  agent.closeAll()

  // removing one end keeps what the other still shows, removing the last takes the rest along
  fake.remove.mockClear()
  const { ProviderAgent } = await import('./provider-agent')
  const restarted = new ProviderAgent(agent['d'], root, async () => {})
  await restarted.remove({ provider: 'claude', id: third })
  expect(fake.remove.mock.calls).toEqual([[third]])
  await restarted.remove({ provider: 'claude', id: fourth })
  expect(fake.remove.mock.calls).toEqual([[third], [fourth], [claudeRef.id]])
  // the rewind opened the Codex session again, so it stays, also after a restart, until a chat that goes on from it is removed
  expect(codex.remove).not.toHaveBeenCalled()
  await send('t4', { handoff: codexRef })
  const fifth = agent.state().threads.t4.sessionId!
  agent.closeAll()
  await agent.remove({ provider: 'claude', id: fifth })
  expect(codex.remove).toHaveBeenCalledWith(codexRef.id)
  vi.restoreAllMocks()
})
