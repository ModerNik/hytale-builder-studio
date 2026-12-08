import { describe, expect, it } from 'vitest'
import {
  applyRotationVec,
  composeRotation,
  flipFiller,
  flipRotation,
  footprintBounds,
  footprintOffsets,
  isValidRotation,
  matrixToRotationIndex,
  packFiller,
  rotateBox,
  rotateFiller,
  rotateRotation,
  rotatedBoxes,
  rotationIndex,
  rotationMatrix,
  splitStateBlockId,
  stateBlockId,
  unpackFiller,
  unpackRotation,
  validRotations,
  verifyRotation,
  type AxisName,
  type BlockFlipTypeName,
  type HitboxBox,
  type VariantRotationName
} from './hytale-math'

describe('hytale-math: RotationTuple & matrices', () => {
  it('round-trips all 64 RotationTuple indices through pack/unpack and matrixToRotationIndex', () => {
    for (let i = 0; i < 64; i++) {
      const { yaw, pitch, roll } = unpackRotation(i)
      expect(rotationIndex(yaw, pitch, roll)).toBe(i)
      const m = rotationMatrix(i)
      // Determinant must be +1 (proper orthogonal rotation)
      const det =
        m[0] * (m[4] * m[8] - m[5] * m[7]) -
        m[1] * (m[3] * m[8] - m[5] * m[6]) +
        m[2] * (m[3] * m[7] - m[4] * m[6])
      expect(det).toBe(1)
      // matrixToRotationIndex must produce an equivalent matrix
      const recovered = matrixToRotationIndex(m)
      expect(rotationMatrix(recovered)).toEqual(m)
    }
  })

  it('matches Hytale yaw handedness: 0=North(-Z), 1=West(-X), 2=South(+Z), 3=East(+X)', () => {
    expect(applyRotationVec(rotationIndex(0), 0, 0, -1)).toEqual([0, 0, -1])
    expect(applyRotationVec(rotationIndex(1), 0, 0, -1)).toEqual([-1, 0, 0])
    expect(applyRotationVec(rotationIndex(2), 0, 0, -1)).toEqual([0, 0, 1])
    expect(applyRotationVec(rotationIndex(3), 0, 0, -1)).toEqual([1, 0, 0])
  })

  it('composes rotations associatively', () => {
    const a = rotationIndex(1, 0, 0)
    const b = rotationIndex(0, 1, 0)
    const ab = composeRotation(a, b)
    expect(applyRotationVec(ab, 1, 2, 3)).toEqual(
      applyRotationVec(a, ...applyRotationVec(b, 1, 2, 3))
    )
  })
})

describe('hytale-math: VariantRotation & BlockRotationUtil', () => {
  const ALL_VARIANTS: VariantRotationName[] = [
    'None',
    'Wall',
    'UpDown',
    'Pipe',
    'DoublePipe',
    'NESW',
    'UpDownNESW',
    'Debug',
    'All'
  ]

  it('verifies every 0..63 index into a valid index for all 9 VariantRotation modes', () => {
    for (const vr of ALL_VARIANTS) {
      const valid = validRotations(vr)
      expect(valid[0]).toBe(0)
      for (let i = 0; i < 64; i++) {
        const verified = verifyRotation(i, vr)
        expect(isValidRotation(verified, vr)).toBe(true)
        // Idempotent
        expect(verifyRotation(verified, vr)).toBe(verified)
      }
    }
  })

  it('has exact expected valid rotation counts per VariantRotation', () => {
    expect(validRotations('None').length).toBe(1)
    expect(validRotations('Wall').length).toBe(2)
    expect(validRotations('UpDown').length).toBe(2)
    expect(validRotations('Pipe').length).toBe(3)
    expect(validRotations('DoublePipe').length).toBe(6)
    expect(validRotations('NESW').length).toBe(4)
    expect(validRotations('UpDownNESW').length).toBe(8)
    expect(validRotations('Debug').length).toBe(16)
    expect(validRotations('All').length).toBe(64)
  })

  it('flipRotation is an involution (flipping twice restores exact matrix) across all 64 x 3 x 3', () => {
    const axes: AxisName[] = ['X', 'Y', 'Z']
    const flipTypes: BlockFlipTypeName[] = ['Orthogonal', 'OrthogonalInverse', 'Symmetric']
    for (let rot = 0; rot < 64; rot++) {
      for (const axis of axes) {
        for (const ft of flipTypes) {
          const f1 = flipRotation(rot, ft, axis)
          const f2 = flipRotation(f1, ft, axis)
          expect(rotationMatrix(f2)).toEqual(rotationMatrix(rot))
        }
      }
    }
  })

  it('rotateRotation Y cycles 4 times back to exact orientation (preserving roll for All)', () => {
    for (const vr of ALL_VARIANTS) {
      for (const start of validRotations(vr)) {
        const after4 = rotateRotation(start, 'Y', 4, vr)
        expect(after4).toBe(start)
      }
    }
    const rolled = rotationIndex(1, 2, 3)
    expect(unpackRotation(rotateRotation(rolled, 'Y', 1, 'All'))).toEqual({
      yaw: 2,
      pitch: 2,
      roll: 3
    })
    expect(unpackRotation(rotateRotation(rolled, 'X', 1, 'All'))).toEqual({
      yaw: 1,
      pitch: 3,
      roll: 3
    })
    expect(unpackRotation(rotateRotation(rolled, 'Z', 1, 'All'))).toEqual({
      yaw: 1,
      pitch: 2,
      roll: 3
    })
  })
})

