// Hand edits drawn over a loaded prefab: the cells to set so the viewer shows an edit layer.
import {
  EMPTY_BLOCK,
  parseCellState,
  type EditFluid
} from '@shared/hytale-edits'
import type { Cell } from './inspection'

/** Edited cells by "x,y,z" in the viewer's coordinates: a canonical cell-state string, or null where removed. */
export type EditLayer = ReadonlyMap<string, string | null>
export const AIR = EMPTY_BLOCK
export const cellKey = (c: readonly number[]): string => c.join(',')
export const keyCell = (key: string): Cell => key.split(',').map(Number) as Cell

export type AppliedCell = [
  number,
  number,
  number,
  string,
  number,
  number,
  EditFluid | null
]

/** The cells to set so the grid shows `layer`. `originals` keeps each touched cell's encoded state from the file
 *  (this fills it), so a cell the layer no longer holds goes back to that exact block, rotation, filler & fluid. */
export function layerCells(
  layer: EditLayer,
  originals: Map<string, string | null>,
  cellAt: (cell: Cell) => string | null
): AppliedCell[] {
  const out: AppliedCell[] = []
  for (const key of new Set([...originals.keys(), ...layer.keys()])) {
    const cell = keyCell(key)
    const now = cellAt(cell)
    if (!originals.has(key)) originals.set(key, now)
    const want = layer.has(key) ? (layer.get(key) ?? null) : (originals.get(key) ?? null)
    if (want !== now) {
      const parsed = parseCellState(want)
      out.push([
        cell[0],
        cell[1],
        cell[2],
        parsed.name,
        parsed.rot ?? 0,
        parsed.filler ?? 0,
        parsed.fluid ?? null
      ])
    }
  }
  return out
}
