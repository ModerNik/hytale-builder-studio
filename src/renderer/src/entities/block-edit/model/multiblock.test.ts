import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller, rotationIndex } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import type { Read } from './edit'
import { cellKey } from './geometry'
import { EMPTY, commit, moveTo } from './history'
import {
  buildAtomicEraseChanges,
  buildAtomicPlaceChanges,
  footprintBoxAt,
  resolveFootprintCells,
  type HitboxLookup
} from './multiblock'

const mk = (id: string, hitboxType: string, variantRotation = 'NESW'): BlockInfo => ({
  id,
  label: id,
  props: [],
  defaults: {},
  hitboxType,
  variantRotation
})

const LOOKUP: HitboxLookup = {
  byId: new Map([
    ['Rock_Stone', mk('Rock_Stone', 'Full', 'None')],
    ['Furniture_Tavern_Door', mk('Furniture_Tavern_Door', 'Door_1x2', 'NESW')],
    ['Furniture_Bed', mk('Furniture_Bed', 'Bed_1x1x2', 'NESW')]
  ]),
  hitboxes: {
    Full: [[0, 0, 0, 1, 1, 1]] as HitboxBox[],
    Door_1x2: [[0, 0, 0, 1, 2, 0.25]] as HitboxBox[],
    Bed_1x1x2: [[0, 0, 0, 1, 0.5625, 2]] as HitboxBox[]
  }
}

function makeWorld(entries: Record<string, string | null> = {}): {
  map: Map<string, string | null>
  read: Read
} {
  const map = new Map<string, string | null>(Object.entries(entries))
  return {
    map,
    read: (c: Cell) => map.get(cellKey(c)) ?? null
  }
}

describe('atomic multi-block editing', () => {
  it('computes rotated hover footprint boxes', () => {
    expect(footprintBoxAt([5, 10, 5], 'Furniture_Tavern_Door', 0, LOOKUP)).toEqual({
      min: [5, 10, 5],
      max: [5, 11, 5]
    })
    // Bed yaw=0 -> +Z; Bed yaw=1 (90 CCW) -> +X
    expect(footprintBoxAt([5, 10, 5], 'Furniture_Bed', rotationIndex(0), LOOKUP)).toEqual({
      min: [5, 10, 5],
      max: [5, 10, 6]
    })
    expect(footprintBoxAt([5, 10, 5], 'Furniture_Bed', rotationIndex(1), LOOKUP)).toEqual({
      min: [5, 10, 5],
      max: [6, 10, 5]
    })
  })

  it('places origin + packed filler cells atomically', () => {
    const { read } = makeWorld()
    const changes = buildAtomicPlaceChanges(
      [2, 64, 3],
      { name: 'Furniture_Tavern_Door', rot: 2 },
      read,
      LOOKUP
    )
    expect(changes).toEqual([
      [[2, 64, 3], 'Furniture_Tavern_Door@r=2'],
      [[2, 65, 3], `Furniture_Tavern_Door@r=2,f=${packFiller(0, 1, 0)}`]
    ])
  })

  it('resolves clicking/erasing a filler cell back to its origin and removes the entire multi-block', () => {
    const { read } = makeWorld({
      '2,64,3': 'Furniture_Tavern_Door@r=2',
      '2,65,3': `Furniture_Tavern_Door@r=2,f=${packFiller(0, 1, 0)}`
    })
    // Resolving from the upper filler cell finds origin [2, 64, 3] and full 1x2 box
    const fp = resolveFootprintCells([2, 65, 3], read, LOOKUP)
    expect(fp?.origin).toEqual([2, 64, 3])
    expect(fp?.state).toEqual({ name: 'Furniture_Tavern_Door', rot: 2 })
    expect(fp?.box).toEqual({ min: [2, 64, 3], max: [2, 65, 3] })

    // Erasing the upper filler cell removes both origin and filler atomically
    const eraseChanges = buildAtomicEraseChanges([[2, 65, 3]], read, LOOKUP)
    expect(eraseChanges).toEqual([
      [[2, 64, 3], null],
      [[2, 65, 3], null]
    ])
  })

  it('cleans up remaining cells of a clobbered existing multi-block when placing over one of its cells', () => {
    // Existing 1x2 door at (2, 64, 3) + (2, 65, 3)
    const { read } = makeWorld({
      '2,64,3': 'Furniture_Tavern_Door',
      '2,65,3': `Furniture_Tavern_Door@f=${packFiller(0, 1, 0)}`
    })
    // Place a plain Rock_Stone at the upper filler cell (2, 65, 3): origin (2, 64, 3) must be cleaned up!
    const changes = buildAtomicPlaceChanges([2, 65, 3], { name: 'Rock_Stone' }, read, LOOKUP)
    expect(changes).toEqual([
      [[2, 64, 3], null],
      [[2, 65, 3], 'Rock_Stone']
    ])
  })

  it('preserves exact undo/redo symmetry when placing and erasing multi-blocks in History', () => {
    const { read } = makeWorld()
    const placeChanges = buildAtomicPlaceChanges(
      [0, 0, 0],
      { name: 'Furniture_Bed', rot: 0 },
      read,
      LOOKUP
    )
    const h1 = commit(
      EMPTY,
      'Place Furniture_Bed',
      'place',
      placeChanges.map(([c, v]) => [cellKey(c), v])
    )
    expect(h1.layer.get('0,0,0')).toBe('Furniture_Bed')
    expect(h1.layer.get('0,0,1')).toBe(`Furniture_Bed@f=${packFiller(0, 0, 1)}`)

    const h0 = moveTo(h1, 0)
    expect(h0.layer.size).toBe(0)
    const h1Again = moveTo(h0, 1)
    expect(h1Again.layer).toEqual(h1.layer)
  })
})
