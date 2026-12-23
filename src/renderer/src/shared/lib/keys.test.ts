import { describe, expect, it } from 'vitest'
import { eventToKeys, formatKeys, matches, normalizeKeys, type KeyLike } from './keys'

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code: '',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods
})

describe('normalizeKeys', () => {
  it('canonicalizes modifier order, aliases, and key casing', () => {
    expect(normalizeKeys('shift+ctrl+a')).toBe('Ctrl+Shift+A')
    expect(normalizeKeys('Cmd+Alt+k')).toBe('Ctrl+Alt+K')
    expect(normalizeKeys('esc')).toBe('Escape')
    expect(normalizeKeys('del')).toBe('Delete')
    expect(normalizeKeys('Ctrl+Shift+tab')).toBe('Ctrl+Shift+Tab')
    expect(normalizeKeys('Shift+?')).toBe('?')
    expect(normalizeKeys('+')).toBe('+')
    expect(normalizeKeys('Ctrl++')).toBe('Ctrl++')
  })

  it('rejects empty and modifier-only strings', () => {
    expect(normalizeKeys('')).toBeNull()
    expect(normalizeKeys('Ctrl')).toBeNull()
    expect(normalizeKeys('Ctrl+Shift')).toBeNull()
    expect(normalizeKeys('Meta')).toBeNull()
  })
})

describe('eventToKeys and alternate keyboard layouts', () => {
  it('records standard chords and ignores modifier-only or dead keys', () => {
    expect(eventToKeys(key('Control', { ctrlKey: true }))).toBeNull()
    expect(eventToKeys(key('Shift', { shiftKey: true }))).toBeNull()
    expect(eventToKeys(key('Dead'))).toBeNull()
    expect(eventToKeys(key('e', { ctrlKey: true, shiftKey: true, code: 'KeyE' }))).toBe(
      'Ctrl+Shift+E'
    )
    expect(eventToKeys(key('?', { shiftKey: true, code: 'Slash' }))).toBe('?')
  })

  it('honors Latin alternate layouts (QWERTZ, AZERTY, Dvorak) while falling back on non-Latin layouts', () => {
    // QWERTZ: physical KeyY produces 'z'
    expect(eventToKeys(key('z', { ctrlKey: true, code: 'KeyY' }))).toBe('Ctrl+Z')
    // AZERTY: physical KeyQ produces 'a', physical Digit1 unshifted produces '&'
    expect(eventToKeys(key('a', { ctrlKey: true, code: 'KeyQ' }))).toBe('Ctrl+A')
    expect(eventToKeys(key('&', { ctrlKey: true, code: 'Digit1' }))).toBe('Ctrl+1')
    // Dvorak: physical KeyU produces 'f'
    expect(eventToKeys(key('f', { code: 'KeyU' }))).toBe('F')
    // Cyrillic: physical KeyA produces 'ф', physical Backquote produces 'ё', BracketLeft produces 'х'
    expect(eventToKeys(key('ф', { ctrlKey: true, code: 'KeyA' }))).toBe('Ctrl+A')
    expect(eventToKeys(key('ё', { ctrlKey: true, code: 'Backquote' }))).toBe('Ctrl+`')
    expect(eventToKeys(key('х', { code: 'BracketLeft' }))).toBe('[')
    // macOS Option+F produces 'ƒ' on KeyF
    expect(eventToKeys(key('ƒ', { altKey: true, code: 'KeyF' }))).toBe('Alt+F')
    // Shift+Digit chord (Ctrl+Shift+2 produces '@')
    expect(eventToKeys(key('@', { ctrlKey: true, shiftKey: true, code: 'Digit2' }))).toBe(
      'Ctrl+Shift+2'
    )
  })

  it('matches alternate layouts without cross-triggering swapped Latin keys', () => {
    // QWERTZ Ctrl+Z must match Ctrl+Z and NOT Ctrl+Y (Redo)
    const qwertzCtrlZ = key('z', { ctrlKey: true, code: 'KeyY' })
    expect(matches(qwertzCtrlZ, 'Ctrl+Z')).toBe(true)
    expect(matches(qwertzCtrlZ, 'Ctrl+Y')).toBe(false)

    // AZERTY Ctrl+A must match Ctrl+A and NOT Ctrl+Q
    const azertyCtrlA = key('a', { ctrlKey: true, code: 'KeyQ' })
    expect(matches(azertyCtrlA, 'Ctrl+A')).toBe(true)
    expect(matches(azertyCtrlA, 'Ctrl+Q')).toBe(false)

    // AZERTY Ctrl+1 (& on Digit1) matches Ctrl+1
    expect(matches(key('&', { ctrlKey: true, code: 'Digit1' }), 'Ctrl+1')).toBe(true)

    // Dvorak F (on KeyU) matches F and NOT U
    const dvorakF = key('f', { code: 'KeyU' })
    expect(matches(dvorakF, 'F')).toBe(true)
    expect(matches(dvorakF, 'U')).toBe(false)

    // Cyrillic Ctrl+я (KeyZ) matches Ctrl+Z; plain х (BracketLeft) matches [
    expect(matches(key('я', { ctrlKey: true, code: 'KeyZ' }), 'Ctrl+Z')).toBe(true)
    expect(matches(key('х', { code: 'BracketLeft' }), '[')).toBe(true)
  })

  it('takes Cmd for Ctrl and compares Shift exactly, except for symbols that carry their own', () => {
    expect(matches(key('i', { metaKey: true }), 'Ctrl+I')).toBe(true)
    expect(matches(key('i'), 'Ctrl+I')).toBe(false)
    expect(matches(key('I', { ctrlKey: true, shiftKey: true }), 'Ctrl+I')).toBe(false)
    expect(matches(key('Tab', { ctrlKey: true }), 'Ctrl+Shift+Tab')).toBe(false)
    expect(matches(key('?', { shiftKey: true }), '?')).toBe(true)
  })

  it('formats display tokens cleanly', () => {
    expect(formatKeys('Escape')).toEqual(['Esc'])
    expect(formatKeys('Delete')).toEqual(['Del'])
    expect(formatKeys('Ctrl+Shift+Tab')).toEqual(['Ctrl', 'Shift', 'Tab'])
  })
})
