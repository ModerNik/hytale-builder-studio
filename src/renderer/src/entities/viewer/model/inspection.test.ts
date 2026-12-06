import { expect, test, vi } from 'vitest'
import { readBlock, type Cell } from './inspection'

const bounds = { min: [0, 0, 0], max: [3, 5, 7] }

test('inspection accepts each inclusive boundary and keeps block properties', () => {
  const read = vi.fn(() => 'Wood_Oak_Stairs@r=2')
  expect(readBlock([0, 0, 0], bounds, read)).toEqual({
    cell: [0, 0, 0],
    state: 'Wood_Oak_Stairs@r=2'
  })
  expect(readBlock([3, 5, 7], bounds, read)?.cell).toEqual([3, 5, 7])
  expect(read).toHaveBeenLastCalledWith(3, 5, 7)
})

test('invalid coordinates never read the schematic', () => {
  const read = vi.fn(() => 'Rock_Stone')
  for (const cell of [
    [-1, 0, 0],
    [4, 0, 0],
    [0, 6, 0],
    [0, 0, 8],
    [0.5, 0, 0],
    [NaN, 0, 0],
    [0, Infinity, 0]
  ] as Cell[])
    expect(readBlock(cell, bounds, read)).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

test('air and empty cells have no selected block state', () => {
  for (const state of ['Empty', '', undefined])
    expect(readBlock([1, 2, 3], bounds, () => state)).toEqual({
      cell: [1, 2, 3],
      state: undefined
    })
})

test('bounds use schematic coordinates, including a nonzero minimum', () => {
  const offset = { min: [-2, 4, 6], max: [0, 7, 9] }
  expect(readBlock([-2, 4, 6], offset, () => 'Rock_Stone')?.state).toBe('Rock_Stone')
  expect(readBlock([0, 0, 0], offset, () => 'Rock_Stone')).toBeNull()
})
