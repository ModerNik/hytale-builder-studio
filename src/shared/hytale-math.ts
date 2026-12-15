// Exact TypeScript port of Hytale 0.7.7 Rotation, RotationTuple, VariantRotation, BlockFlipType,
// BlockRotationUtil, BlockBoundingBoxes, and FillerBlockUtil math.
// Verified against lib/hyb/rotations.py, lib/hyb/fillers.py, and decompiled 0.7.7 server sources.

export type Mat3 = readonly [number, number, number, number, number, number, number, number, number]
export type Vec3 = [number, number, number]
export type HitboxBox = readonly [number, number, number, number, number, number]

export type AxisName = 'X' | 'Y' | 'Z'
export type FlipAxis = 0 | 1 | 2
export type QuarterTurn = 0 | 1 | 2 | 3

export type VariantRotationName =
  'None' | 'Wall' | 'UpDown' | 'Pipe' | 'DoublePipe' | 'NESW' | 'UpDownNESW' | 'Debug' | 'All'

export type BlockFlipTypeName = 'Orthogonal' | 'OrthogonalInverse' | 'Symmetric'

export const NO_FILLER = 0
export const UNIT_BOX: HitboxBox = [0, 0, 0, 1, 1, 1]

const COS90 = [1, 0, -1, 0] as const
const SIN90 = [0, 1, 0, -1] as const

const LOCAL_FLIP_CORRECTIONS: Record<BlockFlipTypeName, Mat3> = {
  Orthogonal: [0, 0, 1, 0, 1, 0, 1, 0, 0],
  OrthogonalInverse: [0, 0, -1, 0, 1, 0, -1, 0, 0],
  Symmetric: [-1, 0, 0, 0, 1, 0, 0, 0, 1]
}

/** Pack quarter-turn steps (0..3) into Hytale's 0..63 RotationTuple index. */
export function rotationIndex(yaw = 0, pitch = 0, roll = 0): number {
  return ((roll & 3) << 4) | ((pitch & 3) << 2) | (yaw & 3)
}

/** Unpack a 0..63 RotationTuple index into quarter-turn steps (0..3). */
export function unpackRotation(index: number): {
  yaw: QuarterTurn
  pitch: QuarterTurn
  roll: QuarterTurn
} {
  const i = index & 63
  return {
    yaw: (i & 3) as QuarterTurn,
    pitch: ((i >>> 2) & 3) as QuarterTurn,
    roll: ((i >>> 4) & 3) as QuarterTurn
  }
}

/** Compute exact integer 3x3 rotation matrix Ry(yaw) * Rx(pitch) * Rz(roll) (RotationTuple.java:112-122). */
function eulerToMatrix(yaw: number, pitch: number, roll: number): Mat3 {
  const cy = COS90[yaw & 3]
  const sy = SIN90[yaw & 3]
  const cp = COS90[pitch & 3]
  const sp = SIN90[pitch & 3]
  const cr = COS90[roll & 3]
  const sr = SIN90[roll & 3]
  return [
    cy * cr + sy * sp * sr + 0,
    -cy * sr + sy * sp * cr + 0,
    sy * cp + 0,
    cp * sr + 0,
    cp * cr + 0,
    -sp + 0,
    -sy * cr + cy * sp * sr + 0,
    sy * sr + cy * sp * cr + 0,
    cy * cp + 0
  ]
}

const MATRICES: Mat3[] = Array.from({ length: 64 }, (_, i) => {
  const { yaw, pitch, roll } = unpackRotation(i)
  return eulerToMatrix(yaw, pitch, roll)
})

/** Row-major 3x3 integer rotation matrix for a 0..63 RotationTuple index. */
export function rotationMatrix(index: number): Mat3 {
  return MATRICES[index & 63]
}

function multiply3x3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6] + 0,
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7] + 0,
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8] + 0,
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6] + 0,
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7] + 0,
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8] + 0,
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6] + 0,
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7] + 0,
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8] + 0
  ]
}

function sinToQuarter(s: number): QuarterTurn {
  if (s === -1) return 3
  if (s === 0) return 0
  if (s === 1) return 1
  throw new Error(`Invalid sin value for 90-degree rotation: ${s}`)
}

