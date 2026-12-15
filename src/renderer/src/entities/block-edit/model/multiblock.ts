// Atomic multi-block editing helpers: resolve any filler cell to its origin, compute rotated HitboxType
// footprints, stamp origin + filler cells together, and clean up clobbered multi-blocks so edits never
// leave orphaned `filler_broken` cells.
import type { BlockInfo, HitboxBox } from '@shared/api'
import {
  formatCellState,
  isEmptyBlockName,
  parseCellState,
  type EditState
} from '@shared/hytale-edits'
import {
  footprintBounds,
  footprintOffsets,
  packFiller,
  splitStateBlockId,
  unpackFiller,
  type Vec3
} from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/model/inspection'
import { keyCell } from '@/entities/viewer/model/edits'
import type { Box, Change, Read } from './edit'
import { cellKey } from './geometry'

export interface HitboxLookup {
  byId: ReadonlyMap<string, BlockInfo>
  hitboxes: Readonly<Record<string, readonly HitboxBox[]>>
}

export const EMPTY_HITBOX_LOOKUP: HitboxLookup = {
  byId: new Map(),
  hitboxes: {}
}

/** Occupied `(dx, dy, dz)` offsets around origin for `blockId` at `rot` (`[0, 0, 0]` always first). */
export function blockFootprint(blockId: string, rot: number, lookup: HitboxLookup): Vec3[] {
  const { baseId } = splitStateBlockId(blockId)
  const info = lookup.byId.get(baseId) ?? lookup.byId.get(blockId)
  const boxes = info?.hitboxType ? lookup.hitboxes[info.hitboxType] : undefined
  return footprintOffsets(boxes, rot)
}

/** Inclusive world-cell bounding box of `blockId` placed at `origin` with `rot`. */
export function footprintBoxAt(
  origin: Cell,
  blockId: string,
  rot: number,
  lookup: HitboxLookup
): Box {
  const { baseId } = splitStateBlockId(blockId)
  const info = lookup.byId.get(baseId) ?? lookup.byId.get(blockId)
  const boxes = info?.hitboxType ? lookup.hitboxes[info.hitboxType] : undefined
  const b = footprintBounds(boxes, rot)
  return {
    min: [origin[0] + b.min[0], origin[1] + b.min[1], origin[2] + b.min[2]],
    max: [origin[0] + b.max[0], origin[1] + b.max[1], origin[2] + b.max[2]]
  }
}

export interface ResolvedFootprint {
  origin: Cell
  state: EditState
  cells: Cell[]
  box: Box
}

/** Resolve any cell (origin or filler) into its owning origin, origin EditState, full footprint cells, and box. */
export function resolveFootprintCells(
  cell: Cell,
  read: Read,
  lookup: HitboxLookup
): ResolvedFootprint | null {
  const raw = read(cell)
  if (!raw) return null
  const parsed = parseCellState(raw)
  if (isEmptyBlockName(parsed.name)) {
    return { origin: cell, state: parsed, cells: [cell], box: { min: cell, max: cell } }
  }

  let origin: Cell = cell
  let originState: EditState = parsed
  if (parsed.filler) {
    const [dx, dy, dz] = unpackFiller(parsed.filler)
    const candidate: Cell = [cell[0] - dx, cell[1] - dy, cell[2] - dz]
    const candRaw = read(candidate)
    if (candRaw) {
      const candState = parseCellState(candRaw)
      if (!isEmptyBlockName(candState.name) && !candState.filler) {
        origin = candidate
        originState = candState
      }
    }
  }

  const offsets = blockFootprint(originState.name, originState.rot ?? 0, lookup)
  const seen = new Set<string>()
  const cells: Cell[] = []
  const add = (c: Cell): void => {
    const k = cellKey(c)
    if (seen.has(k)) return
    seen.add(k)
    cells.push(c)
  }

  // Always include origin and the clicked cell itself
  add(origin)
  add(cell)

  // Include every cell of the origin's rotated hitbox footprint that currently holds either the origin
  // or a filler pointing back to this origin (or belongs to a clean multi-block stamp).
  for (const [dx, dy, dz] of offsets) {
    if (dx === 0 && dy === 0 && dz === 0) continue
    const target: Cell = [origin[0] + dx, origin[1] + dy, origin[2] + dz]
    const targetRaw = read(target)
    if (!targetRaw) continue
    const tState = parseCellState(targetRaw)
    if (tState.filler) {
      const [fx, fy, fz] = unpackFiller(tState.filler)
      if (
        target[0] - fx === origin[0] &&
        target[1] - fy === origin[1] &&
        target[2] - fz === origin[2]
      ) {
        add(target)
      }
    }
  }

  let minX = origin[0]
  let minY = origin[1]
  let minZ = origin[2]
  let maxX = origin[0]
  let maxY = origin[1]
  let maxZ = origin[2]
  for (const c of cells) {
    if (c[0] < minX) minX = c[0]
    if (c[1] < minY) minY = c[1]
    if (c[2] < minZ) minZ = c[2]
    if (c[0] > maxX) maxX = c[0]
    if (c[1] > maxY) maxY = c[1]
    if (c[2] > maxZ) maxZ = c[2]
  }

  return {
    origin,
    state: originState,
    cells,
    box: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
  }
}

