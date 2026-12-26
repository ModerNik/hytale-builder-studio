import { request } from 'http'
import type { AddressInfo } from 'net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewQueue } from '../workspace/review'
import { startMcp } from './mcp'

describe('companion MCP server', () => {
  let closeServer: (() => Promise<void>) | null = null

  afterEach(async () => {
    if (closeServer) {
      await closeServer()
      closeServer = null
    }
  })

  it('aborts pending request_review when the HTTP client disconnects', async () => {
    const queue = new ReviewQueue(vi.fn())
    const server = startMcp(
      {
        show: vi.fn(),
        sheet: vi.fn(),
        status: () => ({}),
        versions: async () => ['builds/tower/out/v1.prefab.json'],
        ask: (req, signal) => queue.ask(req, signal),
        logRound: vi.fn(),
        build: {} as never
      },
      () => 'guide',
      0
    )
    closeServer = () =>
      new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
    await new Promise<void>((done) => server.once('listening', done))
    const { port } = server.address() as AddressInfo

    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'request_review',
        arguments: {
          build: 'tower',
          question: 'Pick one?',
          variants: ['v1']
        },
        _meta: { progressToken: 'tok-1' }
      }
    })

    const req = request({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(body)
      }
    })
    req.on('error', () => {
      // expected when destroying the client socket mid-request
    })
    req.write(body)
    req.end()

    await vi.waitFor(() => expect(queue.list()).toHaveLength(1), { timeout: 5000 })
    req.destroy()
    await vi.waitFor(() => expect(queue.list()).toHaveLength(0), { timeout: 5000 })
  })
})