function atan2Quarter(s: number, c: number): QuarterTurn {
  if (s === 0 && c === 1) return 0
  if (s === 1 && c === 0) return 1
  if (s === 0 && c === -1) return 2
  if (s === -1 && c === 0) return 3
  throw new Error(`Invalid atan2 values for 90-degree rotation: sin=${s}, cos=${c}`)
}

/** Exact port of RotationTuple.matrixToRotationTuple (RotationTuple.java:151-165). */
export function matrixToRotationIndex(m: Mat3): number {
  const sp = -m[5]
  const pitch = sinToQuarter(sp)
  if (sp !== 1 && sp !== -1) {
    const yaw = atan2Quarter(m[2], m[8])
    const roll = atan2Quarter(m[3], m[4])
    return rotationIndex(yaw, pitch, roll)
  }
  const yaw = atan2Quarter(-m[6], m[0])
  return rotationIndex(yaw, pitch, 0)
}

/** Compose two 0..63 RotationTuple indices (a * b). */
export function composeRotation(a: number, b: number): number {
  const ia = a & 63
  const ib = b & 63
  if (ib === 0) return ia
  if (ia === 0) return ib
  return matrixToRotationIndex(multiply3x3(MATRICES[ia], MATRICES[ib]))
}

/** Rotate a vector (vx, vy, vz) by RotationTuple `index`. */
export function applyRotationVec(index: number, vx: number, vy: number, vz: number): Vec3 {
  const m = MATRICES[index & 63]
  return [
    m[0] * vx + m[1] * vy + m[2] * vz + 0,
    m[3] * vx + m[4] * vy + m[5] * vz + 0,
    m[6] * vx + m[7] * vy + m[8] * vz + 0
  ]
}

/** Rotate a unit-cell point around block center (0.5, 0.5, 0.5) matching BlockBoundingBoxes.rotate. */
export function applyRotationPoint(index: number, x: number, y: number, z: number): Vec3 {
  if ((index & 63) === 0) return [x, y, z]
  const m = MATRICES[index & 63]
  const dx = x - 0.5
  const dy = y - 0.5
  const dz = z - 0.5
  return [
    m[0] * dx + m[1] * dy + m[2] * dz + 0.5,
    m[3] * dx + m[4] * dy + m[5] * dz + 0.5,
    m[6] * dx + m[7] * dy + m[8] * dz + 0.5
  ]
}

function rotateXVec(steps: number, x: number, y: number, z: number): Vec3 {
  const s = steps & 3
  if (s === 0) return [x, y, z]
  if (s === 1) return [x, -z + 0, y]
  if (s === 2) return [x, -y + 0, -z + 0]
  return [x, z, -y + 0]
}

function rotateYVec(steps: number, x: number, y: number, z: number): Vec3 {
  const s = steps & 3
  if (s === 0) return [x, y, z]
  if (s === 1) return [z, y, -x + 0]
  if (s === 2) return [-x + 0, y, -z + 0]
  return [-z + 0, y, x]
}

function rotateZVec(steps: number, x: number, y: number, z: number): Vec3 {
  const s = steps & 3
  if (s === 0) return [x, y, z]
  if (s === 1) return [-y + 0, x, z]
  if (s === 2) return [-x + 0, -y + 0, z]
  return [y, -x + 0, z]
}

/** Normalize a raw string into one of Hytale's 9 VariantRotation values (defaults to 'None'). */
export function parseVariantRotation(value: string | null | undefined): VariantRotationName {
  if (!value) return 'None'
  const key = value.trim().toLowerCase().replace(/_/g, '')
  switch (key) {
    case 'none':
      return 'None'
    case 'wall':
      return 'Wall'
    case 'updown':
      return 'UpDown'
    case 'pipe':
      return 'Pipe'
    case 'doublepipe':
      return 'DoublePipe'
    case 'nesw':
      return 'NESW'
    case 'updownnesw':
      return 'UpDownNESW'
    case 'debug':
      return 'Debug'
    case 'all':
      return 'All'
    default:
      return 'None'
  }
}

/** Normalize a raw string into one of Hytale's 3 BlockFlipType values, or null. */
export function parseBlockFlipType(value: string | null | undefined): BlockFlipTypeName | null {
  if (!value) return null
  const key = value.trim().toLowerCase().replace(/_/g, '')
  if (key === 'orthogonal') return 'Orthogonal'
  if (key === 'orthogonalinverse') return 'OrthogonalInverse'
  if (key === 'symmetric') return 'Symmetric'
  return null
}