/** Build atomic Change[] for placing `state` at `origin`:
 *  1. Cleans up any existing multi-blocks whose origin or filler cells are overlapped by the new footprint.
 *  2. Stamps origin (`filler = 0`) + all non-zero filler cells (`filler = packFiller(dx, dy, dz)`). */
export function buildAtomicPlaceChanges(
  origin: Cell,
  state: EditState,
  read: Read,
  lookup: HitboxLookup
): Change[] {
  const rot = (state.rot ?? 0) & 63
  const offsets = isEmptyBlockName(state.name)
    ? ([[0, 0, 0]] as Vec3[])
    : blockFootprint(state.name, rot, lookup)
  const targetKeys = new Set<string>()
  const targets: { cell: Cell; dx: number; dy: number; dz: number }[] = offsets.map(
    ([dx, dy, dz]) => {
      const cell: Cell = [origin[0] + dx, origin[1] + dy, origin[2] + dz]
      targetKeys.add(cellKey(cell))
      return { cell, dx, dy, dz }
    }
  )

  const cleanup = new Map<string, Cell>()
  for (const { cell } of targets) {
    const existing = resolveFootprintCells(cell, read, lookup)
    if (!existing || existing.cells.length <= 1) continue
    for (const c of existing.cells) {
      const k = cellKey(c)
      if (!targetKeys.has(k)) cleanup.set(k, c)
    }
  }

  const out: Change[] = []
  for (const c of cleanup.values()) {
    out.push([c, null])
  }
  for (const { cell, dx, dy, dz } of targets) {
    const filler = dx === 0 && dy === 0 && dz === 0 ? 0 : packFiller(dx, dy, dz)
    // Fluid overlay applies to the cell(s) being stamped; origin carries fluid, fillers carry matching block + rot + filler
    const encoded = formatCellState({
      name: state.name,
      rot,
      filler,
      fluid: filler === 0 ? (state.fluid ?? null) : null
    })
    out.push([cell, encoded])
  }
  return out
}

/** Build atomic Change[] for erasing one or more cells, automatically expanding any touched multi-block. */
export function buildAtomicEraseChanges(
  cells: readonly Cell[],
  read: Read,
  lookup: HitboxLookup
): Change[] {
  const seen = new Set<string>()
  const out: Change[] = []
  const erase = (c: Cell): void => {
    const k = cellKey(c)
    if (seen.has(k)) return
    seen.add(k)
    out.push([c, null])
  }
  for (const c of cells) {
    const fp = resolveFootprintCells(c, read, lookup)
    if (fp && fp.cells.length > 1) {
      for (const member of fp.cells) erase(member)
    } else {
      erase(c)
    }
  }
  return out
}

