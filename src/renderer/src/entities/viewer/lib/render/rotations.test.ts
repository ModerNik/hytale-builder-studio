import { describe, expect, it } from 'vitest'
import {
  applyRotationPoint,
  applyRotationVec,
  cardinalDirIndex,
  rotationIndex,
  rotationMatrix,
  unpackRotation
} from './rotations'

function rotateX(step: number, x: number, y: number, z: number): [number, number, number] {
  if (step === 0) return [x, y, z]
  if (step === 1) return [x, -z, y]
  if (step === 2) return [x, -y, -z]
  return [x, z, -y]
}

function rotateY(step: number, x: number, y: number, z: number): [number, number, number] {
  if (step === 0) return [x, y, z]
  if (step === 1) return [z, y, -x]
  if (step === 2) return [-x, y, -z]
  return [-z, y, x]
}

function rotateZ(step: number, x: number, y: number, z: number): [number, number, number] {
  if (step === 0) return [x, y, z]
  if (step === 1) return [-y, x, z]
  if (step === 2) return [-x, -y, z]
  return [y, -x, z]
}

describe('Hytale RotationTuple math', () => {
  it('packs and unpacks all 64 RotationTuple indices bijectively', () => {
    for (let roll = 0; roll < 4; roll++) {
      for (let pitch = 0; pitch < 4; pitch++) {
        for (let yaw = 0; yaw < 4; yaw++) {
          const idx = rotationIndex(yaw, pitch, roll)
          expect(idx).toBe(roll * 16 + pitch * 4 + yaw)
          expect(unpackRotation(idx)).toEqual({ yaw, pitch, roll })
        }
      }
    }
  })

  it('produces proper orthogonal matrices matching sequential roll -> pitch -> yaw for all 64 tuples', () => {
    for (let idx = 0; idx < 64; idx++) {
      const m = rotationMatrix(idx)
      // M^T * M = I
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const dot = m[r] * m[c] + m[3 + r] * m[3 + c] + m[6 + r] * m[6 + c]
          expect(dot).toBe(r === c ? 1 : 0)
        }
      }
      // det(M) = +1
      const det =
        m[0] * (m[4] * m[8] - m[5] * m[7]) -
        m[1] * (m[3] * m[8] - m[5] * m[6]) +
        m[2] * (m[3] * m[7] - m[4] * m[6])
      expect(det).toBe(1)

      // Matches sequential Rotation.java rotateZ(roll) -> rotateX(pitch) -> rotateY(yaw)
      const { yaw, pitch, roll } = unpackRotation(idx)
      const [vx, vy, vz] = [2, -3, 5]
      const expected = rotateY(yaw, ...rotateX(pitch, ...rotateZ(roll, vx, vy, vz)))
      expect(applyRotationVec(idx, vx, vy, vz)).toEqual(expected)
    }
  })

  it('maps North (-Z) to Hytale yaw directions (None=N, 90=W, 180=S, 270=E)', () => {
    expect(applyRotationVec(rotationIndex(0, 0, 0), 0, 0, -1)).toEqual([0, 0, -1])
    expect(applyRotationVec(rotationIndex(1, 0, 0), 0, 0, -1)).toEqual([-1, 0, 0])
    expect(applyRotationVec(rotationIndex(2, 0, 0), 0, 0, -1)).toEqual([0, 0, 1])
    expect(applyRotationVec(rotationIndex(3, 0, 0), 0, 0, -1)).toEqual([1, 0, 0])
  })

  it('pivots unit-cell points around (0.5, 0.5, 0.5) and maps cardinal directions', () => {
    expect(applyRotationPoint(rotationIndex(1, 0, 0), 0, 0, 0)).toEqual([0, 0, 1])
    expect(applyRotationPoint(rotationIndex(2, 0, 0), 0, 1, 0)).toEqual([1, 1, 1])
    expect(cardinalDirIndex(0, 1, 0)).toBe(0)
    expect(cardinalDirIndex(0, -1, 0)).toBe(1)
    expect(cardinalDirIndex(0, 0, -1)).toBe(2)
    expect(cardinalDirIndex(0, 0, 1)).toBe(3)
    expect(cardinalDirIndex(-1, 0, 0)).toBe(4)
    expect(cardinalDirIndex(1, 0, 0)).toBe(5)
  })
})