const DOUBLE_PIPE_X_RING = [
  rotationIndex(0, 0),
  rotationIndex(0, 1),
  rotationIndex(0, 2),
  rotationIndex(2, 1)
] as const

const DOUBLE_PIPE_Z_RING = [
  rotationIndex(0, 0),
  rotationIndex(1, 1),
  rotationIndex(0, 2),
  rotationIndex(3, 1)
] as const

const VALID_ROTATIONS: Record<VariantRotationName, readonly number[]> = {
  None: [0],
  Wall: [0, rotationIndex(1, 0)],
  UpDown: [0, rotationIndex(0, 2)],
  Pipe: [0, rotationIndex(0, 1), rotationIndex(1, 1)],
  DoublePipe: [
    0,
    rotationIndex(0, 1),
    rotationIndex(1, 1),
    rotationIndex(2, 1),
    rotationIndex(3, 1),
    rotationIndex(0, 2)
  ],
  NESW: [0, rotationIndex(1, 0), rotationIndex(2, 0), rotationIndex(3, 0)],
  UpDownNESW: [
    0,
    rotationIndex(1, 0),
    rotationIndex(2, 0),
    rotationIndex(3, 0),
    rotationIndex(0, 2),
    rotationIndex(1, 2),
    rotationIndex(2, 2),
    rotationIndex(3, 2)
  ],
  Debug: Array.from({ length: 16 }, (_, i) => i),
  All: Array.from({ length: 64 }, (_, i) => i)
}

const VALID_ROTATION_SETS: Record<VariantRotationName, ReadonlySet<number>> = {
  None: new Set(VALID_ROTATIONS.None),
  Wall: new Set(VALID_ROTATIONS.Wall),
  UpDown: new Set(VALID_ROTATIONS.UpDown),
  Pipe: new Set(VALID_ROTATIONS.Pipe),
  DoublePipe: new Set(VALID_ROTATIONS.DoublePipe),
  NESW: new Set(VALID_ROTATIONS.NESW),
  UpDownNESW: new Set(VALID_ROTATIONS.UpDownNESW),
  Debug: new Set(VALID_ROTATIONS.Debug),
  All: new Set(VALID_ROTATIONS.All)
}

/** All valid RotationTuple indices for a VariantRotation (0 is always first). */
export function validRotations(variantRotation?: string | null): readonly number[] {
  return VALID_ROTATIONS[parseVariantRotation(variantRotation)]
}

/** True when `rot` is a valid orientation for `variantRotation`. */
export function isValidRotation(rot: number, variantRotation?: string | null): boolean {
  if (!Number.isInteger(rot) || rot < 0 || rot >= 64) return false
  return VALID_ROTATION_SETS[parseVariantRotation(variantRotation)].has(rot)
}

function validatePipe(step: number): QuarterTurn {
  const s = step & 3
  return s === 0 || s === 2 ? 0 : 1
}

function cycleRing(ring: readonly number[], current: number, steps: number): number {
  const idx = ring.indexOf(current)
  return ring[((idx < 0 ? 0 : idx) + (steps & 3)) & 3]
}

/** Find a valid rotation in `variantRotation` with the exact same 3x3 matrix as `rot`, else `verifyRotation`. */
export function matchValidRotation(rot: number, variantRotation?: string | null): number {
  const vr = parseVariantRotation(variantRotation)
  const i = rot & 63
  if (VALID_ROTATION_SETS[vr].has(i)) return i
  const target = MATRICES[i]
  for (const cand of VALID_ROTATIONS[vr]) {
    const m = MATRICES[cand]
    if (
      m[0] === target[0] &&
      m[1] === target[1] &&
      m[2] === target[2] &&
      m[3] === target[3] &&
      m[4] === target[4] &&
      m[5] === target[5] &&
      m[6] === target[6] &&
      m[7] === target[7] &&
      m[8] === target[8]
    ) {
      return cand
    }
  }
  return verifyRotation(i, vr)
}

