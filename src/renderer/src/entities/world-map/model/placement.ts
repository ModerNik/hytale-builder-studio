// Pure placement & ground-stat maths for the 3D World Map (Scout Terrain & Place Build modes).
import type { WorldDimension, WorldInfo } from '@shared/api'
import { normalizeBox } from '@shared/placement'
import type { Box2D, RotationDeg, Vec3 } from './types'

export {
  boxDimensions,
  buildBoxFromOrigin,
  computeGroundStats,
  normalizeBox,
  originFromArea,
  rotatedFootprint
} from '@shared/placement'

export function boxWithMargin(box: Box2D, margin: number): Box2D {
  const [x1, z1, x2, z2] = normalizeBox(box)
  const m = Math.max(0, Math.round(margin))
  return [x1 - m, z1 - m, x2 + m, z2 + m]
}

export function formatOriginLine([x, y, z]: Vec3): string {
  return `ORIGIN = (${x}, ${y}, ${z})`
}

export function nudgeBox(box: Box2D, dx: number, dz: number): Box2D {
  const [x1, z1, x2, z2] = normalizeBox(box)
  return [x1 + dx, z1 + dz, x2 + dx, z2 + dz]
}

export function nudgeOrigin([x, y, z]: Vec3, dx: number, dy: number, dz: number): Vec3 {
  return [x + dx, y + dy, z + dz]
}

export function nextRotation(current: RotationDeg, delta: 90 | -90): RotationDeg {
  return ((((current + delta) % 360) + 360) % 360) as RotationDeg
}

/** World-space Y clip ceiling and local cap layer for slicing a placed build; null when unclipped. */
export function buildClipSlice(
  originY: number,
  clipY: number | null,
  buildHeight: number
): { worldTopY: number; capLayer: number } | null {
  if (clipY === null || !Number.isFinite(clipY) || buildHeight <= 1) return null
  const maxLayer = buildHeight - 1
  const capLayer = Math.max(0, Math.min(maxLayer, Math.floor(clipY)))
  if (capLayer >= maxLayer) return null
  return { worldTopY: originY + capLayer + 1.001, capLayer }
}

export function centeredBox(cx: number, cz: number, width: number, depth: number): Box2D {
  const w = Math.max(1, Math.round(width))
  const d = Math.max(1, Math.round(depth))
  const x1 = Math.round(cx - w / 2)
  const z1 = Math.round(cz - d / 2)
  return [x1, z1, x1 + w - 1, z1 + d - 1]
}

function hasNearbyRegion(regs: [number, number][] | undefined, x: number, z: number): boolean {
  if (!regs || regs.length === 0) return false
  const rx = Math.floor(x / 512)
  const rz = Math.floor(z / 512)
  return regs.some(([a, b]) => Math.abs(a - rx) <= 1 && Math.abs(b - rz) <= 1)
}

/** Pick an initial camera/placement anchor that lands on populated terrain when available. */
export function defaultAnchor(info: WorldInfo, dim: WorldDimension): Vec3 {
  const regs = info.regions[dim]
  if (
    info.player &&
    info.playerDimension === dim &&
    hasNearbyRegion(regs, info.player[0], info.player[2])
  ) {
    return [...info.player]
  }
  if (dim === 'overworld' && info.spawn && hasNearbyRegion(regs, info.spawn[0], info.spawn[2])) {
    return [...info.spawn]
  }
  if (regs && regs.length > 0) {
    // Pick the region closest to (0, 0)
    const best = [...regs].sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]))[0]
    return [best[0] * 512 + 256, 68, best[1] * 512 + 256]
  }
  if (info.player && info.playerDimension === dim) return [...info.player]
  if (dim === 'overworld' && info.spawn) return [...info.spawn]
  return [0, 68, 0]
}
