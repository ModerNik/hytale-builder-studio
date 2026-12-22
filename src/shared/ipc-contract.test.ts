import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  IPC_CONTRACTS,
  ReviewSaveContract,
  ReviewSaveRequestSchema,
  SavedRoundSchema,
  defineIpcContract,
  type ContractRequest,
  type ContractResponse,
  type ReviewSaveRequest,
  type SavedRound
} from './api'

const VALID_ROUND: ReviewSaveRequest['round'] = {
  round: 1,
  build: 'tower',
  date: '2026-12-22',
  question: 'Keep the oak roof overhang?',
  files: [
    {
      name: 'v1_base',
      path: 'builds/tower/out/v1_base.prefab.json',
      paste: [0, 64, 0],
      sheet: null
    },
    {
      name: 'v2_roof',
      path: 'builds/tower/out/v2_roof.prefab.json',
      paste: [0, 64, 0],
      sheet: 'builds/tower/out/v2_roof_3d/sheet.png'
    }
  ],
  pick: 'v2_roof',
  approved: ['roof'],
  notes: 'Keep corner torches.',
  pins: [
    {
      n: 1,
      file: 'v2_roof',
      block: [2, 3, 2],
      state: 'Wood_Oak_Planks',
      view: 'iso_se',
      text: 'Align eaves'
    },
    {
      n: 2,
      file: 'v2_roof',
      sheet: 'builds/tower/out/v2_roof_3d/sheet.png',
      px: [120, 64],
      text: 'Check south face'
    }
  ]
}

describe('IPC contracts', () => {
  it('freezes contract metadata and exposes ReviewSaveContract in IPC_CONTRACTS', () => {
    expect(IPC_CONTRACTS['review:save']).toBe(ReviewSaveContract)
    expect(Object.isFrozen(ReviewSaveContract)).toBe(true)
    expect(Object.isFrozen(ReviewSaveContract.auth)).toBe(true)
    expect(Object.isFrozen(ReviewSaveContract.auth.paths)).toBe(true)
    expect(ReviewSaveContract.auth).toMatchObject({
      sender: 'main-window',
      feature: 'browse',
      requireWorkspace: true,
      allowDuringWorkspaceBusy: false,
      blockDuringRuntimeBusy: false
    })

    const custom = defineIpcContract({
      channel: 'custom:ping',
      request: z.object({ id: z.string() }),
      response: z.object({ ok: z.boolean() }),
      auth: {
        sender: 'main-window',
        feature: null,
        requireWorkspace: false,
        allowDuringWorkspaceBusy: true,
        blockDuringRuntimeBusy: false
      }
    })
    expect(Object.isFrozen(custom)).toBe(true)
    expect(Object.isFrozen(custom.auth)).toBe(true)
  })

  it('derives request and response validation and path extractors for review:save', () => {
    const req: ContractRequest<'review:save'> = {
      round: VALID_ROUND,
      requestId: 'r1-1700000000000'
    }
    const parsedReq = ReviewSaveRequestSchema.parse(req)
    expect(parsedReq).toEqual(req)
    expect(ReviewSaveContract.request.parse({ round: VALID_ROUND, requestId: null })).toEqual({
      round: VALID_ROUND,
      requestId: null
    })

    expect(ReviewSaveContract.auth.paths?.build?.(parsedReq)).toBe('tower')
    expect(ReviewSaveContract.auth.paths?.repoPaths?.(parsedReq)).toEqual([
      'builds/tower/out/v1_base.prefab.json',
      null,
      'builds/tower/out/v2_roof.prefab.json',
      'builds/tower/out/v2_roof_3d/sheet.png',
      null,
      'builds/tower/out/v2_roof_3d/sheet.png'
    ])

    const res: ContractResponse<'review:save'> = {
      round: { ...VALID_ROUND, round: 3 },
      path: 'builds/tower/review/round_3.json'
    }
    const parsedRes: SavedRound = SavedRoundSchema.parse(res)
    expect(parsedRes).toEqual(res)
  })

  it('rejects malformed review:save requests and responses', () => {
    expect(() => ReviewSaveContract.request.parse(null)).toThrow()
    expect(() => ReviewSaveContract.request.parse({ round: VALID_ROUND })).toThrow()
    expect(() => ReviewSaveContract.request.parse({ round: VALID_ROUND, requestId: '' })).toThrow()
    expect(() =>
      ReviewSaveContract.request.parse({
        round: { ...VALID_ROUND, files: [] },
        requestId: null
      })
    ).toThrow()
    expect(() =>
      ReviewSaveContract.request.parse({
        round: { ...VALID_ROUND, date: '22-12-2026' },
        requestId: null
      })
    ).toThrow()
    expect(() =>
      ReviewSaveContract.request.parse({
        round: {
          ...VALID_ROUND,
          files: [{ ...VALID_ROUND.files[0], path: 'builds/../escape.prefab.json' }]
        },
        requestId: null
      })
    ).toThrow()

    expect(() =>
      ReviewSaveContract.response.parse({
        round: VALID_ROUND,
        path: '../outside/round_1.json'
      })
    ).toThrow()
    expect(() => ReviewSaveContract.response.parse({ round: VALID_ROUND })).toThrow()
  })
})
