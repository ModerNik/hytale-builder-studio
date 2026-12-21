export interface KeyLike {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

// e.code for printable keys, so `Ctrl+`` works whatever the layout puts on that key
const CODES: Record<string, string> = {
  '`': 'Backquote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  ',': 'Comma',
  '.': 'Period',
  '-': 'Minus',
  '=': 'Equal'
}

export function parseKeys(keys: string): {
  key: string
  ctrl: boolean
  shift: boolean
  alt: boolean
} {
  const parts = keys === '+' ? ['+'] : keys.split('+')
  const key = parts.pop()!.toLowerCase()
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  return { key, ctrl: mods.has('ctrl'), shift: mods.has('shift'), alt: mods.has('alt') }
}

export function matches(e: KeyLike, keys: string): boolean {
  const want = parseKeys(keys)
  if (want.ctrl !== (e.ctrlKey || e.metaKey) || want.alt !== e.altKey) return false
  const key = e.key.toLowerCase()
  const code =
    CODES[want.key] ??
    (/^[a-z]$/.test(want.key)
      ? `Key${want.key.toUpperCase()}`
      : /^\d$/.test(want.key)
        ? `Digit${want.key}`
        : null)
  const same = key === want.key || (!!code && e.code === code)
  // a single symbol like ? or [ carries its own Shift; letters, digits and named keys must match it exactly
  const symbol = want.key.length === 1 && !/[a-z0-9]/.test(want.key)
  return same && (symbol || want.shift === e.shiftKey)
}

export const formatKeys = (keys: string): string[] => (keys === '+' ? ['+'] : keys.split('+'))

export const formatKeysText = (keys: string): string => formatKeys(keys).join(' ')

export const ariaKeyShortcuts = (keys: string | undefined): string | undefined =>
  keys ? keys.replaceAll('Ctrl', 'Control') : undefined

export const isEditableTarget = (el: Element | null): boolean =>
  !!el?.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]')

export const isModalTarget = (el: Element | null): boolean =>
  !!el?.closest('[role="dialog"][aria-modal="true"], [role="alertdialog"]')
