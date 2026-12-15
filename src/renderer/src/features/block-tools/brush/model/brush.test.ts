import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import type { Block, Read } from '@/entities/block-edit/model/edit'
import { cellKey } from '@/entities/block-edit/model/geometry'
import type { HitboxLookup } from '@/entities/block-edit/model/multiblock'
import { brushAt } from './brush'

const STONE = 'Rock_Stone'
const OAK = 'Wood_Oak_Planks'
/** A world with a stone floor at y = 0. */
const floor: Read = (c: Cell) => (c[1] === 0 ? STONE : null)
const world =
  (blocks: Record<string, string>): Read =>
  (c) =>
    blocks[cellKey(c)] ?? null
const oak: Block = { state: OAK, swap: () => OAK }

describe('brushAt', () => {
  it('adds the block only where there is air', () => {
    const cells = brushAt({ shape: 'cube', size: 3, mode: 'add' }, [0, 1, 0], floor, oak)
    expect(cells).toHaveLength(18) // the 9 floor cells are skipped
    expect(cells.every(([c, s]) => c[1] > 0 && s === OAK)).toBe(true)
  })

  it('adds nothing without a block to place', () => {
    expect(brushAt({ shape: 'cube', size: 3, mode: 'add' }, [0, 1, 0], floor, null)).toEqual([])
  })

  it('erases only the blocks in the stamp', () => {
    const read = world({ '0,0,0': STONE, '5,0,0': STONE })
    expect(brushAt({ shape: 'sphere', size: 3, mode: 'erase' }, [0, 0, 0], read, oak)).toEqual([
      [[0, 0, 0], null]
    ])
  })

  it('atomically erases and stamps multi-block footprints without orphaning fillers', () => {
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
    const fillerUp = packFiller(0, 1, 0)
    const read = world({
      '0,0,0': 'Furniture_Door',
      '0,1,0': `Furniture_Door@f=${fillerUp}`
    })
    // Erasing only the upper filler cell must remove both origin and filler
    expect(
      brushAt({ shape: 'cube', size: 1, mode: 'erase' }, [0, 1, 0], read, oak, lookup)
    ).toEqual([
      [[0, 0, 0], null],
      [[0, 1, 0], null]
    ])
    // Adding a 1x2 door into a 1x2 column must stamp a single non-overlapping origin + filler pair
    const doorBlock: Block = { state: 'Furniture_Door', swap: () => 'Furniture_Door' }
    const added = brushAt(
      { shape: 'cube', size: 2, mode: 'add' },
      [0, 1, 0],
      () => null,
      doorBlock,
      lookup
    )
    const byKey = new Map(added.map(([c, s]) => [cellKey(c), s]))
    expect(byKey.size).toBe(added.length) // no duplicate or clobbered cells
    expect(added.some(([, s]) => s === `Furniture_Door@f=${fillerUp}`)).toBe(true)
  })
})
