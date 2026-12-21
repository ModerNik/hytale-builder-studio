export interface KeyLike {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

// Physical KeyboardEvent.code for punctuation keys so shortcuts work on non-Latin layouts (e.g. Cyrillic)
const CODES: Record<string, string> = {
  '`': 'Backquote',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash'
}

const CODE_TO_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(CODES).map(([k, code]) => [code, k])
)

const NAMED_KEYS: Record<string, string> = {
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  delete: 'Delete',
  del: 'Delete',
  backspace: 'Backspace',
  space: 'Space',
  ' ': 'Space',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert'
}

const MODIFIER_ONLY_KEYS = new Set([
  'control',
  'ctrl',
  'shift',
  'alt',
  'meta',
  'cmd',
  'command',
  'altgraph',
  'os',
  'capslock',
  'numlock',
  'scrolllock',
  'dead',
  'process',
  'unidentified'
])

const DISPLAY_TOKEN: Record<string, string> = {
  Escape: 'Esc',
  Delete: 'Del',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→'
}

function splitKeyParts(keys: string): string[] {
  const trimmed = keys.trim()
  if (!trimmed) return []
  if (trimmed === '+') return ['+']
  // Handle chords ending in literal `+` such as `Ctrl++` or `Ctrl+Shift++`
  if (trimmed.endsWith('++')) {
    return [...trimmed.slice(0, -2).split('+').filter(Boolean), '+']
  }
  return trimmed.split('+').filter(Boolean)
}

function canonicalBaseKey(raw: string): string | null {
  const lower = raw.toLowerCase()
  if (!lower || MODIFIER_ONLY_KEYS.has(lower)) return null
  if (NAMED_KEYS[lower]) return NAMED_KEYS[lower]
  if (/^f([1-9]|1[0-2])$/.test(lower)) return lower.toUpperCase()
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase()
  if (/^[0-9]$/.test(lower)) return lower
  if (raw.length === 1 && !/\s/.test(raw)) return raw
  return null
}

function keyFromCode(code: string | undefined): string | null {
  if (!code) return null
  if (/^Key([A-Z])$/.test(code)) return code.slice(3)
  if (/^Digit([0-9])$/.test(code)) return code.slice(5)
  if (code === 'Space') return 'Space'
  return CODE_TO_KEY[code] ?? null
}

/** Canonicalizes a shortcut string into `Ctrl+Alt+Shift+<Key>` form, or returns null if invalid. */
export function normalizeKeys(keys: string): string | null {
  const parts = splitKeyParts(keys)
  if (parts.length === 0) return null
  const baseRaw = parts.pop()!
  const base = canonicalBaseKey(baseRaw)
  if (!base) return null

  let ctrl = false
  let alt = false
  let shift = false
  for (const mod of parts) {
    const m = mod.toLowerCase()
    if (m === 'ctrl' || m === 'control' || m === 'cmd' || m === 'meta' || m === 'mod') ctrl = true
    else if (m === 'alt' || m === 'option') alt = true
    else if (m === 'shift') shift = true
    else return null
  }

  // Plain shifted symbols like `?` or `+` carry their own Shift when used without Ctrl/Alt.
  const isShiftedSymbol =
    base.length === 1 && !/[A-Za-z0-9]/.test(base) && !(base in CODES) && !ctrl && !alt
  const out: string[] = []
  if (ctrl) out.push('Ctrl')
  if (alt) out.push('Alt')
  if (shift && !isShiftedSymbol) out.push('Shift')
  out.push(base)
  return out.join('+')
}

/** Stable comparison string for conflict detection and deduplication. */
export function keyCanonicalId(keys: string): string {
  return (normalizeKeys(keys) ?? keys.trim()).toLowerCase()
}

export function parseKeys(keys: string): {
  key: string
  ctrl: boolean
  shift: boolean
  alt: boolean
} {
  const normalized = normalizeKeys(keys) ?? keys
  const parts = splitKeyParts(normalized)
  const key = (parts.pop() ?? '').toLowerCase()
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  return {
    key: key === 'space' ? ' ' : key,
    ctrl: mods.has('ctrl') || mods.has('meta') || mods.has('cmd'),
    shift: mods.has('shift'),
    alt: mods.has('alt')
  }
}

/**
 * Converts a live KeyboardEvent into a canonical shortcut string for shortcut recording.
 * Respects Latin alternate layouts (QWERTZ, AZERTY, Dvorak) via `e.key`, and falls back to
 * `e.code` on non-Latin layouts (Cyrillic, Greek, etc.) or Alt/Shift-transformed digits/punctuation.
 */
