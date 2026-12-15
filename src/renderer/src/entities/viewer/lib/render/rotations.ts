// Exact TypeScript port of Hytale 0.7.7 Rotation & RotationTuple 3x3 matrix math.
// Verified against Rotation.java, RotationTuple.java, BlockBoundingBoxes.java, and lib/hyb/rotations.py.

export type Mat3 = readonly [number, number, number, number, number, number, number, number, number]

const COS90 = [1, 0, -1, 0] as const
const SIN90 = [0, 1, 0, -1] as const

/** Pack 90-degree quarter-turn steps (0..3) into Hytale's 0..63 RotationTuple index. */
export function rotationIndex(yaw = 0, pitch = 0, roll = 0): number {
  return ((roll & 3) << 4) | ((pitch & 3) << 2) | (yaw & 3)
}

/** Unpack a 0..63 RotationTuple index into quarter-turn steps (0..3). */
export function unpackRotation(index: number): { yaw: number; pitch: number; roll: number } {
  const i = index & 63
  return {
    yaw: i & 3,
    pitch: (i >>> 2) & 3,
    roll: (i >>> 4) & 3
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

/** Rotate a vector (vx, vy, vz) by RotationTuple `index`. */
export function applyRotationVec(
  index: number,
  vx: number,
  vy: number,
  vz: number
): [number, number, number] {
  const m = MATRICES[index & 63]
  return [
    m[0] * vx + m[1] * vy + m[2] * vz + 0,
    m[3] * vx + m[4] * vy + m[5] * vz + 0,
    m[6] * vx + m[7] * vy + m[8] * vz + 0
  ]
}

/** Rotate a unit-cell point around block center (0.5, 0.5, 0.5) matching BlockBoundingBoxes.rotate. */
export function applyRotationPoint(
  index: number,
  x: number,
  y: number,
  z: number
): [number, number, number] {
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

/** Map a cardinal unit normal to DIRS index: 0=up(+Y), 1=down(-Y), 2=north(-Z), 3=south(+Z), 4=west(-X), 5=east(+X). */
export function cardinalDirIndex(nx: number, ny: number, nz: number): number {
  if (ny > 0.5) return 0
  if (ny < -0.5) return 1
  if (nz < -0.5) return 2
  if (nz > 0.5) return 3
  if (nx < -0.5) return 4
  return 5
}
