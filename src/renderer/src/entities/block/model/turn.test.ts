import { describe, expect, it } from 'vitest'
import type { BlockInfo, HitboxBox } from '@shared/api'
import { packFiller, rotationIndex } from '@shared/hytale-math'
import { flipState, turnState, type BlockMetaLookup } from './turn'

const mk = (id: string, extra: Partial<BlockInfo>): BlockInfo => ({
  id,
  label: id,
  props: [],
  defaults: {},
  ...extra
})

const META: BlockMetaLookup = {
  byId: new Map([
    ['Rock_Stone', mk('Rock_Stone', { variantRotation: 'None', flipType: 'Symmetric' })],
    [
      'Wood_Oak_Stairs',
      mk('Wood_Oak_Stairs', { variantRotation: 'UpDownNESW', flipType: 'Symmetric' })
    ],
    ['Wood_Oak_Wall', mk('Wood_Oak_Wall', { variantRotation: 'Wall', flipType: 'Symmetric' })],
    ['Wood_Oak_Beam', mk('Wood_Oak_Beam', { variantRotation: 'Pipe', flipType: 'Symmetric' })],
    ['Corner_Block', mk('Corner_Block', { variantRotation: 'NESW', flipType: 'Orthogonal' })],
    [
      'Furniture_Bed',
      mk('Furniture_Bed', {
        variantRotation: 'NESW',
        flipType: 'Symmetric',
        hitboxType: 'Bed_1x1x2'
      })
    ]
  ]),
  hitboxes: {
    Bed_1x1x2: [[0, 0, 0, 1, 1, 2]] as HitboxBox[]
  }
}

describe('turnState (Hytale BlockRotationUtil)', () => {
  it('turns NESW / UpDownNESW blocks clockwise seen from above (matching Hytale CCW yaw)', () => {
    // yaw 0 = North (-Z). 1 CW turn -> East (+X) = yaw 3; 2 CW -> South (+Z) = yaw 2; 3 CW -> West (-X) = yaw 1
    expect(turnState('Wood_Oak_Stairs', 1, META)).toBe('Wood_Oak_Stairs@r=3')
    expect(turnState('Wood_Oak_Stairs', 2, META)).toBe('Wood_Oak_Stairs@r=2')
    expect(turnState('Wood_Oak_Stairs', 3, META)).toBe('Wood_Oak_Stairs@r=1')
    expect(turnState('Wood_Oak_Stairs', 4, META)).toBe('Wood_Oak_Stairs')
    // Inverted stairs (pitch=2, yaw=0 -> rot=8): 1 CW turn -> yaw=3, pitch=2 -> rot=11
    expect(turnState(`Wood_Oak_Stairs@r=${rotationIndex(0, 2)}`, 1, META)).toBe(
      `Wood_Oak_Stairs@r=${rotationIndex(3, 2)}`
    )
  })

  it('respects VariantRotation constraints (None, Wall, Pipe)', () => {
    expect(turnState('Rock_Stone', 1, META)).toBe('Rock_Stone')
    expect(turnState('Wood_Oak_Wall', 1, META)).toBe('Wood_Oak_Wall@r=1')
    expect(turnState('Wood_Oak_Wall@r=1', 1, META)).toBe('Wood_Oak_Wall')
    // Pipe along Z (yaw=0, pitch=1 -> rot=4) turned 90 CW -> Pipe along X (yaw=1, pitch=1 -> rot=5)
    expect(turnState(`Wood_Oak_Beam@r=${rotationIndex(0, 1)}`, 1, META)).toBe(
      `Wood_Oak_Beam@r=${rotationIndex(1, 1)}`
    )
  })

  it('rotates multi-block filler offsets in lockstep with yaw', () => {
    // Bed filler at (0, 0, 1) -> after 1 CW turn (ccw=3 = TwoSeventy: (-z, y, x)) -> (-1, 0, 0)
    const f0 = packFiller(0, 0, 1)
    const f1 = packFiller(-1, 0, 0)
    expect(turnState(`Furniture_Bed@f=${f0}`, 1, META)).toBe(`Furniture_Bed@r=3,f=${f1}`)
  })
})

describe('flipState (Hytale BlockRotationUtil + BlockFlipType)', () => {
  it('flips Symmetric blocks across X, Y, and Z', () => {
    // North (yaw=0) flipped across Z -> South (yaw=2); across X -> stays North (yaw=0)
    expect(flipState('Wood_Oak_Stairs', 2, META)).toBe('Wood_Oak_Stairs@r=2')
    expect(flipState('Wood_Oak_Stairs', 0, META)).toBe('Wood_Oak_Stairs')
    // West (yaw=1) flipped across X -> East (yaw=3)
    expect(flipState('Wood_Oak_Stairs@r=1', 0, META)).toBe('Wood_Oak_Stairs@r=3')
    // Upright North (0) flipped across Y -> matrix diag(-1, -1, 1) = yaw 180° + pitch 180° (rot=10, valid in UpDownNESW!)
    expect(flipState('Wood_Oak_Stairs', 1, META)).toBe(`Wood_Oak_Stairs@r=${rotationIndex(2, 2)}`)
    // Flipping back across Y restores Upright North (0)
    expect(flipState(`Wood_Oak_Stairs@r=${rotationIndex(2, 2)}`, 1, META)).toBe('Wood_Oak_Stairs')
  })

  it('flips Orthogonal asymmetric corners cleanly across X and Z', () => {
    // Corner_Block (Orthogonal): yaw=0 flipped across X maps to yaw=3 (270), across Z maps to yaw=1 (90)
    expect(flipState('Corner_Block', 0, META)).toBe('Corner_Block@r=3')
    expect(flipState('Corner_Block', 2, META)).toBe('Corner_Block@r=1')
  })

  it('keeps VariantRotation.None blocks at rot=0 on flip', () => {
    expect(flipState('Rock_Stone', 0, META)).toBe('Rock_Stone')
    expect(flipState('Rock_Stone', 1, META)).toBe('Rock_Stone')
    expect(flipState('Rock_Stone', 2, META)).toBe('Rock_Stone')
  })
})
