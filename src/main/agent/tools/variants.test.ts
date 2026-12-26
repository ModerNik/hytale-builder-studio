import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSend, AgentState, Provider } from '@shared/api'
import { offState } from '@shared/constants'
import type { Service } from '../provider-agent'
import type { McpDeps } from '../studio-tool'
import { VariantService } from '../variants'
import { variantTools } from './variants'

const A = 'builds/tower/out/build_A.prefab.json'
let repo: string
let provider: Provider
let sessions: Record<string, Service>
let sent: AgentSend[]
let events: [string, Record<string, unknown>][] // what reaches the renderer, in order
let refuse: string | null // the lane whose session does not start
let variants: VariantService
const ready = vi.fn(async () => {})
const runtimeIdle = vi.fn()

const call = async (
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  caller?: AgentState
): Promise<string> => {
  const d = {
    build: {
      settings: () => ({ workspace: repo, provider }),
      ready,
      runtimeIdle,
      versions: async () => [A, 'builds/tower/out/v1.prefab.json'],
      variants,
      broadcast: (channel: string, payload: Record<string, unknown>) =>
        events.push([channel, payload])
    }
  } as unknown as McpDeps
  const tool = variantTools.find((t) => t.name === name)!
  return (await tool.run(d, args, signal, caller)).content[0].text
}
const start = (more: Record<string, unknown> = {}, caller?: AgentState): Promise<string> =>
  call(
    'start_variants',
    { build: 'tower', brief: 'A tower.', directions: ['copper roof', 'open crown'], ...more },
    undefined,
    caller
  )
const acts = (): Record<string, unknown>[] =>
  events.filter(([c]) => c === 'variant:act').map(([, p]) => p)
const finish = (lane: string): void => void (sessions[lane].state.status = 'idle')

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'bs-variants-'))
  mkdirSync(join(repo, 'builds/tower/refs'), { recursive: true })
  writeFileSync(join(repo, 'builds/tower/build.py'), '')
  writeFileSync(
    join(repo, 'builds/tower/refs/index.json'),
    JSON.stringify({ refs: [{ id: 'r1', kind: 'note', added: '', note: 'warm stone' }] })
  )
  provider = 'claude'
  sessions = {}
  sent = []
  events = []
  refuse = null
  vi.clearAllMocks()
  variants = new VariantService(
    (build, lane, p, emit) => {
      const set = (state: Partial<AgentState>): void => {
        s.state = { ...s.state, ...state }
        emit('agent:state', s.state)
      }
      const s = {
        state: offState(p),
        pending: () => [],
        close: () => set(offState(p)),
        interrupt: vi.fn(async () => set({ status: 'idle' })),
        send: async (m: AgentSend) => {
          if (lane === refuse) throw new Error('not signed in')
          sent.push(m)
          set({ status: 'running', build, sessionId: `${build}-${lane}` })
        }
      } as unknown as Service
      return (sessions[lane] = s)
    },
    () => provider,
    (channel, payload) => events.push([channel, payload as Record<string, unknown>]),
    () => 3
  )
})
afterEach(() => rmSync(repo, { recursive: true, force: true }))

it('starts one lane per direction and tells the renderer first', async () => {
  await start({ refs: ['r1'] })
  expect(ready).toHaveBeenCalledWith('variants')
  expect(sent).toMatchObject([
    { build: 'tower', resume: null, model: 'sonnet', effort: null, mode: 'default' },
    { build: 'tower', resume: null, model: 'sonnet', effort: null, mode: 'default' }
  ])
  expect(sent[0].text).toContain('You are variant A, one of 2 variants of builds/tower')
  expect(sent[0].text).toContain('- note: warm stone')
  expect(sent[1].text).toContain('Your direction (variant B): open crown')
  expect(events[0]).toEqual([
    'variant:act',
    {
      build: 'tower',
      act: 'start',
      prompts: { A: sent[0].text, B: sent[1].text },
      round: {
        part: 'build',
        brief: 'A tower.',
        forked: false,
        tries: { A: 'copper roof', B: 'open crown' }
      }
    }
  ])
})

it("takes the caller's model only on the same provider", async () => {
  const caller: AgentState = {
    ...offState('codex'),
    model: 'fixture',
    effort: 'high',
    speed: 'priority',
    mode: 'auto'
  }
  provider = 'codex'
  await start({}, caller)
  expect(sent[0]).toMatchObject({
    provider: 'codex',
    model: 'fixture',
    effort: 'high',
    speed: 'priority',
    mode: 'auto'
  })
  variants.closeAll()
  provider = 'claude'
  await start({}, caller)
  expect(sent[2]).toMatchObject({
    provider: 'claude',
    model: 'sonnet',
    effort: null,
    mode: 'default'
  })
  variants.closeAll()
  provider = 'ollama'
  await start({}, caller)
  expect(sent[4]).toMatchObject({ provider: 'ollama', model: null, effort: null })
})

