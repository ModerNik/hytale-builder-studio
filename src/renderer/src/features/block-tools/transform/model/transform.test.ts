import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller, rotationIndex } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import type { Read } from '@/entities/block-edit/model/edit'
import type { BlockMetaLookup } from '@/entities/block/model/turn'
import {
  STILL,
  flipped,
  landing,
  moved,
  transformEdit,
  transformSummary,
  transformed,
  type Moves
} from './transform'

const STAIRS_INFO: BlockInfo = {
  id: 'Wood_Oak_Stairs',
  label: 'Wood Oak Stairs',
  props: [],
  defaults: {},
  variantRotation: 'UpDownNESW',
  flipType: 'Symmetric'
}
const STONE_INFO: BlockInfo = {
  id: 'Rock_Stone',
  label: 'Rock Stone',
  props: [],
  defaults: {},
  variantRotation: 'None',
  flipType: 'Symmetric'
}
const META: BlockMetaLookup = {
  byId: new Map([
    [STAIRS_INFO.id, STAIRS_INFO],
    [STONE_INFO.id, STONE_INFO]
  ])
}

// a 3 × 1 × 2 box: a stair (yaw=0, North/-Z) at north-west corner, stone at south-east corner
const box = { min: [10, 5, 20] as Cell, max: [12, 5, 21] as Cell }
const world = new Map<string, string>([
  ['10,5,20', 'Wood_Oak_Stairs'],
  ['12,5,21', 'Rock_Stone']
])
const read: Read = (c) => world.get(c.join(',')) ?? null
const at = (m: Partial<Moves>): Moves => ({ ...STILL, ...m })

