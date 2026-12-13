// Transform (DESIGN › Tool options): the selected box moved, turned and flipped, worked out as the cells it
// changes. Flips come first, then the quarter turns about the box's center, then the offset. Air in the box is
// left out, so the blocks land among what is already there.
import { formatCellState, parseCellState } from '@shared/hytale-edits'
import { packFiller } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import {
  flipState,
  turnState,
  type BlockMetaLookup,
  type FlipAxis
} from '@/entities/block/model/turn'
import type { Box, Change, Read } from '@/entities/block-edit/model/edit'
import { cellKey } from '@/entities/block-edit/model/geometry'
import {
  EMPTY_HITBOX_LOOKUP,
  blockFootprint,
  buildAtomicEraseChanges,
  resolveFootprintCells,
  type HitboxLookup
} from '@/entities/block-edit/model/multiblock'

function toLookup(meta?: BlockMetaLookup): HitboxLookup {
  if (!meta) return EMPTY_HITBOX_LOOKUP
  return {
    byId: meta.byId ?? EMPTY_HITBOX_LOOKUP.byId,
    hitboxes: meta.hitboxes ?? EMPTY_HITBOX_LOOKUP.hitboxes
  }
}

export interface TransformOptions {
  mode: 'move' | 'copy'
}

export interface Moves {
  offset: Cell
  /** Quarter turns clockwise seen from above. */
  turns: number
  flip: [boolean, boolean, boolean]
}
export const STILL: Moves = { offset: [0, 0, 0], turns: 0, flip: [false, false, false] }

const quarter = (turns: number): number => ((turns % 4) + 4) % 4
export const moved = (m: Moves): boolean =>
  quarter(m.turns) !== 0 || m.flip.some(Boolean) || m.offset.some((v) => v !== 0)
export const sizeOf = (b: Box): Cell => b.max.map((v, i) => v - b.min[i] + 1) as Cell
/** The cell the handles sit on before the box moves: its center, rounded down. */
export const pivotOf = (b: Box): Cell => b.min.map((v, i) => Math.floor((v + b.max[i]) / 2)) as Cell

/** The Edit tab's Transform controls (DESIGN › Tool options). */
export interface TransformState {
  /** The selection's size, or null without one. */
  size: Cell | null
  /** The blocks in it, air left out; null when it is too big to transform. */
  blocks: number | null
  moves: Moves
  /** Turn by quarter turns: 1 is clockwise seen from above. */
  onTurn: (by: number) => void
  /** Mirror across the view's X, Y or Z. */
  onFlip: (axis: FlipAxis) => void
  onCancel: () => void
  onApply: () => void
}