/** Exact port of VariantRotation.verify (VariantRotation.java / rotations.py:529-551). */
export function verifyRotation(rot: number, variantRotation?: string | null): number {
  const vr = parseVariantRotation(variantRotation)
  const { yaw, pitch } = unpackRotation(rot)
  switch (vr) {
    case 'None':
      return 0
    case 'Wall':
      return yaw === 1 || yaw === 3 ? rotationIndex(1, 0) : 0
    case 'UpDown':
      return pitch === 2 ? rotationIndex(0, 2) : 0
    case 'Pipe':
      return pitch === 1 || pitch === 3
        ? rotationIndex(validatePipe(yaw), validatePipe(pitch))
        : rotationIndex(0, validatePipe(pitch))
    case 'DoublePipe':
      if (pitch === 2) return rotationIndex(0, 2)
      if (pitch === 1) return rotationIndex(yaw, 1)
      if (pitch === 3) return rotationIndex((yaw + 2) & 3, 1)
      return 0
    case 'NESW':
      return rotationIndex(yaw, 0)
    case 'UpDownNESW':
      return pitch === 2 ? rotationIndex(yaw, 2) : rotationIndex(yaw, 0)
    case 'Debug':
      return rotationIndex(yaw, pitch)
    case 'All':
      return rot & 63
  }
}

/** Exact port of BlockRotationUtil.getRotated (BlockRotationUtil.java:45-73 / rotations.py:617-638). */
export function rotateRotation(
  rot: number,
  axis: AxisName,
  turnsCCW: number,
  variantRotation: string | null | undefined = 'All'
): number {
  const vr = parseVariantRotation(variantRotation)
  const { yaw, pitch, roll } = unpackRotation(rot)
  const r = ((turnsCCW % 4) + 4) & 3
  const keptRoll = vr === 'All' ? roll : 0
  if (axis === 'Y') {
    return verifyRotation(rotationIndex((yaw + r) & 3, pitch, keptRoll), vr)
  }
  const pair = rotationIndex(yaw, pitch, keptRoll)
  if (axis === 'X') {
    switch (vr) {
      case 'None':
        return 0
      case 'Wall':
      case 'NESW':
        return pair
      case 'DoublePipe':
        if ((yaw === 1 || yaw === 3) && pitch === 1) return pair
        return cycleRing(DOUBLE_PIPE_X_RING, pair, r)
      default:
        return rotationIndex(yaw, (pitch + r) & 3, keptRoll)
    }
  }
  // axis === 'Z'
  switch (vr) {
    case 'None':
      return 0
    case 'Wall':
    case 'NESW':
    case 'Debug':
    case 'All':
      return pair
    case 'UpDown':
      return ((pitch + r) & 3) === 2 ? rotationIndex(yaw, 2) : rotationIndex(yaw, 0)
    case 'Pipe': {
      if (yaw === 0 && pitch === 1) return pair
      const ny = (yaw + r) & 3
      return ny === 0 || ny === 2 ? 0 : rotationIndex(1, 1)
    }
    case 'DoublePipe':
      if (yaw !== 0 || (pitch !== 1 && pitch !== 3)) return cycleRing(DOUBLE_PIPE_Z_RING, pair, r)
      return pair
    case 'UpDownNESW':
      return ((pitch + r) & 3) === 2 ? rotationIndex(yaw, 2) : pair
  }
}

/** Exact port of BlockRotationUtil.getFlipped (BlockRotationUtil.java:19-42 / rotations.py:582-614). */
export function flipRotation(
  rot: number,
  flipType: string | null | undefined,
  axis: AxisName
): number {
  const { yaw, pitch, roll } = unpackRotation(rot)
  const ft = parseBlockFlipType(flipType)
  if (ft === null) {
    if (axis === 'X') return rotationIndex(-yaw & 3, pitch, -roll & 3)
    if (axis === 'Y') return rotationIndex(yaw, (pitch + 2) & 3, -roll & 3)
    return rotationIndex(-yaw & 3, -pitch & 3, roll)
  }
  const m = [...MATRICES[rot & 63]]
  const rowOffset = axis === 'X' ? 0 : axis === 'Y' ? 3 : 6
  m[rowOffset] = -m[rowOffset] + 0
  m[rowOffset + 1] = -m[rowOffset + 1] + 0
  m[rowOffset + 2] = -m[rowOffset + 2] + 0
  return matrixToRotationIndex(multiply3x3(m as unknown as Mat3, LOCAL_FLIP_CORRECTIONS[ft]))
}