describe('transform', () => {
  it('knows when the selection was moved, turned or flipped', () => {
    expect(moved(STILL)).toBe(false)
    expect(moved(at({ turns: 4 }))).toBe(false)
    expect(moved(at({ turns: -1 }))).toBe(true)
    expect(moved(at({ flip: [false, true, false] }))).toBe(true)
  })

  it('turns the box about its centre and moves it by the offset', () => {
    expect(landing(box, at({ turns: 1 }))).toEqual({ min: [10, 5, 19], max: [11, 5, 21] })
    expect(landing(box, at({ offset: [1, 2, 3] }))).toEqual({ min: [11, 7, 23], max: [13, 7, 24] })
  })

  it('moves blocks and leaves air out', () => {
    expect(transformed(box, at({ offset: [0, 1, 0] }), read, META)).toEqual([
      [[10, 6, 20], 'Wood_Oak_Stairs'],
      [[12, 6, 21], 'Rock_Stone']
    ])
  })

  it('turns cells and Hytale rotations clockwise seen from above', () => {
    // 1 CW turn seen from +Y = Hytale yaw 3 (TwoSeventy, East/+X); Rock_Stone (None) stays rot=0
    expect(transformed(box, at({ turns: 1 }), read, META)).toEqual([
      [[11, 5, 19], 'Wood_Oak_Stairs@r=3'],
      [[10, 5, 21], 'Rock_Stone']
    ])
  })

  it('flips cells and Hytale rotations across Z', () => {
    // Flipping North(-Z, yaw=0) across Z yields South(+Z, yaw=2); Rock_Stone (None) stays rot=0
    expect(transformed(box, at({ flip: [false, false, true] }), read, META)).toEqual([
      [[10, 5, 21], 'Wood_Oak_Stairs@r=2'],
      [[12, 5, 20], 'Rock_Stone']
    ])
  })

  it('clears what Move leaves behind, and Copy does not', () => {
    const m = at({ offset: [1, 0, 0] })
    expect(transformEdit(box, m, read, false, META)).toEqual([
      [[10, 5, 20], null],
      [[12, 5, 21], null],
      ...transformed(box, m, read, META)
    ])
    // the stair lands where the stone was: that cell is not cleared
    const over = transformEdit(box, at({ offset: [2, 0, 1] }), read, false, META)
    expect(over).toContainEqual([[12, 5, 21], 'Wood_Oak_Stairs'])
    expect(over).not.toContainEqual([[12, 5, 21], null])
    expect(transformEdit(box, m, read, true, META)).toEqual(transformed(box, m, read, META))
  })

  it('flips across the axes of the view after a turn', () => {
    expect(flipped(STILL, 0).flip).toEqual([true, false, false])
    // a quarter turn puts the box's Z along the view's X
    expect(flipped(at({ turns: 1 }), 0).flip).toEqual([false, false, true])
    expect(flipped(at({ turns: 1 }), 1).flip).toEqual([false, true, false])
  })

  it('summarises the move for the tool HUD', () => {
    expect(transformSummary('move', null, STILL)).toMatch(/Select a box/)
    expect(transformSummary('copy', [3, 1, 2], at({ offset: [1, 0, -2], turns: -1 }))).toBe(
      'Copy 3×1×2 · offset 1 0 -2 · 270°'
    )
  })

  it('expands partial multi-block selections and cleans up clobbered destination multi-blocks', () => {
    const doorInfo: BlockInfo = {
      id: 'Furniture_Door',
      label: 'Door',
      props: [],
      defaults: {},
      hitboxType: 'Door_1x2',
      variantRotation: 'NESW',
      flipType: 'Symmetric'
    }
    const bedInfo: BlockInfo = {
      id: 'Furniture_Bed',
      label: 'Bed',
      props: [],
      defaults: {},
      hitboxType: 'Bed_1x1x2',
      variantRotation: 'NESW',
      flipType: 'Symmetric'
    }
    const meta: BlockMetaLookup = {
      byId: new Map([
        [doorInfo.id, doorInfo],
        [bedInfo.id, bedInfo],
        [STONE_INFO.id, STONE_INFO]
      ]),
      hitboxes: {
        Door_1x2: [[0, 0, 0, 1, 2, 0.25]] as HitboxBox[],
        Bed_1x1x2: [[0, 0, 0, 1, 0.5625, 2]] as HitboxBox[]
      }
    }
    const fillerUp = packFiller(0, 1, 0)
    const fillerSouth = packFiller(0, 0, 1)
    const w = new Map<string, string>([
      ['0,0,0', 'Furniture_Door'],
      ['0,1,0', `Furniture_Door@f=${fillerUp}`],
      ['5,0,0', 'Furniture_Bed'],
      ['5,0,1', `Furniture_Bed@f=${fillerSouth}`]
    ])
    const r: Read = (c) => w.get(c.join(',')) ?? null

    // Selecting ONLY the bottom half of the door and moving +5 X onto the bed's origin:
    // - moves the full 1x2 door to (5,0,0)+(5,1,0)
    // - clears both old door cells (0,0,0)+(0,1,0)
    // - cleans up the clobbered bed's remaining filler at (5,0,1)
    const partialBox = { min: [0, 0, 0] as Cell, max: [0, 0, 0] as Cell }
    const edits = transformEdit(partialBox, at({ offset: [5, 0, 0] }), r, false, meta)
    expect(edits).toContainEqual([[0, 0, 0], null])
    expect(edits).toContainEqual([[0, 1, 0], null])
    expect(edits).toContainEqual([[5, 0, 1], null])
    expect(edits).toContainEqual([[5, 0, 0], 'Furniture_Door'])
    expect(edits).toContainEqual([[5, 1, 0], `Furniture_Door@f=${fillerUp}`])

    // Turning the 1x1x2 bed 90 deg CW updates both its rotation (yaw=3) and packed filler offset (-1,0,0)
    const bedBox = { min: [5, 0, 0] as Cell, max: [5, 0, 1] as Cell }
    const turnedBed = transformed(bedBox, at({ turns: 1 }), r, meta)
    expect(turnedBed).toEqual([
      [[5, 0, 0], `Furniture_Bed@r=${rotationIndex(3)}`],
      [[4, 0, 0], `Furniture_Bed@r=${rotationIndex(3)},f=${packFiller(-1, 0, 0)}`]
    ])
  })
})
