import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { MCP_URL } from '@shared/constants'
import type { RpcMessage } from './codex-rpc'
import { AntigravityAgent } from './antigravity-agent'
import type { AgentDeps } from './agent'

const stub = vi.hoisted(() => ({
  receive: vi.fn<(m: RpcMessage) => void>() as (m: RpcMessage) => void,
  complete: vi.fn<() => void>() as () => void,
  request: vi.fn(),
  respond: vi.fn(),
  notify: vi.fn(),
  close: vi.fn()
}))
vi.mock('../app/settings', () => ({ pythonEnv: () => ({}) }))
vi.mock('../runtime/detect', () => ({ findAntigravity: () => '/bin/agy' }))
vi.mock('./agent-resources', () => ({ agentResources: () => ({ instructions: 'Build rules' }) }))
vi.mock('./codex-rpc', () => ({
  StdioRpc: class {
    constructor(_file: string, _args: string[], _options: unknown, receive: typeof stub.receive) {
      stub.receive = receive
    }
    request = stub.request
    respond = stub.respond
    notify = stub.notify
    close = stub.close
  }
}))
const id = '00000000-0000-4000-8000-000000000001'
const turn = {
  provider: 'antigravity' as const,
  build: 'tower',
  text: 'Hi',
  resume: null,
  model: 'example',
  effort: null
}
let root = ''
function setup(): AntigravityAgent {
  root = mkdtempSync(join(tmpdir(), 'studio-acp-'))
  const settings = SettingsSchema.parse({
    workspace: root,
    python: '',
    claude: '',
    jar: '',
    pack: '',
    schematics: '',
    provider: 'antigravity'
  })
  stub.request.mockImplementation(async (method: string) => {
    if (method === 'initialize') return { protocolVersion: 1 }
    if (method === 'session/new')
      return {
        sessionId: id,
        models: {
          currentModelId: 'example',
          availableModels: [{ modelId: 'example', name: 'Example' }]
        }
      }
    if (method === 'session/prompt')
      return new Promise((resolve) => {
        stub.complete = () => resolve({ stopReason: 'end_turn' })
      })
    return {}
  })
  return new AntigravityAgent(
    { settings: () => settings, emit: vi.fn() } as unknown as AgentDeps,
    root
  )
}
afterEach(() => {
  vi.clearAllMocks()
  rmSync(root, { recursive: true, force: true })
})
it('discovers models, connects Studio MCP and resumes only in the owning build', async () => {
  const agent = setup()
  expect(await agent.models()).toEqual([{ name: 'Example', value: 'example', isDefault: true }])
  await agent.send(turn)
  expect(stub.request).toHaveBeenCalledWith(
    'session/new',
    expect.objectContaining({ cwd: root, mcpServers: [expect.objectContaining({ url: MCP_URL })] })
  )
  expect(stub.request).toHaveBeenCalledWith('session/set_model', {
    sessionId: id,
    modelId: 'example'
  })
  for (const text of ['He', 'llo'])
    stub.receive({
      method: 'session/update',
      params: {
        sessionId: id,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      }
    })
  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read' }
    }
  })
  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  agent.close()
  expect(await agent.history(id)).toMatchObject([
    { type: 'user' },
    { type: 'text', text: 'Hello' },
    { type: 'tool', name: 'Read' },
    { type: 'turn-end', error: false }
  ])
  const resume = { provider: turn.provider, id }
  await expect(agent.send({ ...turn, build: 'other', resume })).rejects.toThrow(
    /another workspace or build/
  )
  await agent.send({ ...turn, resume })
  expect(stub.request).toHaveBeenCalledWith(
    'session/resume',
    expect.objectContaining({ sessionId: id })
  )
  agent.close()
})
it('allows only one action and cancels outstanding permissions on stop', async () => {
  const agent = setup()
  await agent.send(turn)
  const ask = (n: number): void =>
    stub.receive({
      method: 'session/request_permission',
      id: n,
      params: {
        sessionId: id,
        toolCall: { title: 'Write file' },
        options: [
          { kind: 'allow_always', optionId: 'all' },
          { kind: 'allow_once', optionId: 'once' }
        ]
      }
    })
  ask(1)
  agent.permit({ id: agent.pending()[0].id, decision: 'allow' })
  await vi.waitFor(() =>
    expect(stub.respond).toHaveBeenCalledWith(1, {
      outcome: { outcome: 'selected', optionId: 'once' }
    })
  )
  ask(2)
  await agent.interrupt()
  expect(stub.notify).toHaveBeenCalledWith('session/cancel', { sessionId: id })
  expect(stub.respond).toHaveBeenCalledWith(2, { outcome: { outcome: 'cancelled' } })
  agent.close()
})
