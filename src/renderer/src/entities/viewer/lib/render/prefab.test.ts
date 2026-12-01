import { describe, expect, it } from 'vitest'
import {
  EMPTY_BLOCK,
  blockAt,
  createVolume,
  grow,
  isAir,
  packFiller,
  readPrefab,
  resolveOrigin,
  setBlock,
  unpackFiller,
  type HytaleVolume
} from './prefab'

describe('HytaleVolume helpers', () => {
  const box = (): HytaleVolume => {
    const v = createVolume([2, 1, 2], [10, 60, -5], [0, 0, 0])
    setBlock(v, 10, 60, -5, 'Rock_Stone')
    setBlock(v, 11, 60, -4, 'Rock_Stone')
    return v
  }

  it('treats Empty and blank strings as air', () => {
    expect(isAir(EMPTY_BLOCK)).toBe(true)
    expect(isAir('')).toBe(true)
    expect(isAir('Rock_Stone')).toBe(false)
  })

  it('sets cells, adds new blocks to the palette, tracks rotation/filler, and keeps Empty at 0', () => {
    const v = box()
    expect(setBlock(v, 11, 60, -5, 'Wood_Oak_Stairs', 3, 0)).toBe(true)
    expect(v.palette).toEqual(['Empty', 'Rock_Stone', 'Wood_Oak_Stairs'])
    expect(v.rotations[1]).toBe(3)
    expect(setBlock(v, 10, 60, -4, 'Rock_Stone')).toBe(true)
    expect(setBlock(v, 10, 60, -5, 'Empty')).toBe(true)
    expect([...v.blocks]).toEqual([0, 2, 1, 1])
    expect(v.palette).toHaveLength(3)
    expect(setBlock(v, 12, 60, -5, 'Rock_Stone')).toBe(false)
    expect(blockAt(v, 12, 60, -5)).toBeNull()
  })

  it('grows around new cells with a margin and preserves blocks, rotations, and fillers', () => {
    const v = box()
    const filler = packFiller(1, 0, 0)
    setBlock(v, 11, 60, -5, 'Furniture_Door', 2, filler)
    const g = grow(v, [[13, 59, -5]], 1)
    expect(g.min).toEqual([10, 58, -6])
    expect(g.size).toEqual([5, 3, 3])
    expect(g.palette).toBe(v.palette)
    expect(blockAt(g, 10, 60, -5)).toBe('Rock_Stone')
    expect(blockAt(g, 11, 60, -5)).toBe('Furniture_Door')
    expect(resolveOrigin(g, 11, 60, -5)).toEqual([10, 60, -5])
    expect(blockAt(g, 13, 59, -5)).toBe('Empty')
    expect(setBlock(g, 13, 59, -5, 'Rock_Stone')).toBe(true)
  })

  it('packs and unpacks signed 5-bit FillerBlockUtil offsets cleanly', () => {
    for (const vec of [
      [0, 0, 0],
      [1, 2, -1],
      [-16, 15, -8],
      [15, -16, 15]
    ] as const) {
      expect(unpackFiller(packFiller(vec[0], vec[1], vec[2]))).toEqual([...vec])
    }
  })

  it('stubs readPrefab until Session 5', async () => {
    await expect(readPrefab(new Uint8Array())).rejects.toThrow('Session 5')
  })
})
