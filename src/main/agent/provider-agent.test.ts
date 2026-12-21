import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CAPABILITIES,
  SettingsSchema,
  type AgentState,
  type Provider,
  type ThreadEvent
} from '@shared/api'
import type { AgentDeps } from './agent'

vi.mock('../app/settings', () => ({ pythonEnv: () => ({}) }))
// a thread's service: send makes it live and running; tests set it idle by hand
const fake = vi.hoisted(() => ({
  made: [] as { state: { status: string; sessionId: string | null } }[],
  fork: vi.fn<(id: string, tag: string, point?: string) => Promise<string>>(
    async () => '00000000-0000-4000-8000-000000000099'
  )
}))
vi.mock('./agent', () => ({
  NO_KEY: 'Claude needs your own Anthropic API key.',
  AgentService: class {
    readonly capabilities = CAPABILITIES.claude
    state = {
      status: 'off',
      sessionId: null as string | null,
      capabilities: CAPABILITIES.claude,
      cost: 0
    }
    constructor(private d: { emit(ch: string, p: unknown): void }) {
      fake.made.push(this)
    }
    async send(a: { resume: { id: string } | null }): Promise<string> {
      this.state = {
        status: 'running',
        sessionId: a.resume?.id ?? crypto.randomUUID(),
        capabilities: CAPABILITIES.claude,
        cost: 0
      }
      this.d.emit('agent:state', this.state)
      return 'turn-1'
    }
    fork(id: string, tag: string, point?: string): Promise<string> {
      return fake.fork(id, tag, point)
    }
    setMode = vi.fn(async () => undefined)
    configure = vi.fn(async () => undefined)
    close(): void {
      this.state = {
        status: 'off',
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

it('requires a key when Claude API billing is selected', async () => {
  root = mkdtempSync(join(tmpdir(), 'studio claude key '))
  const claude = join(root, 'claude.exe')
  const gitBash = join(root, 'bash.exe')
  writeFileSync(claude, '')
  writeFileSync(gitBash, '')
  const s = SettingsSchema.parse({
    workspace: root,
    python: '',
    pack: '',
    jar: '',
    schematics: '',
    claude,
    gitBash
  })
  const { ProviderAgent } = await import('./provider-agent')
  let key: string | null = null
  const agent = new ProviderAgent(
    { settings: () => s, emit: () => {}, apiKey: () => key } as unknown as AgentDeps,
    root,
    async () => {}
  )
  expect((await agent.diagnose('claude'))[0]).toMatchObject({
    ok: false,
    detail: expect.stringContaining('Anthropic API key')
  })
  key = 'sk-ant-api03-fixture'
  expect((await agent.diagnose('claude'))[0].ok).toBe(true)
  expect(() => agent.login()).toThrow(/API key/)
})

const S1 = '00000000-0000-4000-8000-000000000001'
type Emitted = { channel: string; payload: ThreadEvent<AgentState> }
const pool = async (): Promise<{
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
      settings: () => s,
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

it('keeps at most four live threads, closing the oldest idle one', async () => {
  const { agent, emitted, send } = await pool()
  for (const t of ['t1', 't2', 't3', 't4']) await send(t)
  expect(emitted.at(-1)).toMatchObject({
    channel: 'agent:state',
    payload: { thread: 't4', data: { status: 'running' } }
  })
  expect(agent.busy()).toBe(true)
  await expect(send('t5')).rejects.toThrow(/4 agent threads are working/)
  const threads = agent.state().threads
  const service = (t: string): { state: { status: string } } =>
    fake.made.find((m) => m.state === threads[t])!
  service('t3').state.status = 'idle'
  service('t2').state.status = 'idle'
  await send('t5')
  // t2 was sent to before t3, so it goes; its session stays resumable in the store
  expect(Object.keys(agent.state().threads)).toEqual(['t1', 't3', 't4', 't5'])
  expect(emitted).toContainEqual({
    channel: 'agent:state',
    payload: { thread: 't2', data: expect.objectContaining({ status: 'off' }) }
  })
  agent.select()
  expect(agent.state().threads).toEqual({})
  expect(agent.busy()).toBe(false)
  expect(emitted.at(-1)?.payload.thread).toBeNull()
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
      { settings: () => s, emit: () => {}, apiKey: () => null } as unknown as AgentDeps,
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
  expect(() => agy.lane('A', () => {})).toThrow(/isolate parallel variant/)
  await expect(agy.fork(agyRef, 'tower')).rejects.toThrow(/Forking/)
  await expect(agy.rewindPoints(agyRef)).rejects.toThrow(/Rewinding/)
  await expect(agy.rewind(agyRef, 'tower', 'u1', null, () => {})).rejects.toThrow(/Rewinding/)
  await expect(agy.rewindPreview(agyRef, 'tower', 'u1')).resolves.toEqual({
    files: [],
    unavailable: expect.stringMatching(/Rewinding/)
  })
  await expect(agy.mcpToggle('t1', 'docs', false)).rejects.toThrow(/Switching MCP/)
  await expect(agy.commands('t1')).resolves.toEqual([])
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
