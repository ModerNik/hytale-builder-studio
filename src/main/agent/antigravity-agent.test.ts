import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsSchema, type AgentMsg } from '@shared/api'
import { MCP_URL } from '@shared/constants'
import type { RpcMessage } from './codex-rpc'
import { AntigravityAgent, parseAcpUpdate } from './antigravity-agent'
import type { AgentDeps } from './agent'
import { startMcp, type McpDeps } from './mcp'

const stub = vi.hoisted(() => ({
  receive: vi.fn<(m: RpcMessage) => void>() as (m: RpcMessage) => void,
  complete: vi.fn<() => void>() as () => void,
  request: vi.fn(),
  respond: vi.fn(),
  notify: vi.fn(),
  emit: vi.fn(),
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
    { settings: () => settings, emit: stub.emit } as unknown as AgentDeps,
    root
  )
}
afterEach(() => {
  vi.clearAllMocks()
  rmSync(root, { recursive: true, force: true })
})
it('routes MCP questions only to the calling ACP chat and keeps the response in history', async () => {
  const agent = setup()
  const server = startMcp({} as McpDeps, () => '', 0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    await agent.send(turn)
    const session = stub.request.mock.calls.find(([method]) => method === 'session/new')![1]
    expect(session._meta.antigravity.systemPrompt.append).toContain('ask_questions')
    const [header] = session.mcpServers[0].headers
    const post = async (method: string, includeHeader = true): Promise<string> => {
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(includeHeader ? { [header.name]: header.value } : {})
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params:
            method === 'tools/list'
              ? {}
              : {
                  name: 'ask_questions',
                  arguments: {
                    questions: [{ question: 'Mode?', options: ['Creative', 'Adventure'] }]
                  }
                }
        })
      })
      expect(response.status).toBe(200)
      return response.text()
    }
    expect(await post('tools/list', false)).not.toContain('ask_questions')
    expect(await post('tools/list')).toContain('ask_questions')
    const updateQuiz = (update: Record<string, unknown>): void =>
      stub.receive({
        method: 'session/update',
        params: { sessionId: id, update: { toolCallId: 'quiz', ...update } }
      })
    updateQuiz({ sessionUpdate: 'tool_call', title: 'mcp__studio__ask_questions' })
    const result = post('tools/call')
    await vi.waitFor(() => expect(agent.pending()[0]?.kind).toBe('question'))
    agent.permit({ id: agent.pending()[0].id, decision: 'allow', answers: { 0: ['Adventure'] } })
    expect(await result).toContain('Adventure')
    updateQuiz({ sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: 'Adventure' })
    stub.complete()
    await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
    const history = await agent.history(id)
    expect(history.filter((m) => m.type === 'tool')).toHaveLength(1)
    expect(history).toContainEqual(
      expect.objectContaining({ type: 'tool-result', text: expect.stringContaining('Adventure') })
    )
    agent.close()
    expect(await post('tools/list')).not.toContain('ask_questions')
  } finally {
    agent.close()
    server.closeAllConnections()
    server.close()
  }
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
  // thoughts and replies share one stream without ids
  for (const [sessionUpdate, text] of [
    ['agent_thought_chunk', 'Look '],
    ['agent_thought_chunk', 'first'],
    ['agent_message_chunk', 'Then answer']
  ])
    stub.receive({
      method: 'session/update',
      params: { sessionId: id, update: { sessionUpdate, content: { type: 'text', text } } }
    })
  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read' }
    }
  })
  // a thought while the tool runs, then its result and the answer
  for (const update of [
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Meanwhile' } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } }
  ])
    stub.receive({ method: 'session/update', params: { sessionId: id, update } })
  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  agent.close()
  const history = await agent.history(id)
  const [meanwhile, done] = ['Meanwhile', 'Done'].map((text) =>
    history.find((m) => m.type === 'text' && m.text === text)
  )
  expect(meanwhile?.id).not.toBe(done?.id)
  expect(history).toMatchObject([
    { type: 'user' },
    { type: 'text', text: 'Hello' },
    { type: 'text', text: 'Look first', thought: true },
    { type: 'text', text: 'Then answer' },
    { type: 'tool', name: 'Read' },
    { type: 'text', text: 'Meanwhile', thought: true },
    { type: 'tool-result', id: 'tool' },
    { type: 'text', text: 'Done' },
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
it('steers with a second prompt and ends the turn when both are answered', async () => {
  const agent = setup()
  await agent.send(turn)
  const endFirst = stub.complete
  await agent.steer({ ...turn, text: 'Use spruce', steer: 'steer-1' })
  expect(stub.request).toHaveBeenLastCalledWith('session/prompt', {
    sessionId: id,
    prompt: [{ type: 'text', text: 'Use spruce' }]
  })
  expect(stub.emit).toHaveBeenCalledWith('agent:msg', {
    type: 'steer',
    id: 'steer-1',
    state: 'read'
  })
  endFirst()
  await new Promise((resolve) => setTimeout(resolve))
  expect(agent.state.status).toBe('running')
  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  expect(await agent.history(id)).toMatchObject([
    { type: 'user', text: 'Hi' },
    { type: 'user', text: 'Use spruce', steer: true },
    { type: 'turn-end' }
  ])
  agent.close()
})
it('refuses a steer once the turn is stopping or over, without sending it', async () => {
  const agent = setup()
  await agent.send(turn)
  const steer = (): Promise<void> => agent.steer({ ...turn, text: 'Use basalt', steer: 'steer-1' })
  const sent = stub.request.mock.calls.length
  await agent.interrupt()
  await expect(steer()).rejects.toThrow('No turn is running.')
  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  await expect(steer()).rejects.toThrow('No turn is running.')
  expect(stub.request).toHaveBeenCalledTimes(sent)
  agent.close()
})
it('leaves the running turn on its model and starts the next one with the new pick', async () => {
  const agent = setup()
  await agent.send(turn)
  stub.request.mockClear()
  await agent.configure('other', null)
  expect(stub.request).not.toHaveBeenCalled()
  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  await agent.send({ ...turn, model: 'other', resume: { provider: turn.provider, id } })
  expect(stub.request).toHaveBeenCalledWith('session/set_model', {
    sessionId: id,
    modelId: 'other'
  })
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

describe('parseAcpUpdate', () => {
  it('accepts valid ACP update payloads without allocating', () => {
    const chunk = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'hello' }
    }
    expect(parseAcpUpdate(chunk)).toBe(chunk)

    const toolCall = {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read',
      status: null,
      rawInput: { path: 'a.py' },
      extraField: 123
    }
    expect(parseAcpUpdate(toolCall)).toBe(toolCall)

    const nullableFields = {
      sessionUpdate: 'thought_chunk',
      toolCallId: null,
      title: null,
      status: null
    }
    expect(parseAcpUpdate(nullableFields)).toBe(nullableFields)

    const nullProto = Object.assign(Object.create(null), {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-2',
      status: 'completed'
    })
    expect(parseAcpUpdate(nullProto)).toBe(nullProto)
  })

  it('rejects non-object payloads and invalid field types', () => {
    for (const raw of [undefined, null, 42, 'chunk', true, [], new Date()])
      expect(() => parseAcpUpdate(raw)).toThrow(/session\/update payload/)

    for (const bad of [{}, { sessionUpdate: null }, { sessionUpdate: 123 }, { sessionUpdate: {} }])
      expect(() => parseAcpUpdate(bad)).toThrow(/"sessionUpdate"/)

    for (const badId of [123, true, {}, []])
      expect(() => parseAcpUpdate({ sessionUpdate: 'tool_call', toolCallId: badId })).toThrow(
        /"toolCallId"/
      )

    for (const badTitle of [123, false, {}, []])
      expect(() => parseAcpUpdate({ sessionUpdate: 'tool_call', title: badTitle })).toThrow(
        /"title"/
      )

    for (const badStatus of [123, true, {}, []])
      expect(() =>
        parseAcpUpdate({ sessionUpdate: 'tool_call_update', status: badStatus })
      ).toThrow(/"status"/)
  })
})

it('emits tool results across content arrays, rawOutput, and failed statuses while ignoring other sessions', async () => {
  const agent = setup()
  await agent.send(turn)

  // Unrelated notifications and updates for another session should be ignored cleanly.
  stub.receive({ method: 'session/other', params: { sessionId: id, update: null } })
  stub.receive({ method: 'session/update', params: { sessionId: 'other-session', update: null } })

  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: null, rawInput: { a: 1 } }
    }
  })
  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        status: 'completed',
        content: [{ content: { text: 'line 1' } }, { content: { text: 'line 2' } }]
      }
    }
  })
  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't2',
        status: 'completed',
        rawOutput: 'raw text'
      }
    }
  })
  stub.receive({
    method: 'session/update',
    params: {
      sessionId: id,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 't3', status: 'failed' }
    }
  })

  stub.complete()
  await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  const emitted = stub.emit.mock.calls
    .filter(([ch]) => ch === 'agent:msg')
    .map(([, msg]) => msg as AgentMsg)
  expect(emitted).toContainEqual({
    type: 'tool',
    id: 't1',
    name: 'Antigravity',
    parent: null,
    input: { a: 1 }
  })
  expect(emitted).toContainEqual({
    type: 'tool-result',
    id: 't1',
    text: 'line 1\nline 2',
    error: false
  })
  expect(emitted).toContainEqual({
    type: 'tool-result',
    id: 't2',
    text: 'raw text',
    error: false
  })
  expect(emitted).toContainEqual({
    type: 'tool-result',
    id: 't3',
    text: 'failed',
    error: true
  })
  agent.close()
})

it.each([
  ['missing update', undefined],
  ['null update', null],
  ['non-string sessionUpdate', { sessionUpdate: 42 }],
  ['non-string toolCallId', { sessionUpdate: 'tool_call', toolCallId: 99 }]
])('fails the active turn cleanly on malformed ACP session/update (%s)', async (_label, bad) => {
  const agent = setup()
  await agent.send(turn)

  stub.receive({
    method: 'session/update',
    params: { sessionId: id, update: bad }
  })

  await vi.waitFor(() => expect(agent.state.status).toBe('off'))
  expect(agent.state.error).toMatch(/ACP session\/update/)
  expect(stub.close).toHaveBeenCalled()
  const turnEnd = stub.emit.mock.calls
    .filter(([ch]) => ch === 'agent:msg')
    .map(([, msg]) => msg as AgentMsg)
    .find((m) => m.type === 'turn-end')
  expect(turnEnd).toMatchObject({ type: 'turn-end', error: true })
})
