import { parseCellState } from '@shared/hytale-edits'
import { splitStateBlockId, unpackRotation } from '@shared/hytale-math'

/** Split a Hytale block ID / encoded cell state (or legacy `[k=v]`) into `{ id, props }`. */
export function splitState(state: string): { id: string; props: string } {
  const cleaned = state.replace(/^minecraft:/, '')
  if (cleaned.includes('[')) {
    const [id, rest = ''] = cleaned.split('[')
    return { id, props: rest.replace(/]$/, '').replaceAll(',', ', ') }
  }
  const cell = parseCellState(cleaned)
  const { baseId, stateName } = splitStateBlockId(cell.name)
  const bits: string[] = []
  if (stateName) bits.push(`state=${stateName}`)
  if (cell.rot) {
    const { yaw, pitch, roll } = unpackRotation(cell.rot)
    if (pitch === 0 && roll === 0) bits.push(`yaw=${yaw * 90}°`)
    else if (roll === 0) bits.push(`rot=${yaw * 90}°/${pitch * 90}°`)
    else bits.push(`rot=${yaw * 90}°/${pitch * 90}°/${roll * 90}°`)
  }
  if (cell.fluid && cell.fluid.name !== 'Empty' && cell.fluid.level > 0) {
    bits.push(
      cell.fluid.level > 1 ? `fluid=${cell.fluid.name}:${cell.fluid.level}` : `fluid=${cell.fluid.name}`
    )
  }
  return { id: baseId, props: bits.join(', ') }
}