/** Stamp `state` into empty cells from `cells`, ensuring multi-block footprints fit in air without overlapping. */
export function buildAtomicAirStampChanges(
  cells: readonly Cell[],
  state: EditState,
  read: Read,
  lookup: HitboxLookup = EMPTY_HITBOX_LOOKUP,
  limit?: Box
): Change[] {
  const rot = (state.rot ?? 0) & 63
  const offsets = isEmptyBlockName(state.name)
    ? ([[0, 0, 0]] as Vec3[])
    : blockFootprint(state.name, rot, lookup)
  const insideLimit = (c: Cell): boolean =>
    !limit || c.every((v, i) => v >= limit.min[i] && v <= limit.max[i])

  if (offsets.length <= 1) {
    const encoded = formatCellState({ ...state, rot, filler: 0 })
    const out: Change[] = []
    for (const c of cells) {
      if (read(c) === null && insideLimit(c)) out.push([c, encoded])
    }
    return out
  }

  const claimed = new Set<string>()
  const out: Change[] = []
  for (const c of cells) {
    let fits = true
    const targets: { cell: Cell; dx: number; dy: number; dz: number; key: string }[] = []
    for (const [dx, dy, dz] of offsets) {
      const target: Cell = [c[0] + dx, c[1] + dy, c[2] + dz]
      const k = cellKey(target)
      if (claimed.has(k) || read(target) !== null || !insideLimit(target)) {
        fits = false
        break
      }
      targets.push({ cell: target, dx, dy, dz, key: k })
    }
    if (!fits) continue
    for (const { cell, dx, dy, dz, key: k } of targets) {
      claimed.add(k)
      const filler = dx === 0 && dy === 0 && dz === 0 ? 0 : packFiller(dx, dy, dz)
      const encoded = formatCellState({
        name: state.name,
        rot,
        filler,
        fluid: filler === 0 ? (state.fluid ?? null) : null
      })
      out.push([cell, encoded])
    }
  }
  return out
}

/** Overwrite existing cells atomically, cleaning up clobbered multi-blocks and stamping multi-block replacements. */
export function buildAtomicOverwriteChanges(
  entries: readonly { cell: Cell; to: string }[],
  read: Read,
  lookup: HitboxLookup = EMPTY_HITBOX_LOOKUP
): Change[] {
  if (!entries.length) return []
  const entryKeys = new Set(entries.map((e) => cellKey(e.cell)))
  const staged = new Map<string, string | null>()
  const claimed = new Set<string>()
  const stagedRead: Read = (c) => {
    const k = cellKey(c)
    return staged.has(k) ? staged.get(k)! : read(c)
  }

  for (const { cell, to } of entries) {
    const k = cellKey(cell)
    if (claimed.has(k)) continue
    const parsed = parseCellState(to)
    const rot = (parsed.rot ?? 0) & 63
    const offsets = isEmptyBlockName(parsed.name)
      ? ([[0, 0, 0]] as Vec3[])
      : blockFootprint(parsed.name, rot, lookup)

    if (offsets.length > 1) {
      // If replacing an existing multi-block with another multi-block and its origin is also in this batch,
      // defer to the origin so the replacement lands at the original anchor rather than a filler cell.
      const existingRaw = read(cell)
      if (existingRaw) {
        const existingParsed = parseCellState(existingRaw)
        if (existingParsed.filler) {
          const [fx, fy, fz] = unpackFiller(existingParsed.filler)
          const originKey = cellKey([cell[0] - fx, cell[1] - fy, cell[2] - fz])
          if (entryKeys.has(originKey)) continue
        }
      }
      let overlapsClaimed = false
      for (const [dx, dy, dz] of offsets) {
        if (claimed.has(cellKey([cell[0] + dx, cell[1] + dy, cell[2] + dz]))) {
          overlapsClaimed = true
          break
        }
      }
      if (overlapsClaimed) continue
    }

    const changes = buildAtomicPlaceChanges(cell, { ...parsed, rot, filler: 0 }, stagedRead, lookup)
    for (const [chCell, chVal] of changes) {
      staged.set(cellKey(chCell), chVal)
    }
    if (offsets.length > 1) {
      for (const [dx, dy, dz] of offsets) {
        claimed.add(cellKey([cell[0] + dx, cell[1] + dy, cell[2] + dz]))
      }
    }
  }

  const out: Change[] = []
  for (const [k, v] of staged) {
    const c = keyCell(k)
    if (v !== read(c)) out.push([c, v])
  }
  return out
}
