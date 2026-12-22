import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseRpcEnvelope, StdioRpc, type RpcMessage } from './codex-rpc'

type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
}

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  killTree: vi.fn()
}))

vi.mock('child_process', () => ({
  spawn: mocks.spawn
}))
vi.mock('../app/process', () => ({
  killTree: mocks.killTree
}))

function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

const rpcs: StdioRpc[] = []

function setupRpc(acp = false): {
  child: FakeChild
  rpc: StdioRpc
  received: RpcMessage[]
  errors: Error[]
  written: () => string[]
  pushLine: (line: string) => void
} {
  const child = createFakeChild()
  mocks.spawn.mockReturnValueOnce(child)
  const received: RpcMessage[] = []
  const errors: Error[] = []
  let out = ''
  child.stdin.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8')
  })
  const rpc = new StdioRpc(
    'fixture-bin',
    ['--stdio'],
    { cwd: '.', env: {} },
    (m) => received.push(m),
    (e) => errors.push(e),
    acp
  )
  rpcs.push(rpc)
  return {
    child,
    rpc,
    received,
    errors,
    written: () => out.split('\n').filter(Boolean),
    pushLine: (line: string) => {
      child.stdout.write(line + '\n')
    }
  }
}

afterEach(() => {
  for (const rpc of rpcs.splice(0)) rpc.close()
  vi.clearAllMocks()
})

describe('parseRpcEnvelope', () => {
  it('accepts valid notifications, requests, responses, and error frames without allocating', () => {
    const notification = {
      jsonrpc: '2.0',
      method: 'item/agentMessage/delta',
      params: { itemId: 'msg-1', delta: 'hello' }
    }
    expect(parseRpcEnvelope(notification)).toBe(notification)

    const bareNotification = { method: 'initialized' }
    expect(parseRpcEnvelope(bareNotification)).toBe(bareNotification)

    const serverRequestNum = { id: 7, method: 'item/tool/call', params: { tool: 'status' } }
    expect(parseRpcEnvelope(serverRequestNum)).toBe(serverRequestNum)

    const serverRequestStr = { id: 'req-1', method: 'session/request_permission', params: {} }
    expect(parseRpcEnvelope(serverRequestStr)).toBe(serverRequestStr)

    const successResponse = { id: 0, result: { ok: true } }
    expect(parseRpcEnvelope(successResponse)).toBe(successResponse)

    const nullResultResponse = { id: 1, result: null }
    expect(parseRpcEnvelope(nullResultResponse)).toBe(nullResultResponse)

    const errorResponse = {
      id: 2,
      error: { code: -32601, message: 'Method not found', data: { extra: true } }
    }
    expect(parseRpcEnvelope(errorResponse)).toBe(errorResponse)

    const empty = {}
    expect(parseRpcEnvelope(empty)).toBe(empty)

    const nullProto = Object.assign(Object.create(null), {
      method: 'ping',
      params: Object.assign(Object.create(null), { ok: true })
    })
    expect(parseRpcEnvelope(nullProto)).toBe(nullProto)
  })

  it('rejects non-object JSON primitives and non-plain objects', () => {
    for (const raw of [null, undefined, 42, 'hello', true, false, [], new Date()])
      expect(() => parseRpcEnvelope(raw)).toThrow(/JSON-RPC frame/)
  })

  it('rejects invalid id, method, params, and error field types', () => {
    for (const badId of [null, true, {}, [], Number.NaN, Infinity, -Infinity])
      expect(() => parseRpcEnvelope({ id: badId })).toThrow(/"id"/)

    for (const badMethod of [null, 123, true, {}, []])
      expect(() => parseRpcEnvelope({ method: badMethod })).toThrow(/"method"/)

    for (const badParams of [null, [], 'params', 123, true, new Date()])
      expect(() => parseRpcEnvelope({ method: 'x', params: badParams })).toThrow(/"params"/)

    for (const badError of [
      null,
      'boom',
      123,
      [],
      {},
      { code: -1 },
      { message: 123 },
      { message: null },
      new Date()
    ])
      expect(() => parseRpcEnvelope({ id: 1, error: badError })).toThrow(/"error"/)
  })
})

describe('StdioRpc', () => {
  it('dispatches notifications, server requests, success responses, and error responses', async () => {
    const t = setupRpc(false)
    const p1 = t.rpc.request<{ value: number }>('alpha', { a: 1 })
    const p2 = t.rpc.request<unknown>('beta', {})
    const p3 = t.rpc.request<unknown>('gamma', {})

    t.pushLine(JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: 'hi' } }))
    t.pushLine(JSON.stringify({ method: 'ping' }))
    t.pushLine(
      JSON.stringify({ id: 'srv-1', method: 'item/tool/call', params: { tool: 'status' } })
    )
    t.pushLine(JSON.stringify({ id: 999, result: 'unmatched' }))
    t.pushLine(JSON.stringify({ id: 'str-only', result: 'ignored' }))
    t.pushLine(JSON.stringify({ id: 1, result: { value: 42 } }))
    t.pushLine(JSON.stringify({ id: 2, result: null }))
    t.pushLine(JSON.stringify({ id: 3, error: { code: -32000, message: 'rpc failed' } }))

    await expect(p1).resolves.toEqual({ value: 42 })
    await expect(p2).resolves.toBeNull()
    await expect(p3).rejects.toThrow('rpc failed')
    expect(t.received).toEqual([
      { method: 'item/agentMessage/delta', params: { delta: 'hi' }, id: undefined },
      { method: 'ping', params: {}, id: undefined },
      { method: 'item/tool/call', params: { tool: 'status' }, id: 'srv-1' }
    ])
    expect(t.errors).toEqual([])
  })

  it('adds jsonrpc 2.0 marker in ACP mode and labels invalid frame errors as Antigravity', async () => {
    const t = setupRpc(true)
    const pending = t.rpc.request('initialize', { protocolVersion: 1 })
    await vi.waitFor(() => expect(t.written()).toHaveLength(1))
    expect(JSON.parse(t.written()[0])).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1 }
    })

    t.pushLine('{"method":123}')
    await expect(pending).rejects.toThrow(/Invalid Antigravity message:.*"method"/)
    expect(t.errors).toHaveLength(1)
    expect(t.errors[0].message).toMatch(/Invalid Antigravity message:/)
    expect(mocks.killTree).toHaveBeenCalledWith(t.child)
  })

  it.each([
    ['malformed JSON', '{not json'],
    ['JSON null primitive', 'null'],
    ['JSON number primitive', '42'],
    ['JSON string primitive', '"hello"'],
    ['JSON array', '[1,2,3]'],
    ['null id', JSON.stringify({ id: null, result: {} })],
    ['non-string method', JSON.stringify({ method: 42 })],
    ['array params', JSON.stringify({ method: 'm', params: [] })],
    ['error missing message', JSON.stringify({ id: 1, error: { code: -1 } })]
  ])('fails cleanly and ignores trailing frames on %s', async (_label, line) => {
    const t = setupRpc(false)
    const pending = t.rpc.request('turn/start', {})
    t.pushLine(line)
    t.pushLine(JSON.stringify({ method: 'should/be/ignored', params: {} }))

    await expect(pending).rejects.toThrow(/Invalid Codex app-server message:/)
    expect(t.errors).toHaveLength(1)
    expect(t.errors[0].message).toMatch(/Invalid Codex app-server message:/)
    expect(t.received).toEqual([])
  })
})
