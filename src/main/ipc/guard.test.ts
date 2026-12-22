import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { z } from 'zod'
import {
  ReviewSaveContract,
  defineIpcContract,
  type Feature,
  type ReviewSaveRequest,
  type SavedRound
} from '@shared/api'
import type { IpcContext } from '../index'
import { ReviewService } from '../services/review-service'
import { createBuildDeltaEvent } from '../workspace/projects'
import { ReviewQueue } from '../workspace/review'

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

import { createHandle, enforceContractPaths } from './guard'
import { registerReview } from './review'

function makeRound(build = 'tower'): ReviewSaveRequest['round'] {
  return {
    round: 1,
    build,
    date: '2026-12-22',
    question: 'Does v2 improve the silhouette?',
    files: [
      {
        name: 'v1_base',
        path: `builds/${build}/out/v1_base.prefab.json`,
        paste: [0, 64, 0],
        sheet: null
      },
      {
        name: 'v2_roof',
        path: `builds/${build}/out/v2_roof.prefab.json`,
        paste: [0, 64, 0],
        sheet: `builds/${build}/out/v2_roof_3d/sheet.png`
      }
    ],
    pick: 'v2_roof',
    approved: ['roof'],
    notes: 'Keep oak overhang.',
    pins: [
      {
        n: 1,
        file: 'v2_roof',
        sheet: `builds/${build}/out/v2_roof_3d/sheet.png`,
        px: [64, 32],
        text: 'Good trim'
      }
    ]
  }
}

