import { request } from 'http'
import type { AddressInfo } from 'net'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewRequest, ReviewRound, SavedRound } from '@shared/api'
import type { IpcContext } from '../index'
import { handlers, startMcp, type McpDeps } from '../agent/mcp'
import { createBuildDeltaEvent } from '../workspace/projects'
import { ReviewQueue, statusBlock } from '../workspace/review'
import { createReplayHarness } from '../testing/test-agent-resources'
import { ReviewService, assertRoundHeading, resolveReviewVariants } from './review-service'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, arg: unknown) => Promise<unknown>>(),
  workspace: ''
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, arg: unknown) => Promise<unknown>) => {
      mocks.handlers.set(channel, fn)
    }
  },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') }
}))

vi.mock('../app/settings', () => ({
  getSettings: () => ({ workspace: mocks.workspace }),
  resolved: () => ({ workspace: mocks.workspace, prefabs: '', git: '' }),
  projectSettings: () => ({ workspace: mocks.workspace, patchline: 'release' })
}))

import { createHandle } from '../ipc/guard'
import { registerReview } from '../ipc/review'

const INITIAL_DESIGN = `# Tower

## Status
- Current version: draft v1.
- Next step: pick roof option.

## Process log
`

function makeRound(build = 'tower', question = 'Pick roof?'): ReviewRound {
  return {
    round: 1,
    build,
    date: '2026-12-22',
    question,
    files: [
      {
        name: 'v1_base',
        path: `builds/${build}/out/v1_base.prefab.json`,
        paste: [0, 64, 0],
        sheet: null
      },
      {
        name: 'v2_roof',
        path: `builds/${build}/out/v2_roof.lpf`,
        paste: [0, 64, 0],
        sheet: `builds/${build}/out/v2_roof_3d/sheet.png`
      }
    ],
    pick: 'v2_roof',
    approved: ['roof'],
    notes: 'Keep steep eaves.',
    pins: [
      {
        n: 1,
        file: 'v2_roof',
        block: [2, 5, 2],
        state: 'Wood_Oak_Planks',
        view: 'iso_se',
        text: 'Clean overhang'
      }
    ]
  }
}

function postMcp(
  port: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': Buffer.byteLength(payload),
          ...headers
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

function parseMcpToolText(rawBody: string): string {
  const dataLines = rawBody
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean)
  const jsonPayload = dataLines.length > 0 ? dataLines[dataLines.length - 1] : rawBody
  const parsed = JSON.parse(jsonPayload) as {
    result?: { content?: { type: string; text: string }[] }
    error?: { message: string }
  }
  if (parsed.error) throw new Error(parsed.error.message)
  return parsed.result?.content?.[0]?.text ?? ''
}