it('refuses what cannot start before anything changes', async () => {
  await expect(start({ build: 'nope' })).rejects.toThrow('no build nope')
  await expect(start({ script: 'roof' })).rejects.toThrow('builds/tower/roof.py')
  await expect(start({ refs: ['r1', 'r9'] })).rejects.toThrow('no ref r9')
  await expect(start({ directions: ['1', '2', '3', '4'] })).rejects.toThrow('at most 3')
  runtimeIdle.mockImplementationOnce(() => {
    throw new Error('installing')
  })
  await expect(start()).rejects.toThrow('installing')
  expect(events).toEqual([])

  await start()
  events = []
  await expect(start()).rejects.toThrow('still running')
  expect(events).toEqual([])
  expect(variants.busy('tower')).toBe(true)
})

it('shows a failed start in the lanes that did not start and fails itself', async () => {
  refuse = 'B'
  await expect(start()).rejects.toThrow('not signed in')
  expect(acts().slice(1)).toEqual([
    { build: 'tower', act: 'error', lane: 'B', error: 'not signed in' }
  ])
  const status = JSON.parse(await call('variant_status', { build: 'tower' }))
  expect(status).toMatchObject([
    { variant: 'A', state: 'running' },
    { variant: 'B', state: 'failed', error: 'not signed in' }
  ])
})

it('leaves a lane that finished before a later one failed to start alone', async () => {
  refuse = 'B'
  const round = variants.round.bind(variants)
  vi.spyOn(variants, 'round').mockImplementationOnce((build) => {
    finish('A')
    return round(build)
  })
  await expect(start()).rejects.toThrow('not signed in')
  expect(acts().slice(1)).toMatchObject([{ act: 'error', lane: 'B' }])
})

it('waits until no lane runs, or until the call is aborted', async () => {
  expect(await call('variant_status', { build: 'tower', wait: true })).toContain('no variants')
  await start()
  const ac = new AbortController()
  const aborted = call('variant_status', { build: 'tower', wait: true }, ac.signal)
  const waiting = call('variant_status', { build: 'tower', wait: true })
  ac.abort()
  await expect(aborted).rejects.toThrow(/abort/i)
  finish('A')
  finish('B')
  expect(JSON.parse(await waiting)).toEqual([
    { variant: 'A', state: 'done', file: A, reply: null },
    { variant: 'B', state: 'done', file: null, reply: null }
  ])
})

it('messages an idle lane on its own provider', async () => {
  const say = (variant = 'A'): Promise<string> =>
    call('message_variant', { build: 'tower', variant, text: 'steeper' })
  await start()
  await expect(say()).rejects.toThrow('still running')
  await expect(say('C')).rejects.toThrow('no variant C')
  expect(acts()).toHaveLength(1)

  finish('A')
  provider = 'codex'
  events = []
  await say()
  expect(ready).toHaveBeenLastCalledWith(
    'variants',
    expect.objectContaining({ provider: 'claude' })
  )
  expect(sent.at(-1)).toMatchObject({ provider: 'claude', text: 'steeper' })
  expect(events[0]).toEqual([
    'variant:act',
    { build: 'tower', act: 'send', lane: 'A', text: 'steeper' }
  ])

  finish('A')
  refuse = 'A'
  await expect(say()).rejects.toThrow('not signed in')
  expect(acts().at(-1)).toMatchObject({ act: 'error', lane: 'A', error: 'not signed in' })
})

it('stops one lane or every running one', async () => {
  await start()
  events = []
  await call('stop_variants', { build: 'tower', variant: 'A' })
  expect(events[0]).toEqual(['variant:act', { build: 'tower', act: 'stop', lane: 'A' }])
  await call('stop_variants', { build: 'tower' })
  expect(sessions.A.interrupt).toHaveBeenCalledTimes(1)
  expect(sessions.B.interrupt).toHaveBeenCalledTimes(1)
  expect(await call('stop_variants', { build: 'tower' })).toContain('nothing to stop')
  const status = JSON.parse(await call('variant_status', { build: 'tower' }))
  expect(status).toMatchObject([{ state: 'stopped' }, { state: 'stopped' }])
})