export function eventToKeys(e: KeyLike): string | null {
  const rawKey = e.key
  const lower = rawKey.toLowerCase()
  if (!rawKey || MODIFIER_ONLY_KEYS.has(lower)) return null

  const ctrl = e.ctrlKey || e.metaKey
  const alt = e.altKey
  const shift = e.shiftKey

  let base: string | null
  if (NAMED_KEYS[lower]) {
    base = NAMED_KEYS[lower]
  } else if (/^f([1-9]|1[0-2])$/.test(lower)) {
    base = lower.toUpperCase()
  } else if (/^[a-z]$/i.test(rawKey)) {
    // Latin letter on QWERTY, QWERTZ, AZERTY, Dvorak, Colemak: honor the layout's letter.
    base = rawKey.toUpperCase()
  } else if (/^[0-9]$/.test(rawKey)) {
    base = rawKey
  } else if ((ctrl || alt) && e.code) {
    // Chords with non-Latin characters (e.g. Cyrillic `Ctrl+ё`, `Ctrl+ф`), macOS Option letters,
    // or Shift+Digit chords (e.g. `Ctrl+Shift+2` producing `@`) resolve via physical code.
    base = keyFromCode(e.code) ?? canonicalBaseKey(rawKey)
  } else if (rawKey.length === 1 && !/\s/.test(rawKey)) {
    // Plain single-character press: keep ASCII symbols like `?`, `[`, `-`, `=`; fall back to
    // physical code for non-ASCII letters/symbols (e.g. Cyrillic `ф` -> `A`, `х` -> `[`).
    const ascii = rawKey.charCodeAt(0) >= 0x21 && rawKey.charCodeAt(0) <= 0x7e
    base = ascii ? rawKey : (keyFromCode(e.code) ?? null)
  } else {
    base = keyFromCode(e.code)
  }

  if (!base) return null

  const parts: string[] = []
  if (ctrl) parts.push('Ctrl')
  if (alt) parts.push('Alt')
  const isShiftedSymbol = base.length === 1 && !/[A-Za-z0-9]/.test(base) && !(base in CODES)
  if (shift && !(isShiftedSymbol && !ctrl && !alt)) parts.push('Shift')
  parts.push(base)
  return normalizeKeys(parts.join('+'))
}

export function matches(e: KeyLike, keys: string): boolean {
  const want = parseKeys(keys)
  if (!want.key) return false
  if (want.ctrl !== (e.ctrlKey || e.metaKey) || want.alt !== e.altKey) return false

  const key = e.key === ' ' ? ' ' : e.key.toLowerCase()
  const isLetter = /^[a-z]$/.test(want.key)
  const isDigit = /^\d$/.test(want.key)
  const code =
    CODES[want.key] ??
    (isLetter
      ? `Key${want.key.toUpperCase()}`
      : isDigit
        ? `Digit${want.key}`
        : want.key === ' '
          ? 'Space'
          : null)

  let same = key === want.key
  if (!same && code && e.code === code) {
    if (isLetter) {
      // Only use physical code fallback when e.key isn't another ASCII letter:
      // Cyrillic `я` (KeyZ) matches Z, while QWERTZ `z` (KeyY) must NOT match Y.
      same = !/^[a-z]$/.test(key)
    } else if (isDigit) {
      // Use physical digit code when layout puts a symbol on the digit row (e.g. AZERTY `&` on Digit1
      // or Shift+Digit producing `!`/`@`), never when e.key is a different digit.
      same = !/^\d$/.test(key)
    } else if (want.key in CODES) {
      // Use physical punctuation code for non-Latin layouts (e.g. Cyrillic `ё` on Backquote, `х` on BracketLeft),
      // never when e.key is a different ASCII punctuation symbol in CODES.
      same = !(key in CODES)
    } else {
      same = true
    }
  }

  if (!same) return false

  // A single symbol like ? or [ carries its own Shift on alternate layouts when used without Ctrl/Alt.
  const symbol = want.key.length === 1 && !/[a-z0-9]/.test(want.key) && want.key !== ' '
  if (symbol && !want.ctrl && !want.alt) return true
  if (symbol && !(want.key in CODES) && key === want.key) return true
  return want.shift === e.shiftKey
}

export const formatKeys = (keys: string): string[] =>
  splitKeyParts(keys).map((token) => DISPLAY_TOKEN[token] ?? token)

export const formatKeysText = (keys: string): string => formatKeys(keys).join(' ')

export const ariaKeyShortcuts = (keys: string | undefined): string | undefined =>
  keys ? keys.replaceAll('Ctrl', 'Control') : undefined

export const isEditableTarget = (el: Element | null): boolean =>
  !!el?.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]')

export const isModalTarget = (el: Element | null): boolean =>
  !!el?.closest('[role="dialog"][aria-modal="true"], [role="alertdialog"]')