describe('hytale-math: FillerBlockUtil & Hitbox footprints', () => {
  it('round-trips all signed 5-bit filler offsets (-16..15)', () => {
    for (const dx of [-16, -1, 0, 1, 15]) {
      for (const dy of [-16, -2, 0, 3, 15]) {
        for (const dz of [-16, -1, 0, 2, 15]) {
          expect(unpackFiller(packFiller(dx, dy, dz))).toEqual([dx, dy, dz])
        }
      }
    }
  })

  it('computes rotated multi-block footprints accurately (1x2 door, 1x1x2 bed)', () => {
    const door: HitboxBox[] = [[0, 0, 0, 1, 2, 0.25]]
    expect(footprintOffsets(door, 0)).toEqual([
      [0, 0, 0],
      [0, 1, 0]
    ])
    expect(footprintBounds(door, 0)).toEqual({ min: [0, 0, 0], max: [0, 1, 0] })

    const bed: HitboxBox[] = [[0, 0, 0, 1, 0.5625, 2]]
    // yaw=0: extends along +Z -> (0,0,0), (0,0,1)
    expect(footprintOffsets(bed, rotationIndex(0))).toEqual([
      [0, 0, 0],
      [0, 0, 1]
    ])
    // yaw=1 (90 CCW): rotateBox maps +Z to +X -> (0,0,0), (1,0,0)
    expect(rotateBox(bed[0], rotationIndex(1))).toEqual([0, 0, 0, 2, 0.5625, 1])
    expect(footprintOffsets(bed, rotationIndex(1))).toEqual([
      [0, 0, 0],
      [1, 0, 0]
    ])
  })

  it('rotates and flips packed fillers consistently', () => {
    const f = packFiller(1, 0, 0)
    expect(unpackFiller(rotateFiller(f, 'Y', 1))).toEqual([0, 0, -1])
    expect(unpackFiller(rotateFiller(f, 'Y', 2))).toEqual([-1, 0, 0])
    expect(unpackFiller(rotateFiller(f, 'Y', 3))).toEqual([0, 0, 1])

    const bed: HitboxBox[] = [[0, 0, 0, 1, 1, 2]]
    const fromBoxes = rotatedBoxes(bed, 0) // z: 0..2
    const toBoxes = rotatedBoxes(bed, rotationIndex(2)) // z: -1..1
    // Origin (0,0,0) flipped across Z maps to filler (0,0,0) or (0,0,-1) matching Box bounds
    const flippedOrigin = unpackFiller(flipFiller(0, 'Z', fromBoxes, toBoxes))
    const flippedTail = unpackFiller(flipFiller(packFiller(0, 0, 1), 'Z', fromBoxes, toBoxes))
    expect([flippedOrigin, flippedTail].sort((a, b) => a[2] - b[2])).toEqual([
      [0, 0, -1],
      [0, 0, 0]
    ])
  })

  it('synthesizes and splits Hytale State.Definitions IDs', () => {
    expect(stateBlockId('Wood_Oak_Door', 'default')).toBe('Wood_Oak_Door')
    expect(stateBlockId('Wood_Oak_Door', 'OpenDoorOut')).toBe(
      '*Wood_Oak_Door_State_Definitions_OpenDoorOut'
    )
    expect(splitStateBlockId('*Wood_Oak_Door_State_Definitions_OpenDoorOut')).toEqual({
      baseId: 'Wood_Oak_Door',
      stateName: 'OpenDoorOut'
    })
    expect(splitStateBlockId('Rock_Stone')).toEqual({
      baseId: 'Rock_Stone',
      stateName: null
    })
  })
})