/** Exact port of BlockBoundingBoxes.rotate (BlockBoundingBoxes.java:170-290 / rotations.py:677-726). */
export function rotateBox(box: HitboxBox, rot: number): HitboxBox {
  const { yaw, pitch, roll } = unpackRotation(rot)
  let [x0, y0, z0, x1, y1, z1] = box

  if (roll === 1) {
    ;[x0, y0] = [1 - y0, x0]
    ;[x1, y1] = [1 - y1, x1]
  } else if (roll === 2) {
    ;[x0, y0] = [1 - x0, 1 - y0]
    ;[x1, y1] = [1 - x1, 1 - y1]
  } else if (roll === 3) {
    ;[x0, y0] = [y0, 1 - x0]
    ;[x1, y1] = [y1, 1 - x1]
  }

  if (pitch === 1) {
    ;[y0, z0] = [1 - z0, y0]
    ;[y1, z1] = [1 - z1, y1]
  } else if (pitch === 2) {
    ;[y0, z0] = [1 - y0, 1 - z0]
    ;[y1, z1] = [1 - y1, 1 - z1]
  } else if (pitch === 3) {
    ;[y0, z0] = [z0, 1 - y0]
    ;[y1, z1] = [z1, 1 - y1]
  }

  if (yaw === 1) {
    ;[x0, z0] = [z0, 1 - x0]
    ;[x1, z1] = [z1, 1 - x1]
  } else if (yaw === 2) {
    ;[x0, z0] = [1 - x0, 1 - z0]
    ;[x1, z1] = [1 - x1, 1 - z1]
  } else if (yaw === 3) {
    ;[x0, z0] = [1 - z0, x0]
    ;[x1, z1] = [1 - z1, x1]
  }

  return [
    Math.min(x0, x1),
    Math.min(y0, y1),
    Math.min(z0, z1),
    Math.max(x0, x1),
    Math.max(y0, y1),
    Math.max(z0, z1)
  ]
}

export function rotatedBoxes(baseBoxes: readonly HitboxBox[] | undefined, rot = 0): HitboxBox[] {
  if (!baseBoxes?.length) return [UNIT_BOX]
  if ((rot & 63) === 0) {
    return baseBoxes.map((b) => [
      Math.min(b[0], b[3]),
      Math.min(b[1], b[4]),
      Math.min(b[2], b[5]),
      Math.max(b[0], b[3]),
      Math.max(b[1], b[4]),
      Math.max(b[2], b[5])
    ])
  }
  return baseBoxes.map((b) => rotateBox(b, rot))
}

export function unionBox(boxes: readonly HitboxBox[]): HitboxBox {
  if (!boxes.length) return UNIT_BOX
  let x0 = Infinity
  let y0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  let z1 = -Infinity
  for (const b of boxes) {
    if (b[0] < x0) x0 = b[0]
    if (b[1] < y0) y0 = b[1]
    if (b[2] < z0) z0 = b[2]
    if (b[3] > x1) x1 = b[3]
    if (b[4] > y1) y1 = b[4]
    if (b[5] > z1) z1 = b[5]
  }
  return [x0, y0, z0, x1, y1, z1]
}

/** Pack signed 5-bit filler offset (dx, dy, dz in -16..15) matching Hytale FillerBlockUtil.pack. */
export function packFiller(dx: number, dy: number, dz: number): number {
  return (dx & 31) | ((dz & 31) << 5) | ((dy & 31) << 10)
}

const sign5 = (n: number): number => (n & 16 ? n - 32 : n)

/** Unpack a 15-bit filler code into signed (dx, dy, dz) offset from origin to filler cell. */
export function unpackFiller(packed: number): Vec3 {
  return [sign5(packed & 31), sign5((packed >>> 10) & 31), sign5((packed >>> 5) & 31)]
}

/** Rotate a packed filler offset around one axis (BlockRotationUtil.java:98-104). */
export function rotateFiller(filler: number, axis: AxisName, turnsCCW: number): number {
  if (filler === NO_FILLER) return NO_FILLER
  const r = ((turnsCCW % 4) + 4) & 3
  if (r === 0) return filler
  const [dx, dy, dz] = unpackFiller(filler)
  const [nx, ny, nz] =
    axis === 'X'
      ? rotateXVec(r, dx, dy, dz)
      : axis === 'Y'
        ? rotateYVec(r, dx, dy, dz)
        : rotateZVec(r, dx, dy, dz)
  return packFiller(nx, ny, nz)
}