describe('ReviewService shared application service', () => {
  let root = ''
  let outsideRoot = ''
  let closeServer: (() => Promise<void>) | null = null
  const mainSender = { id: 1 }
  const broadcast = vi.fn()
  const openedRequests: ReviewRequest[] = []
  const closedIds: string[] = []
  let workspaceBusy = false
  let viewerBlocked = false
  let browseBlocked = false
  let service!: ReviewService
  let toolDeps!: McpDeps

  const invoke = (channel: string, arg?: unknown, sender: unknown = mainSender): Promise<unknown> =>
    mocks.handlers.get(channel)!({ sender }, arg)

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    openedRequests.length = 0
    closedIds.length = 0
    workspaceBusy = false
    viewerBlocked = false
    browseBlocked = false

    root = mkdtempSync(join(tmpdir(), 'hytale-review-svc-'))
    outsideRoot = mkdtempSync(join(tmpdir(), 'hytale-review-svc-out-'))
    mocks.workspace = root

    for (const build of ['tower', '_examples/keep']) {
      const dir = join(root, 'builds', ...build.split('/'))
      mkdirSync(join(dir, 'out', 'v2_roof_3d'), { recursive: true })
      writeFileSync(join(dir, 'DESIGN.md'), INITIAL_DESIGN)
      writeFileSync(join(dir, 'out', 'v1_base.prefab.json'), '{}')
      writeFileSync(join(dir, 'out', 'v2_roof.lpf'), 'lpf')
      writeFileSync(join(dir, 'out', 'v2_roof_3d', 'sheet.png'), 'png')
    }

    const queue = new ReviewQueue(
      (req) => openedRequests.push(req),
      (id) => closedIds.push(id)
    )
    service = new ReviewService({
      workspace: () => mocks.workspace,
      queue,
      onBuildChanged: async (repo, build, areas) => {
        broadcast('builds:changed', await createBuildDeltaEvent(repo, build, areas))
      }
    })

    const workspaceReady = (): void => {
      if (workspaceBusy) throw new Error('Wait for the workspace operation to finish')
    }
    const requireFeature = async (feature: string): Promise<void> => {
      if (feature === 'viewer' && viewerBlocked) throw new Error('Select a render pack')
      if (feature === 'browse' && browseBlocked) throw new Error('Choose a writable workspace')
    }

    const ctx = {
      state: { win: { webContents: mainSender }, preparing: false, workspaceBusy: false },
      broadcast,
      jobs: { list: () => [] },
      reviews: queue,
      reviewService: service,
      idle: vi.fn(),
      servicesIdle: vi.fn(),
      workspaceReady,
      runtime: { state: { busy: false } },
      availability: {
        requireFor: (_scoped: unknown, feature: string) => requireFeature(feature)
      }
    } as unknown as IpcContext

    registerReview(ctx, createHandle(ctx))

    toolDeps = {
      show: vi.fn(),
      sheet: vi.fn(),
      status: () => ({ reviews: service.pendingReviews() }),
      versions: async (build) => {
        workspaceReady()
        await requireFeature('browse')
        workspaceReady()
        return service.listVersions(build)
      },
      ask: (req, signal) => {
        workspaceReady()
        return requireFeature('viewer').then(() => {
          workspaceReady()
          return service.askReview(req, signal)
        })
      },
      requestReview: async (req, signal) => {
        workspaceReady()
        await requireFeature('viewer')
        workspaceReady()
        return service.requestReview(req, signal)
      },
      logRound: async (build, markdown) => {
        workspaceReady()
        await requireFeature('browse')
        workspaceReady()
        await service.logRound({ build, markdown })
      }
    }
  })

  afterEach(async () => {
    if (closeServer) {
      await closeServer()
      closeServer = null
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(outsideRoot, { recursive: true, force: true })
  })

  it('produces equivalent review outcomes across direct service, IPC, internal agent tools, and companion MCP HTTP (including .prefab.json and .lpf)', async () => {
    // 1. Direct ReviewService save (resolves both .prefab.json and .lpf stems)
    const directPending = service.requestReview({
      build: 'tower',
      question: 'Direct review?',
      variants: ['v1_base', 'v2_roof'],
      parts: ['roof']
    })
    await vi.waitFor(() => expect(service.pendingReviews()).toHaveLength(1))
    const directReqId = service.pendingReviews()[0].id!
    expect(service.pendingReviews()[0].variants).toEqual([
      'builds/tower/out/v1_base.prefab.json',
      'builds/tower/out/v2_roof.lpf'
    ])
    const directSaved = await service.saveRound({
      round: makeRound('tower', 'Direct review?'),
      requestId: directReqId
    })
    expect(await directPending).toEqual(directSaved)
    expect(directSaved.round.round).toBe(1)
    expect(directSaved.path).toBe('builds/tower/review/round_1.json')

    // 2. Internal agent tool (`handlers(toolDeps)`: Claude embedded MCP / Codex dynamic tools) -> answered via IPC `review:save`
    const h = handlers(toolDeps)
    const agentReviewPromise = h.request_review({
      build: 'tower',
      question: 'Agent review?',
      variants: ['v1_base', 'builds/tower/out/v2_roof.lpf'],
      parts: ['roof']
    })
    await vi.waitFor(() => expect(service.pendingReviews()).toHaveLength(1))
    const pendingViaIpc = (await invoke('review:pending')) as ReviewRequest[]
    expect(pendingViaIpc).toHaveLength(1)
    const ipcSaved = (await invoke('review:save', {
      round: makeRound('tower', 'Agent review?'),
      requestId: pendingViaIpc[0].id
    })) as SavedRound
    expect(ipcSaved.round.round).toBe(2)
    expect(ipcSaved.path).toBe('builds/tower/review/round_2.json')
    const agentResult = await agentReviewPromise
    expect(JSON.parse(agentResult.content[0].text)).toEqual({
      path: ipcSaved.path,
      round: ipcSaved.round
    })

    // 3. Companion MCP HTTP server (`startMcp`) -> answered via IPC `review:save`
    const server = startMcp(toolDeps, () => 'guide', 0)
    closeServer = () =>
      new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
    await new Promise<void>((done) => server.once('listening', done))
    const { port } = server.address() as AddressInfo

    const mcpReviewPromise = postMcp(port, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'request_review',
        arguments: {
          build: 'tower',
          question: 'MCP HTTP review?',
          variants: ['v2_roof']
        }
      }
    })
    await vi.waitFor(() => expect(service.pendingReviews()).toHaveLength(1), { timeout: 5000 })
    const mcpReqId = service.pendingReviews()[0].id!
    const mcpIpcSaved = (await invoke('review:save', {
      round: makeRound('tower', 'MCP HTTP review?'),
      requestId: mcpReqId
    })) as SavedRound
    const mcpHttpRes = await mcpReviewPromise
    expect(mcpHttpRes.status).toBe(200)
    expect(JSON.parse(parseMcpToolText(mcpHttpRes.body))).toEqual({
      path: mcpIpcSaved.path,
      round: mcpIpcSaved.round
    })

    // Verify all 3 rounds match across direct service, IPC `review:list`, disk JSON, and DESIGN.md
    const viaService = await service.listRounds('tower')
    const viaIpc = (await invoke('review:list', 'tower')) as ReviewRound[]
    expect(viaIpc).toEqual(viaService)
    expect(viaService.map((r) => [r.round, r.question])).toEqual([
      [1, 'Direct review?'],
      [2, 'Agent review?'],
      [3, 'MCP HTTP review?']
    ])
    const designMd = await service.readDesign('tower')
    expect(await invoke('design:read', 'tower')).toBe(designMd)
    expect(statusBlock(designMd).trimEnd()).toBe(statusBlock(INITIAL_DESIGN).trimEnd())
    expect(designMd).toContain('### Round 1: Direct review?')
    expect(designMd).toContain('### Round 2: Agent review?')
    expect(designMd).toContain('### Round 3: MCP HTTP review?')
    expect(closedIds).toEqual([directReqId, pendingViaIpc[0].id, mcpReqId])
  })

  it('produces equivalent DESIGN.md updates and builds:changed deltas for internal agent log_round, IPC design:write, and IPC ship:results', async () => {
    const h = handlers(toolDeps)
    broadcast.mockClear()

    const logRes = await h.log_round({
      build: 'tower',
      markdown: '### Round 1: Proportions pass (2026-12-22)\n- Raised eaves by 2 blocks.'
    })
    expect(logRes.content[0].text).toBe('appended to builds/tower/DESIGN.md')
    expect(broadcast).toHaveBeenCalledWith(
      'builds:changed',
      expect.objectContaining({
        kind: 'delta',
        changes: [expect.objectContaining({ build: 'tower', areas: ['summary', 'design'] })]
      })
    )

    broadcast.mockClear()
    await invoke('ship:results', {
      build: 'tower',
      title: 'Shipped v2_roof (2026-12-22)',
      rows: [
        ['Blocks', '1240'],
        ['Lint', '0 issues']
      ]
    })
    expect(broadcast).toHaveBeenCalledWith(
      'builds:changed',
      expect.objectContaining({
        kind: 'delta',
        changes: [expect.objectContaining({ build: 'tower', areas: ['summary', 'design'] })]
      })
    )

    const current = (await invoke('design:read', 'tower')) as string
    const edited = current + '\n## Notes\n- Ready to ship.\n'
    broadcast.mockClear()
    await invoke('design:write', { build: 'tower', base: current, md: edited })
    expect(await service.readDesign('tower')).toBe(edited)
    expect(statusBlock(edited).trimEnd()).toBe(statusBlock(INITIAL_DESIGN).trimEnd())
    expect(broadcast).toHaveBeenCalledWith(
      'builds:changed',
      expect.objectContaining({
        kind: 'delta',
        changes: [expect.objectContaining({ build: 'tower', areas: ['summary', 'design'] })]
      })
    )
  })

  it('serializes concurrent saveRound, logRound, and appendResults calls without lost updates or duplicate round numbers', async () => {
    const [savedA, logged, results, savedB] = await Promise.all([
      service.saveRound({ round: makeRound('tower', 'Concurrent A'), requestId: null }),
      service.logRound({ build: 'tower', markdown: '### Agent note\n- Checked lighting.' }),
      service.appendResults({
        build: 'tower',
        title: 'Shipped v2_roof (2026-12-22)',
        rows: [['Export', 'OK']]
      }),
      service.saveRound({ round: makeRound('tower', 'Concurrent B'), requestId: null })
    ])

    expect([savedA.round.round, savedB.round.round]).toEqual([1, 2])
    expect(logged.path).toBe('builds/tower/DESIGN.md')
    expect(results.path).toBe('builds/tower/DESIGN.md')
    expect((await service.listRounds('tower')).map((r) => r.round)).toEqual([1, 2])

    const md = readFileSync(join(root, 'builds', 'tower', 'DESIGN.md'), 'utf8')
    expect(md).toContain('### Round 1: Concurrent A')
    expect(md).toContain('### Agent note')
    expect(md).toContain('### Shipped v2_roof (2026-12-22)')
    expect(md).toContain('### Round 2: Concurrent B')
    expect(statusBlock(md).trimEnd()).toBe(statusBlock(INITIAL_DESIGN).trimEnd())
  })

  it('keeps transport permissions explicit while enforcing shared domain invariants across every entry point', async () => {
    // 1. IPC transport permission: unknown sender rejected before touching service
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null }, { id: 999 })
    ).rejects.toThrow('unknown sender')

    // 2. MCP HTTP transport permission: browser Origin header rejected with 403
    const server = startMcp(toolDeps, () => 'guide', 0)
    closeServer = () =>
      new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
    await new Promise<void>((done) => server.once('listening', done))
    const { port } = server.address() as AddressInfo
    const forbidden = await postMcp(
      port,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'status', arguments: {} } },
      { Origin: 'https://evil.example' }
    )
    expect(forbidden.status).toBe(403)

    // 3. Agent/MCP transport availability check: viewer blocked before enqueueing review
    viewerBlocked = true
    const h = handlers(toolDeps)
    await expect(
      h.request_review({ build: 'tower', question: 'Blocked?', variants: ['v1_base'] })
    ).rejects.toThrow('render pack')
    expect(service.pendingReviews()).toEqual([])
    viewerBlocked = false

    // 4. Shared domain validation: missing variant, bad heading, Status block mutation, symlink escape
    await expect(
      h.request_review({ build: 'tower', question: 'Missing?', variants: ['nope'] })
    ).rejects.toThrow('not in builds/tower/out')
    await expect(
      service.requestReview({ build: 'tower', question: 'Missing?', variants: ['nope'] })
    ).rejects.toThrow('not in builds/tower/out')

    expect(() => assertRoundHeading('not a heading')).toThrow('### ')
    await expect(service.logRound({ build: 'tower', markdown: 'no heading' })).rejects.toThrow(
      '### '
    )
    await expect(
      service.logRound({ build: 'tower', markdown: '### Round 9\n\n## Status\n- hijacked' })
    ).rejects.toThrow('Status')

    const current = await service.readDesign('tower')
    await expect(
      service.writeDesign({
        build: 'tower',
        base: current,
        md: current.replace('draft v1', 'edited')
      })
    ).rejects.toThrow('Status')

    const escapedDir = join(root, 'builds', 'tower', 'out', 'escaped_3d')
    symlinkSync(outsideRoot, escapedDir, process.platform === 'win32' ? 'junction' : 'dir')
    const escapedRound = makeRound('tower')
    escapedRound.files[1].sheet = 'builds/tower/out/escaped_3d/sheet.png'
    await expect(service.saveRound({ round: escapedRound, requestId: null })).rejects.toThrow(
      'escapes the workspace through a link'
    )
    expect(existsSync(join(root, 'builds', 'tower', 'review', 'round_1.json'))).toBe(false)

    expect(
      resolveReviewVariants(
        'tower',
        ['v1_base', 'v2_roof'],
        ['builds/tower/out/v1_base.prefab.json', 'builds/tower/out/v2_roof.lpf']
      )
    ).toEqual(['builds/tower/out/v1_base.prefab.json', 'builds/tower/out/v2_roof.lpf'])
  })

  it('resolves pending MCP HTTP request_review as declined when canceled via IPC', async () => {
    const server = startMcp(toolDeps, () => 'guide', 0)
    closeServer = () =>
      new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
    await new Promise<void>((done) => server.once('listening', done))
    const { port } = server.address() as AddressInfo

    const pendingRes = postMcp(port, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'request_review',
        arguments: { build: 'tower', question: 'Decline?', variants: ['v1_base'] }
      }
    })
    await vi.waitFor(() => expect(service.pendingReviews()).toHaveLength(1), { timeout: 5000 })
    await invoke('review:cancel', service.pendingReviews()[0].id!)
    const declinedRes = await pendingRes
    expect(parseMcpToolText(declinedRes.body)).toBe('declined')
  })

  it('wires the replay test harness to the real ReviewService', async () => {
    const harnessRoot = mkdtempSync(join(tmpdir(), 'hytale-replay-svc-'))
    const harness = createReplayHarness(harnessRoot, { withPrefab: true })
    try {
      expect(await harness.reviewService.listVersions('tower')).toEqual([
        'builds/tower/out/initial.prefab.json'
      ])
      await harness.reviewService.logRound({
        build: 'tower',
        markdown: '### Round 1: Harness check\n- Verified via ReviewService.'
      })
      expect(await harness.reviewService.readDesign('tower')).toContain(
        '### Round 1: Harness check'
      )
    } finally {
      harness.dispose()
      rmSync(harnessRoot, { recursive: true, force: true })
    }
  })
})
