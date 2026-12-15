import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import type { Block, Read } from '@/entities/block-edit/model/edit'
import { cellKey } from '@/entities/block-edit/model/geometry'
import type { HitboxLookup } from '@/entities/block-edit/model/multiblock'
import { paintAt } from './paint'

const STONE = 'Rock_Stone'
const world =
  (blocks: Record<string, string>): Read =>
  (c) =>
    blocks[cellKey(c)] ?? null

describe('paintAt', () => {
  const SPRUCE = 'Wood_Softwood_Stairs'
  // a toy swap: the new block's id with the old block's states
  const spruce: Block = {
    state: SPRUCE,
    swap: (from) => `Wood_Softwood_Stairs${from.includes('@') ? from.slice(from.indexOf('@')) : ''}`
  }
  const solid = (c: Cell): string | null => (c[1] <= 0 ? STONE : null) // stone up to y = 0
  const opts = { shape: 'cube', size: 3, surface: true, keep: false } as const

  it('paints only blocks with air beside them when Surface only is on', () => {
    const cells = paintAt(opts, [0, 0, 0], solid, spruce)
    expect(cells).toHaveLength(9) // the top layer; y = -1 is buried
    expect(cells.every(([c]) => c[1] === 0)).toBe(true)
    expect(paintAt({ ...opts, surface: false }, [0, 0, 0], solid, spruce)).toHaveLength(18)
  })

  it('keeps the shape and facing of what it paints over', () => {
    const read = world({ '0,0,0': 'Wood_Oak_Stairs@r=1' })
    expect(paintAt({ ...opts, size: 1, keep: true }, [0, 0, 0], read, spruce)).toEqual([
      [[0, 0, 0], 'Wood_Softwood_Stairs@r=1']
    ])
    expect(paintAt({ ...opts, size: 1 }, [0, 0, 0], read, spruce)).toEqual([[[0, 0, 0], SPRUCE]])
  })

  it('skips air and blocks already as asked', () => {
    expect(paintAt(opts, [0, 5, 0], solid, spruce)).toEqual([])
    expect(paintAt({ ...opts, size: 1 }, [0, 0, 0], world({ '0,0,0': SPRUCE }), spruce)).toEqual([])
  })

  it('cleans up remaining cells of a multi-block when painting over one of its cells', () => {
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
    expect(paintAt({ ...opts, size: 1 }, [0, 1, 0], read, spruce, lookup)).toEqual([
      [[0, 0, 0], null],
      [[0, 1, 0], SPRUCE]
    ])
  })
})