/** The tool HUD's line: the mode and box, then how far it moved and turned. */
export function transformSummary(
  mode: TransformOptions['mode'],
  size: Cell | null,
  m: Moves
): string {
  if (!size) return 'Select a box first'
  const turn = quarter(m.turns) * 90
  return [
    `${mode === 'copy' ? 'Copy' : 'Move'} ${size.join('×')}`,
    m.offset.some((v) => v !== 0) && `offset ${m.offset.join(' ')}`,
    turn && `${turn}°`,
    m.flip.some(Boolean) && 'flipped'
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Moves with a flip across the view's `axis` added: after an odd turn, X and Z swap places in the box. */
export function flipped(m: Moves, axis: FlipAxis): Moves {
  const a = axis !== 1 && quarter(m.turns) % 2 ? 2 - axis : axis
  return { ...m, flip: m.flip.map((f, i) => (i === a ? !f : f)) as Moves['flip'] }
}

/** Where the box lands: its size turned about its center, then moved by the offset. */
export function landing(box: Box, m: Moves): Box {
  const size = sizeOf(box)
  const to: Cell = quarter(m.turns) % 2 ? [size[2], size[1], size[0]] : size
  const min = box.min.map((v, i) => v + Math.floor((size[i] - to[i]) / 2) + m.offset[i]) as Cell
  return { min, max: min.map((v, i) => v + to[i] - 1) as Cell }
}

/** The box's blocks where they land, their states turned and flipped with them. */
export function transformed(box: Box, m: Moves, read: Read, meta?: BlockMetaLookup): Change[] {
  const size = sizeOf(box)
  const k = quarter(m.turns)
  const at = landing(box, m).min
  const lookup = toLookup(meta)
  const states = new Map<string, string>() // each palette state is turned once
  const transformCellState = (s: string): string => {
    let next = states.get(s)
    if (next === undefined) {
      next = turnState(
        ([0, 1, 2] as FlipAxis[]).reduce((t, a) => (m.flip[a] ? flipState(t, a, meta) : t), s),
        k,
        meta
      )
      states.set(s, next)
    }
    return next
  }
  const mapCell = (c: Cell): Cell => {
    let l = [c[0] - box.min[0], c[1] - box.min[1], c[2] - box.min[2]]
    l = l.map((v, i) => (m.flip[i] ? size[i] - 1 - v : v))
    // a clockwise quarter turn takes (x, z) to (depth - 1 - z, x)
    for (let i = 0, w = size[0], d = size[2]; i < k; i++, [w, d] = [d, w])
      l = [d - 1 - l[2], l[1], l[0]]
    return [l[0] + at[0], l[1] + at[1], l[2] + at[2]]
  }

  const seenOrigins = new Set<string>()
  const out: Change[] = []
  for (let y = box.min[1]; y <= box.max[1]; y++)
    for (let z = box.min[2]; z <= box.max[2]; z++)
      for (let x = box.min[0]; x <= box.max[0]; x++) {
        const cell: Cell = [x, y, z]
        const s = read(cell)
        if (s === null) continue
        const fp = resolveFootprintCells(cell, read, lookup)
        if (fp && fp.cells.length > 1 && !fp.state.filler) {
          const originKey = cellKey(fp.origin)
          if (seenOrigins.has(originKey)) continue
          seenOrigins.add(originKey)
          const rawOrigin = read(fp.origin) ?? s
          const transformedOrigin = parseCellState(transformCellState(rawOrigin))
          const newRot = (transformedOrigin.rot ?? 0) & 63
          const newOffsets = blockFootprint(transformedOrigin.name, newRot, lookup)
          const mappedCells = fp.cells.map(mapCell)
          let mMinX = Infinity
          let mMinY = Infinity
          let mMinZ = Infinity
          for (const mc of mappedCells) {
            if (mc[0] < mMinX) mMinX = mc[0]
            if (mc[1] < mMinY) mMinY = mc[1]
            if (mc[2] < mMinZ) mMinZ = mc[2]
          }
          let fpMinX = Infinity
          let fpMinY = Infinity
          let fpMinZ = Infinity
          for (const [dx, dy, dz] of newOffsets) {
            if (dx < fpMinX) fpMinX = dx
            if (dy < fpMinY) fpMinY = dy
            if (dz < fpMinZ) fpMinZ = dz
          }
          const newOrigin: Cell = [mMinX - fpMinX, mMinY - fpMinY, mMinZ - fpMinZ]
          for (const [dx, dy, dz] of newOffsets) {
            const filler = dx === 0 && dy === 0 && dz === 0 ? 0 : packFiller(dx, dy, dz)
            const encoded = formatCellState({
              name: transformedOrigin.name,
              rot: newRot,
              filler,
              fluid: filler === 0 ? (transformedOrigin.fluid ?? null) : null
            })
            out.push([[newOrigin[0] + dx, newOrigin[1] + dy, newOrigin[2] + dz], encoded])
          }
          continue
        }
        // Orphaned filler without a resolvable origin: drop stale filler offset so transform never spreads corruption.
        const parsed = parseCellState(s)
        const clean = (parsed.filler ? formatCellState({ ...parsed, filler: 0 }) : s) ?? s
        out.push([mapCell(cell), transformCellState(clean)])
      }
  return out
}

/** The whole edit: Copy adds the blocks where they land; Move also clears where they were and none lands.
 *  Both modes expand multi-block footprints cleanly and clean up any clobbered multi-blocks at the destination. */
export function transformEdit(
  box: Box,
  m: Moves,
  read: Read,
  copy: boolean,
  meta?: BlockMetaLookup
): Change[] {
  const lookup = toLookup(meta)
  const placed = transformed(box, m, read, meta)
  const landed = new Set(placed.map(([c]) => cellKey(c)))
  const clearedMap = new Map<string, Cell>()

  if (!copy) {
    const sourceCells: Cell[] = []
    for (let y = box.min[1]; y <= box.max[1]; y++)
      for (let z = box.min[2]; z <= box.max[2]; z++)
        for (let x = box.min[0]; x <= box.max[0]; x++)
          if (read([x, y, z]) !== null) sourceCells.push([x, y, z])
    for (const [c] of buildAtomicEraseChanges(sourceCells, read, lookup)) {
      const k = cellKey(c)
      if (!landed.has(k)) clearedMap.set(k, c)
    }
  }

  // Clean up remaining cells of any existing multi-block partially overlapped by the landing footprint.
  for (const [c] of placed) {
    const existing = resolveFootprintCells(c, read, lookup)
    if (!existing || existing.cells.length <= 1) continue
    for (const member of existing.cells) {
      const k = cellKey(member)
      if (!landed.has(k) && !clearedMap.has(k)) clearedMap.set(k, member)
    }
  }

  const cleared: Change[] = [...clearedMap.values()].map((c) => [c, null])
  return [...cleared, ...placed]
}
