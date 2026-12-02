import { describe, expect, it } from 'vitest'
import {
  cellBlockId,
  cellDisplayLabel,
  compactEditState,
  formatCellState,
  isAirCell,
  parseCellState
} from './hytale-edits'

describe('hytale-edits canonical cell-state encoding', () => {
  it('round-trips plain blocks, rotations, fillers, supports, and fluids', () => {
    expect(formatCellState({ name: 'Empty' })).toBeNull()
    expect(formatCellState({ name: 'Rock_Stone' })).toBe('Rock_Stone')
    expect(formatCellState({ name: 'Wood_Oak_Stairs', rot: 3 })).toBe('Wood_Oak_Stairs@r=3')
    expect(
      formatCellState({
        name: '*Furniture_Tavern_Door_State_Definitions_OpenDoorOut',
        rot: 2,
        filler: 1024,
        fluid: { name: 'Water_Source', level: 1 }
      })
    ).toBe('*Furniture_Tavern_Door_State_Definitions_OpenDoorOut@r=2,f=1024,fl=Water_Source:1')

    expect(
      parseCellState('*Furniture_Tavern_Door_State_Definitions_OpenDoorOut@r=2,f=1024,fl=Water_Source:1')
    ).toEqual({
      name: '*Furniture_Tavern_Door_State_Definitions_OpenDoorOut',
      rot: 2,
      filler: 1024,
      fluid: { name: 'Water_Source', level: 1 }
    })
  })

  it('supports fluid-only cells (Empty block with non-empty fluid)', () => {
    const encoded = formatCellState({
      name: 'Empty',
      fluid: { name: 'Water', level: 6 }
    })
    expect(encoded).toBe('Empty@fl=Water:6')
    expect(isAirCell(encoded)).toBe(false)
    expect(parseCellState(encoded)).toEqual({
      name: 'Empty',
      fluid: { name: 'Water', level: 6 }
    })
    expect(cellDisplayLabel(encoded)).toBe('Water 6')
  })

  it('detects empty/air cells and strips attributes cleanly', () => {
    expect(isAirCell(null)).toBe(true)
    expect(isAirCell('')).toBe(true)
    expect(isAirCell('Empty')).toBe(true)
    expect(isAirCell('minecraft:air')).toBe(true)
    expect(isAirCell('Rock_Stone')).toBe(false)
    expect(cellBlockId('Wood_Oak_Stairs@r=2')).toBe('Wood_Oak_Stairs')
    expect(compactEditState({ name: 'Rock_Stone', rot: 0, filler: 0, support: 0 })).toEqual({
      name: 'Rock_Stone'
    })
  })
})
