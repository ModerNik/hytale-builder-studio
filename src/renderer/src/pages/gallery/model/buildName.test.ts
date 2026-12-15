import { expect, it } from 'vitest'
import { nameFromFile } from './buildName'

it('names a project after its schematic file with spaces/symbols preserved, or leaves it empty if taken', () => {
  expect(nameFromFile('My House (2).prefab.json', [])).toBe('My House (2)')
  expect(nameFromFile('2024 Castle #1!.prefab.json', [])).toBe('2024 Castle #1!')
  expect(nameFromFile('tower.prefab.json', ['Tower'])).toBe('')
  expect(nameFromFile('con.lpf', [])).toBe('con')
  expect(nameFromFile('塔.lpf', [])).toBe('塔')
  expect(nameFromFile('   .prefab.json', [])).toBe('')
})
