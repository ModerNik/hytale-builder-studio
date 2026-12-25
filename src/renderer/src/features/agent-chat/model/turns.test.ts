import { describe, expect, it } from 'vitest'
import type { Item } from './transcript'
import { endsTurn, turnFooterLabel } from './turns'

const note = (text: string, error = false): Item => ({ kind: 'note', id: 'n', text, error })

describe('turn footer', () => {
  it('turns each provider’s end-of-turn note into a footer label', () => {
    expect(turnFooterLabel(note('done in 48.2 s · 12 turns'))).toBe('Worked for 48s')
    expect(turnFooterLabel(note('done in 0.1 s · 1 turns'))).toBe('Worked for 1s')
    expect(turnFooterLabel(note('done in 72 s · 2 turns'))).toBe('Worked for 1m 12s')
    expect(turnFooterLabel(note('completed'))).toBe('')
    expect(turnFooterLabel(note('end_turn'))).toBe('')
  })
  it('leaves failures and other notes as notes', () => {
    expect(turnFooterLabel(note('stopped: error max turns', true))).toBeUndefined()
    expect(turnFooterLabel(note('completed', true))).toBeUndefined()
    expect(turnFooterLabel(note('New session'))).toBeUndefined()
    expect(turnFooterLabel(undefined)).toBeUndefined()
  })
  it('gives one footer per turn', () => {
    const user: Item = { kind: 'user', id: 'u', text: 'hi' }
    expect(endsTurn(user, false)).toBe(true)
    expect(endsTurn({ ...user, steer: 'read' }, true)).toBe(false)
    expect(endsTurn(undefined, false)).toBe(true)
    expect(endsTurn(undefined, true)).toBe(false)
    expect(endsTurn(note('done in 3 s · 1 turns'), false)).toBe(false)
    expect(endsTurn(note('stopped: interrupted', true), false)).toBe(true)
  })
})