describe('contract-driven IPC guard (pilot: review:save)', () => {
  let root = ''
  let outsideRoot = ''
  const mainSender = { id: 1 }
  const broadcast = vi.fn()
  const servicesIdle = vi.fn()
  const workspaceReady = vi.fn()
  const requireFor = vi.fn(async () => {})
  let state: { win: { webContents: unknown } | null; preparing: boolean; workspaceBusy: boolean }
  let runtime: { state: { busy: boolean } }
  let reviews: ReviewQueue
  let ctx: IpcContext

  const invoke = (channel: string, arg: unknown, sender: unknown = mainSender): Promise<unknown> =>
    mocks.handlers.get(channel)!({ sender }, arg)

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    root = mkdtempSync(join(tmpdir(), 'studio-ipc-contract-'))
    outsideRoot = mkdtempSync(join(tmpdir(), 'studio-ipc-outside-'))
    mocks.workspace = root

    mkdirSync(join(root, 'builds', 'tower', 'out', 'v2_roof_3d'), { recursive: true })
    writeFileSync(
      join(root, 'builds', 'tower', 'DESIGN.md'),
      '# Tower\n\n## Status\n- Current version: draft.\n\n## Process log\n'
    )
    mkdirSync(join(root, 'builds', '_examples', 'keep', 'out', 'v2_roof_3d'), { recursive: true })
    writeFileSync(
      join(root, 'builds', '_examples', 'keep', 'DESIGN.md'),
      '# Keep\n\n## Status\n- Current version: draft.\n'
    )

    state = {
      win: { webContents: mainSender },
      preparing: false,
      workspaceBusy: false
    }
    runtime = { state: { busy: false } }
    reviews = new ReviewQueue(vi.fn(), vi.fn())
    const reviewService = new ReviewService({
      workspace: () => mocks.workspace,
      queue: reviews,
      onBuildChanged: async (repo, build, areas) => {
        broadcast('builds:changed', await createBuildDeltaEvent(repo, build, areas))
      }
    })
    workspaceReady.mockImplementation(() => {
      if (state.workspaceBusy) {
        throw new Error('Wait for the workspace operation to finish, or cancel the import')
      }
    })
    requireFor.mockResolvedValue(undefined)

    ctx = {
      state,
      broadcast,
      jobs: { list: () => [] },
      reviews,
      reviewService,
      idle: vi.fn(),
      servicesIdle,
      workspaceReady,
      runtime,
      availability: { requireFor }
    } as unknown as IpcContext

    const handle = createHandle(ctx)
    registerReview(ctx, handle)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outsideRoot, { recursive: true, force: true })
  })

  it('handles valid review:save calls, resolves pending requests, updates DESIGN.md, and validates response', async () => {
    let askedId = ''
    const notified = new ReviewQueue((req) => {
      askedId = req.id ?? ''
    }, vi.fn())
    const notifiedService = new ReviewService({
      workspace: () => mocks.workspace,
      queue: notified,
      onBuildChanged: async (repo, build, areas) => {
        broadcast('builds:changed', await createBuildDeltaEvent(repo, build, areas))
      }
    })
    ctx = { ...ctx, reviews: notified, reviewService: notifiedService } as unknown as IpcContext
    mocks.handlers.clear()
    registerReview(ctx, createHandle(ctx))

    const pendingPromise = notified.ask({
      build: 'tower',
      question: 'Does v2 improve the silhouette?',
      variants: ['builds/tower/out/v2_roof.prefab.json'],
      parts: []
    })

    const saved = (await invoke('review:save', {
      round: makeRound('tower'),
      requestId: askedId
    })) as SavedRound

    expect(saved.round.round).toBe(1)
    expect(saved.path).toBe('builds/tower/review/round_1.json')
    expect(existsSync(join(root, saved.path))).toBe(true)
    expect(await pendingPromise).toEqual(saved)
    expect(requireFor).toHaveBeenCalledWith(undefined, 'browse')
    expect(workspaceReady).toHaveBeenCalled()
    expect(broadcast).toHaveBeenCalledWith(
      'builds:changed',
      expect.objectContaining({
        kind: 'delta',
        changes: [
          expect.objectContaining({
            build: 'tower',
            areas: ['summary', 'design', 'review']
          })
        ]
      })
    )
    const designMd = readFileSync(join(root, 'builds', 'tower', 'DESIGN.md'), 'utf8')
    expect(designMd).toContain('## Status\n- Current version: draft.')
    expect(designMd).toContain('### Round 1: Does v2 improve the silhouette?')

    // Grouped build with null requestId succeeds too
    const groupedSaved = (await invoke('review:save', {
      round: makeRound('_examples/keep'),
      requestId: null
    })) as SavedRound
    expect(groupedSaved.path).toBe('builds/_examples/keep/review/round_1.json')
  })

  it('rejects malformed request data before availability checks or handler side effects', async () => {
    const malformedInputs: unknown[] = [
      undefined,
      null,
      {},
      { round: makeRound('tower'), requestId: '' },
      { round: { ...makeRound('tower'), files: [] }, requestId: null },
      { round: { ...makeRound('tower'), date: 'not-a-date' }, requestId: null },
      {
        round: {
          ...makeRound('tower'),
          files: [{ name: 'v1', path: 'builds/../secret.prefab.json', paste: null, sheet: null }]
        },
        requestId: null
      }
    ]

    for (const input of malformedInputs) {
      await expect(invoke('review:save', input)).rejects.toThrow()
    }
    expect(requireFor).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    expect(existsSync(join(root, 'builds', 'tower', 'review', 'round_1.json'))).toBe(false)
  })

  it('rejects malformed handler responses via the contract response schema', async () => {
    const handle = createHandle(ctx)
    handle.contract(ReviewSaveContract, async () => {
      // Simulate a buggy handler returning a path outside builds/
      return {
        round: makeRound('tower'),
        path: '../escape/round_1.json'
      }
    })

    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow()
  })

  it('denies unknown senders and calls without an active main window before parsing', async () => {
    await expect(invoke('review:save', { not: 'even-valid' }, { id: 999 })).rejects.toThrow(
      'unknown sender'
    )
    expect(requireFor).not.toHaveBeenCalled()

    state.win = null
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow('unknown sender')
    expect(requireFor).not.toHaveBeenCalled()
  })

  it('enforces workspace-busy, availability, and post-await TOCTOU checks', async () => {
    state.workspaceBusy = true
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow('workspace operation')
    expect(requireFor).not.toHaveBeenCalled()

    state.workspaceBusy = false
    requireFor.mockRejectedValueOnce(new Error('Choose a writable workspace'))
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow('Choose a writable workspace')
    expect(broadcast).not.toHaveBeenCalled()

    // TOCTOU: workspace becomes busy while availability.requireFor is in flight
    requireFor.mockImplementationOnce(async () => {
      state.workspaceBusy = true
    })
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow('workspace operation')
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('enforces runtime-busy, workspace-busy allowlist, and servicesIdle policies on contracts', async () => {
    const handlerFn = vi.fn(async ({ value }: { value: string }) => ({ echoed: value }))
    const strictContract = defineIpcContract<
      'builds:rename',
      z.ZodObject<{ value: z.ZodString }>,
      z.ZodObject<{ echoed: z.ZodString }>,
      Feature
    >({
      channel: 'builds:rename',
      request: z.object({ value: z.string().min(1) }),
      response: z.object({ echoed: z.string() }),
      auth: {
        sender: 'main-window',
        feature: 'browse',
        requireWorkspace: true,
        allowDuringWorkspaceBusy: false,
        blockDuringRuntimeBusy: true,
        requireServicesIdle: true
      }
    })

    const allowBusyContract = defineIpcContract<
      'review:pending',
      z.ZodUndefined,
      z.ZodObject<{ ok: z.ZodBoolean }>,
      Feature
    >({
      channel: 'review:pending',
      request: z.undefined(),
      response: z.object({ ok: z.boolean() }),
      auth: {
        sender: 'main-window',
        feature: null,
        requireWorkspace: false,
        allowDuringWorkspaceBusy: true,
        blockDuringRuntimeBusy: false
      }
    })

    const handle = createHandle(ctx)
    handle.contract(strictContract, handlerFn)
    handle.contract(allowBusyContract, () => ({ ok: true }))

    // review:save has blockDuringRuntimeBusy: false -> still permitted during runtime install
    runtime.state.busy = true
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).resolves.toMatchObject({ path: 'builds/tower/review/round_1.json' })

    // strictContract has blockDuringRuntimeBusy: true -> blocked during runtime install
    await expect(invoke('builds:rename', { value: 'a' })).rejects.toThrow('runtime installation')
    expect(handlerFn).not.toHaveBeenCalled()

    // Also blocked during preparing
    runtime.state.busy = false
    state.preparing = true
    await expect(invoke('builds:rename', { value: 'a' })).rejects.toThrow('runtime installation')
    state.preparing = false

    // TOCTOU: runtime starts installing while availability check awaits
    requireFor.mockImplementationOnce(async () => {
      runtime.state.busy = true
    })
    await expect(invoke('builds:rename', { value: 'a' })).rejects.toThrow('runtime installation')
    expect(handlerFn).not.toHaveBeenCalled()
    runtime.state.busy = false

    // requireServicesIdle blocks when servicesIdle throws
    servicesIdle.mockImplementationOnce(() => {
      throw new Error('Close agent and variant sessions')
    })
    await expect(invoke('builds:rename', { value: 'a' })).rejects.toThrow('Close agent')
    expect(handlerFn).not.toHaveBeenCalled()

    // allowDuringWorkspaceBusy: true succeeds while workspaceBusy is active
    state.workspaceBusy = true
    await expect(invoke('review:pending', undefined)).resolves.toEqual({ ok: true })
  })

  it('enforces build existence, cross-build ownership, empty workspace, and symlink/junction escape checks', async () => {
    const spyHandler = vi.fn(async () => ({
      round: makeRound('tower'),
      path: 'builds/tower/review/round_1.json'
    }))
    const handle = createHandle(ctx)
    handle.contract(ReviewSaveContract, spyHandler)

    // Missing / traversal / archive build ids (with valid file paths) rejected by path guard before handler runs
    for (const badBuild of ['../outside', '_archive/old', 'ghost']) {
      await expect(
        invoke('review:save', {
          round: { ...makeRound('tower'), build: badBuild },
          requestId: null
        })
      ).rejects.toThrow(/no build/)
    }

    // Cross-build file path, file sheet, and pin sheet rejected before handler runs
    const badFilePath = makeRound('tower')
    badFilePath.files[0].path = 'builds/other/out/v1_base.prefab.json'
    await expect(invoke('review:save', { round: badFilePath, requestId: null })).rejects.toThrow(
      'is not in builds/tower/'
    )

    const badSheetPath = makeRound('tower')
    badSheetPath.files[1].sheet = 'builds/other/out/v2_roof_3d/sheet.png'
    await expect(invoke('review:save', { round: badSheetPath, requestId: null })).rejects.toThrow(
      'is not in builds/tower/'
    )

    const badPinSheet = makeRound('tower')
    badPinSheet.pins = [
      {
        n: 1,
        file: 'v2_roof',
        sheet: 'builds/other/out/v2_roof_3d/sheet.png',
        px: [10, 10],
        text: 'escape'
      }
    ]
    await expect(invoke('review:save', { round: badPinSheet, requestId: null })).rejects.toThrow(
      'is not in builds/tower/'
    )

    // Empty workspace rejected
    mocks.workspace = ''
    await expect(
      invoke('review:save', { round: makeRound('tower'), requestId: null })
    ).rejects.toThrow('Choose a writable workspace')
    mocks.workspace = root

    // Directory junction / symlink escaping workspace rejected before handler runs
    const escapedDir = join(root, 'builds', 'tower', 'out', 'escaped_3d')
    symlinkSync(outsideRoot, escapedDir, process.platform === 'win32' ? 'junction' : 'dir')
    const escapedRound = makeRound('tower')
    escapedRound.files[1].sheet = 'builds/tower/out/escaped_3d/sheet.png'
    await expect(invoke('review:save', { round: escapedRound, requestId: null })).rejects.toThrow(
      'escapes the workspace through a link'
    )

    expect(spyHandler).not.toHaveBeenCalled()

    // Direct enforceContractPaths check on valid input succeeds
    expect(() =>
      enforceContractPaths(root, ReviewSaveContract.auth.paths!, {
        round: makeRound('tower'),
        requestId: null
      })
    ).not.toThrow()
  })

  it('refuses legacy handle() registration for contracted channels', () => {
    const handle = createHandle(ctx)
    expect(() => handle('review:save', z.any(), () => null)).toThrow('governed by an IPC contract')
  })
})
