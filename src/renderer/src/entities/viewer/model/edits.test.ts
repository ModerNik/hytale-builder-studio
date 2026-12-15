import { expect, test } from 'vitest'
import { formatCellState } from '@shared/hytale-edits'
import { cellKey, layerCells, type EditLayer } from './edits'
import type { Cell } from './inspection'

const STONE = 'Rock_Stone'
const STAIRS = 'Wood_Oak_Stairs@r=2,fl=Water_Source:1'

test('a layer sets full Hytale cell states (rot, filler, fluid) and restores originals on undo', () => {
  const grid = new Map<string, string | null>([[cellKey([0, 0, 0]), STONE]])
  const at = (c: Cell): string | null => grid.get(cellKey(c)) ?? null
  const apply = (layer: EditLayer, originals: Map<string, string | null>): void => {
    for (const [x, y, z, name, rot, filler, fluid] of layerCells(layer, originals, at)) {
      grid.set(cellKey([x, y, z]), formatCellState({ name, rot, filler, fluid }))
    }
  }
  const originals = new Map<string, string | null>()
  apply(
    new Map([
      ['0,0,0', null],
      ['1,0,0', STAIRS]
    ]),
    originals
  )
  expect(at([0, 0, 0])).toBeNull()
  expect(at([1, 0, 0])).toBe(STAIRS)
  // undo the removal: stone returns, rotated stairs with fluid stay
  apply(new Map([['1,0,0', STAIRS]]), originals)
  expect(at([0, 0, 0])).toBe(STONE)
  expect(at([1, 0, 0])).toBe(STAIRS)
  // nothing left to change
  expect(layerCells(new Map([['1,0,0', STAIRS]]), originals, at)).toEqual([])
  apply(new Map(), originals)
  expect(at([1, 0, 0])).toBeNull()
})
