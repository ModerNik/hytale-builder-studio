// Turning and flipping Hytale block cell states (DESIGN › Transform handles):
// Exact port of Hytale 0.7.7 BlockRotationUtil + BlockFlipType + FillerBlockUtil.
import type { BlockInfo, HitboxBox } from '@shared/api'
import { formatCellState, isEmptyBlockName, parseCellState } from '@shared/hytale-edits'
import {
  flipFiller,
  flipRotation,
  footprintOffsets,
  matchValidRotation,
  parseVariantRotation,
  rotateFiller,
  rotateRotation,
  rotatedBoxes,
  rotationIndex,
  splitStateBlockId,
  type AxisName,
  type FlipAxis
} from '@shared/hytale-math'

export type { FlipAxis }

/** Optional catalog metadata so turn/flip enforce each block's exact VariantRotation, BlockFlipType, and HitboxType. */
export interface BlockMetaLookup {
  byId?: ReadonlyMap<string, BlockInfo>
  hitboxes?: Readonly<Record<string, readonly HitboxBox[]>>
}

const AXES: readonly AxisName[] = ['X', 'Y', 'Z']

function lookupMeta(
  blockId: string,
  meta?: BlockMetaLookup
): {
  variantRotation: string
  flipType: string
  boxes: readonly HitboxBox[] | undefined
} {
  const { baseId } = splitStateBlockId(blockId)
  const info = meta?.byId?.get(baseId) ?? meta?.byId?.get(blockId)
  const hitboxType = info?.hitboxType
  const boxes = hitboxType && meta?.hitboxes ? meta.hitboxes[hitboxType] : undefined
  return {
    variantRotation: info?.variantRotation ?? 'All',
    flipType: info?.flipType ?? 'Symmetric',
    boxes
  }
}

/** The cell state turned `turns` quarter turns clockwise (seen from above). */
export function turnState(state: string, turns: number, meta?: BlockMetaLookup): string {
  const k = ((turns % 4) + 4) & 3
  if (!k) return state
  const cell = parseCellState(state)
  if (isEmptyBlockName(cell.name)) return state

  // Editor `turns` is CW seen from +Y; Hytale Rotation yaw is CCW around +Y.
  const ccw = (4 - k) & 3
  const { variantRotation } = lookupMeta(cell.name, meta)
  const rot = rotateRotation(cell.rot ?? 0, 'Y', ccw, variantRotation)
  const filler = cell.filler ? rotateFiller(cell.filler, 'Y', ccw) : 0
  return formatCellState({ ...cell, rot, filler }) ?? state
}

/** The cell state mirrored across `axis` (0 = X, 1 = Y, 2 = Z). */
export function flipState(state: string, axis: FlipAxis, meta?: BlockMetaLookup): string {
  const cell = parseCellState(state)
  if (isEmptyBlockName(cell.name)) return state

  const axisName = AXES[axis]
  const oldRot = cell.rot ?? 0
  const { variantRotation, flipType, boxes } = lookupMeta(cell.name, meta)
  const rawFlip = flipRotation(oldRot, flipType, axisName)
  const vr = parseVariantRotation(variantRotation)
  const newRot =
    axisName === 'Y' && vr === 'UpDown'
      ? oldRot === rotationIndex(0, 2)
        ? 0
        : rotationIndex(0, 2)
      : matchValidRotation(rawFlip, vr)

  let filler = cell.filler ?? 0
  if (boxes?.length && footprintOffsets(boxes, oldRot).length > 1) {
    filler = flipFiller(filler, axisName, rotatedBoxes(boxes, oldRot), rotatedBoxes(boxes, newRot))
  } else if (filler !== 0) {
    // Fallback when hitbox metadata isn't provided: mirror offset sign directly along axis.
    filler = flipFiller(filler, axisName, [[0, 0, 0, 1, 1, 1]], [[0, 0, 0, 1, 1, 1]])
  }

  return formatCellState({ ...cell, rot: newRot, filler }) ?? state
}
