import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import type { Block, Box, Read } from '@/entities/block-edit/model/edit'
import { cellKey } from '@/entities/block-edit/model/geometry'
import type { HitboxLookup } from '@/entities/block-edit/model/multiblock'
import { MAX_SCAN, fillAt } from './fill'

const STONE = 'Rock_Stone'
const DIRT = 'Soil_Dirt'
const GLASS = 'Glass_Clear'
const glass: Block = { state: GLASS, swap: () => GLASS }
const box = (min: Cell, max: Cell): Box => ({ min, max })
const world =
  (blocks: Record<string, string>): Read =>
  (c) =>
    blocks[cellKey(c)] ?? null
const opts = { mode: 'connected', limit: 'build', keep: false } as const

describe('fillAt', () => {
  // a row of stone, dirt, stone, stone along x
  const row = world({ '0,0,0': STONE, '1,0,0': DIRT, '2,0,0': STONE, '3,0,0': STONE })
  const all = box([0, 0, 0], [3, 0, 0])

  it('Connected spreads through touching blocks of the clicked kind only', () => {
    expect(fillAt(opts, [2, 0, 0], row, glass, all, 100)).toEqual([
      [[2, 0, 0], GLASS],
      [[3, 0, 0], GLASS]
    ])
  })

  it('Replace takes every block of the Hytale base kind inside the limit, keeping rotation', () => {
    const read = world({
      '0,0,0': 'Wood_Oak_Stairs@r=3',
      '5,0,0': '*Wood_Oak_Stairs_State_Definitions_Corner_Left@r=1'
    })
    const softwood: Block = {
      state: 'Wood_Softwood_Stairs',
      swap: (s) =>
        s
          .replace(/^\*Wood_Oak_Stairs_State_Definitions_\w+/, 'Wood_Softwood_Stairs')
          .replace('Wood_Oak_Stairs', 'Wood_Softwood_Stairs')
    }
    expect(
      fillAt(
        { ...opts, mode: 'replace', keep: true },
        [0, 0, 0],
        read,
        softwood,
        box([0, 0, 0], [9, 0, 0]),
        100
      )
    ).toEqual([
      [[0, 0, 0], 'Wood_Softwood_Stairs@r=3'],
      [[5, 0, 0], 'Wood_Softwood_Stairs@r=1']
    ])
  })

  it('Air fills the air reached from the clicked face, inside the limit', () => {
    // a cup: stone floor at y = 0 and walls at x = 0 and x = 3, open on top
    const cup: Read = (c) => (c[1] === 0 || c[0] === 0 || c[0] === 3 ? STONE : null)
    const cells = fillAt(
      { ...opts, mode: 'air' },
      [1, 1, 0],
      cup,
      glass,
      box([0, 0, 0], [3, 2, 0]),
      100
    )
    expect(cells?.map(([c]) => c)).toEqual([
      [1, 1, 0],
      [2, 1, 0],
      [1, 2, 0],
      [2, 2, 0]
    ])
  })

  it('changes nothing when the click is outside the limit or on the wrong kind of cell', () => {
    expect(fillAt(opts, [5, 0, 0], row, glass, all, 100)).toEqual([])
    expect(fillAt({ ...opts, mode: 'air' }, [0, 0, 0], row, glass, all, 100)).toEqual([])
    expect(fillAt(opts, [0, 1, 0], row, glass, box([0, 0, 0], [3, 1, 0]), 100)).toEqual([])
  })

  it('gives up past the cap and on a limit too big to scan', () => {
    const solid: Read = () => STONE
    expect(fillAt(opts, [0, 0, 0], solid, glass, box([0, 0, 0], [4, 4, 4]), 10)).toBeNull()
    expect(
      fillAt(
        { ...opts, mode: 'replace' },
        [0, 0, 0],
        solid,
        glass,
        box([0, 0, 0], [200, 200, 200]),
        MAX_SCAN
      )
    ).toBeNull()
  })

  it('cleans up multi-block fillers outside a layer limit when replacing a multi-block', () => {
    const doorInfo: BlockInfo = {
      id: 'Furniture_Door',
      label: 'Door',
      props: [],
      defaults: {},
      hitboxType: 'Door_1x2',
      variantRotation: 'NESW'
    }
    const lookup: HitboxLookup = {
      byId: new Map([[doorInfo.id, doorInfo]]),
      hitboxes: { Door_1x2: [[0, 0, 0, 1, 2, 0.25]] as HitboxBox[] }
    }
    const read = world({
      '0,0,0': 'Furniture_Door',
      '0,1,0': `Furniture_Door@f=${packFiller(0, 1, 0)}`
    })
    const layer = box([0, 0, 0], [3, 0, 3])
    expect(
      fillAt({ ...opts, mode: 'replace' }, [0, 0, 0], read, glass, layer, 100, lookup)
    ).toEqual([
      [[0, 1, 0], null],
      [[0, 0, 0], GLASS]
    ])
  })
})