function firstCell(minVal: number, threshold = 0): number {
  let cell = Math.trunc(minVal)
  if (cell - minVal > threshold) cell -= 1
  return cell
}

function lastCell(minVal: number, maxVal: number, threshold = 0): number {
  const first = firstCell(minVal, threshold)
  let end = Math.trunc(maxVal)
  if (maxVal - end > threshold) end += 1
  return first + Math.max(end - first, 1) - 1
}

/** Exact port of BlockRotationUtil.getFlippedFiller (BlockRotationUtil.java:75-96 / fillers.py:146-164). */
export function flipFiller(
  filler: number,
  axis: AxisName,
  fromBoxes: readonly HitboxBox[],
  toBoxes: readonly HitboxBox[]
): number {
  const fromBB = unionBox(fromBoxes)
  const toBB = unionBox(toBoxes)
  const fMin: Vec3 = [firstCell(fromBB[0]), firstCell(fromBB[1]), firstCell(fromBB[2])]
  const fMax: Vec3 = [
    lastCell(fromBB[0], fromBB[3]),
    lastCell(fromBB[1], fromBB[4]),
    lastCell(fromBB[2], fromBB[5])
  ]
  const tMin: Vec3 = [firstCell(toBB[0]), firstCell(toBB[1]), firstCell(toBB[2])]
  const [dx, dy, dz] = unpackFiller(filler)
  const flipOff = (off: number, f0: number, f1: number, t0: number, mirrored: boolean): number =>
    mirrored ? t0 + f1 - off : t0 + off - f0
  return packFiller(
    flipOff(dx, fMin[0], fMax[0], tMin[0], axis === 'X'),
    flipOff(dy, fMin[1], fMax[1], tMin[1], axis === 'Y'),
    flipOff(dz, fMin[2], fMax[2], tMin[2], axis === 'Z')
  )
}

/** All occupied `(dx, dy, dz)` cell offsets for `baseBoxes` at `rot` (`[0, 0, 0]` always first). */
export function footprintOffsets(baseBoxes: readonly HitboxBox[] | undefined, rot = 0): Vec3[] {
  if (!baseBoxes?.length) return [[0, 0, 0]]
  const bb = unionBox(rotatedBoxes(baseBoxes, rot))
  const minX = firstCell(bb[0])
  const minY = firstCell(bb[1])
  const minZ = firstCell(bb[2])
  const maxX = lastCell(bb[0], bb[3])
  const maxY = lastCell(bb[1], bb[4])
  const maxZ = lastCell(bb[2], bb[5])

  const out: Vec3[] = []
  let hasOrigin = false
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        if (x === 0 && y === 0 && z === 0) hasOrigin = true
        else out.push([x, y, z])
      }
    }
  }
  return hasOrigin ? [[0, 0, 0], ...out] : out.length ? out : [[0, 0, 0]]
}

/** Inclusive `[min, max]` offset bounds around origin for a rotated hitbox. */
export function footprintBounds(
  baseBoxes: readonly HitboxBox[] | undefined,
  rot = 0
): { min: Vec3; max: Vec3 } {
  const offsets = footprintOffsets(baseBoxes, rot)
  let minX = 0
  let minY = 0
  let minZ = 0
  let maxX = 0
  let maxY = 0
  let maxZ = 0
  for (const [dx, dy, dz] of offsets) {
    if (dx < minX) minX = dx
    if (dy < minY) minY = dy
    if (dz < minZ) minZ = dz
    if (dx > maxX) maxX = dx
    if (dy > maxY) maxY = dy
    if (dz > maxZ) maxZ = dz
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

const STATE_MARKER = '_State_Definitions_'

/** Synthesize Hytale's state block ID (`*<BaseId>_State_Definitions_<StateName>`). */
export function stateBlockId(baseId: string, stateName: string | null | undefined): string {
  if (!stateName || stateName === 'default') return baseId
  return `*${baseId}${STATE_MARKER}${stateName}`
}

/** Split a Hytale block ID into `{ baseId, stateName }`. */
export function splitStateBlockId(id: string): { baseId: string; stateName: string | null } {
  if (id.startsWith('*')) {
    const idx = id.indexOf(STATE_MARKER)
    if (idx > 1) {
      return {
        baseId: id.slice(1, idx),
        stateName: id.slice(idx + STATE_MARKER.length) || null
      }
    }
  }
  return { baseId: id, stateName: null }
}
