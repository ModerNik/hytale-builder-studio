import { useMemo } from 'react'
import {
  dispatchCommandKey,
  registerCommand,
  useCommands,
  useHelpCommands,
  type CommandDefinition,
  type CommandScope
} from './commands'
export {
  ariaKeyShortcuts,
  eventToKeys,
  formatKeys,
  formatKeysText,
  keyCanonicalId,
  matches,
  normalizeKeys,
  parseKeys,
  type KeyLike
} from './keys'

export interface Shortcut {
  /** Optional stable command ID; defaults to an internal shortcut ID when omitted. */
  id?: string
  /** `Ctrl+I`, `Ctrl+Shift+Tab`, `[`, `?`, `F6`; Ctrl also matches Cmd. */
  keys: string
  label: string
  group: string
  scope?: CommandScope
  keywords?: readonly string[]
  run: (e: KeyboardEvent) => void
  /** Optional predicates forwarded to the unified command registry. */
  when?: () => boolean
  enabled?: () => boolean
  /** Also fire while typing in a field (shortcuts with Ctrl or Alt do unless this is false). */
  inFields?: boolean
  inModals?: boolean
  /** Fires without being listed in the overlay (e.g. Ctrl 1 to 7 listed once as a range). */
  hidden?: boolean
  /** Include in Command Palette (defaults to false for legacy anonymous shortcuts). */
  palette?: boolean
}

let anonymousSeq = 0

function toCommand(s: Shortcut, fallbackId: string): CommandDefinition {
  return {
    id: s.id ?? fallbackId,
    label: s.label,
    category: s.group,
    scope: s.scope,
    keywords: s.keywords,
    keys: s.keys,
    when: s.when,
    enabled: s.enabled,
    inFields: s.inFields,
    inModals: s.inModals,
    inHelp: !s.hidden,
    palette: s.palette ?? false,
    run: (ctx) => s.run(ctx.event ?? ({} as KeyboardEvent))
  }
}

/** Exported for tests. Delegates directly to the unified command key dispatcher. */
export const dispatch = dispatchCommandKey

export function registerShortcut(s: Shortcut): () => void {
  const id = s.id ?? `shortcut:${++anonymousSeq}:${s.keys}`
  return registerCommand(toCommand(s, id))
}

/**
 * Registers shortcuts while the component is mounted, backed by the unified command registry.
 * `run` always sees the latest props; registration order stays stable across re-renders.
 */
export function useShortcuts(list: (Shortcut | false | null | undefined)[]): void {
  const prefix = useMemo(() => `shortcut:${++anonymousSeq}`, [])
  const commands = list.map((s, i) => (s ? toCommand(s, `${prefix}:${i}:${s.keys}`) : false))
  useCommands(commands)
}

export interface ShortcutEntry {
  id: string
  keys: string
  defaultKeys?: string
  customized?: boolean
  label: string
  group: string
  enabled?: boolean
}

export function useShortcutList(): ShortcutEntry[] {
  const help = useHelpCommands()
  return useMemo(
    () =>
      help.map((c) => ({
        id: c.id,
        keys: c.keys!,
        defaultKeys: c.defaultKeys,
        customized: c.customized,
        label: c.label,
        group: c.category,
        enabled: c.enabled
      })),
    [help]
  )
}
