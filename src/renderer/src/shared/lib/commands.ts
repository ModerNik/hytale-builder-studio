import { useEffect, useRef, useSyncExternalStore, type ComponentType } from 'react'
import { isEditableTarget, isModalTarget, matches, type KeyLike } from './keys'

export const COMMAND_IDS = {
  appPalette: 'app.palette',
  appSettings: 'app.settings',
  appHome: 'app.home',
  appDocs: 'app.docs',
  appLabs: 'app.labs',
  appActivity: 'app.activity',
  appPerfHud: 'app.perfHud',
  helpShortcuts: 'help.shortcuts',
  buildNew: 'build.new',
  buildImport: 'build.import',
  buildDraft: 'build.draft',
  buildCheck: 'build.check',
  buildExport: 'build.export',
  buildRender: 'build.render',
  buildLatestRender: 'build.latestRender',
  buildDraftSettings: 'build.draftSettings',
  buildImportSchematic: 'build.importSchematic',
  buildUpgradeTarget: 'build.upgradeTarget',
  buildDeleteVersion: 'build.deleteVersion',
  buildStop: 'build.stop',
  workspaceView3d: 'workspace.view3d',
  workspaceCompare: 'workspace.compare',
  workspaceCompareChanges: 'workspace.compareChanges',
  workspaceFocusPart: 'workspace.focusPart',
  workspaceIsolatePart: 'workspace.isolatePart',
  workspaceToggleProjection: 'workspace.toggleProjection',
  agentOpenApprovals: 'agent.openApprovals',
  screenNext: 'screen.next',
  screenPrev: 'screen.prev',
  focusNextRegion: 'focus.nextRegion',
  focusPrevRegion: 'focus.prevRegion',
  viewClipLower: 'view.clipLower',
  viewClipHigher: 'view.clipHigher',
  editorUndo: 'editor.undo',
  editorRedo: 'editor.redo',
  editorEraseSelection: 'editor.eraseSelection',
  editorBrushSmaller: 'editor.brushSmaller',
  editorBrushBigger: 'editor.brushBigger',
  editorTurnCcw: 'editor.turnCcw',
  editorTurnCw: 'editor.turnCw',
  editorApplyTransform: 'editor.applyTransform',
  editorCancelTransform: 'editor.cancelTransform',
  editorCancelStroke: 'editor.cancelStroke',
  logSave: 'log.save',
  logCancel: 'log.cancel'
} as const

export type KnownCommandId = (typeof COMMAND_IDS)[keyof typeof COMMAND_IDS]

export const panelCommandId = (panelId: string): string => `panel.toggle.${panelId}`
export const screenCommandId = (screenId: string): string => `screen.${screenId}`
export const editorToolCommandId = (toolId: string): string => `editor.tool.${toolId}`

export type CommandScope =
  'global' | 'build' | 'workspace' | 'viewer' | 'editor' | 'agent' | 'design-log'

export type CommandCategory =
  | 'App'
  | 'Build'
  | 'Workspace'
  | 'Agent'
  | 'Panels'
  | 'Screens'
  | 'View'
  | 'Editor'
  | 'Focus'
  | 'Design log'
  | 'Help'
  | (string & {})

export type CommandSource = 'shortcut' | 'palette' | 'menu' | 'button' | 'programmatic'

export interface CommandContext {
  source: CommandSource
  event?: KeyboardEvent
  inField: boolean
  inModal: boolean
}

export type CommandIcon = ComponentType<{
  className?: string
  'aria-hidden'?: boolean | 'true' | 'false'
}>

export interface CommandDefinition {
  /** Stable command identifier, e.g. `workspace.compare` or `agent.openApprovals`. */
  id: string
  /** User-visible label shared across palette, help, tooltips, and menus. */
  label: string
  /** Category / group heading for palette and help. */
  category: CommandCategory
  /** Logical context scope (used for precedence and shortcut conflict checks). */
  scope?: CommandScope
  /** Additional search terms for the Command Palette. */
  keywords?: readonly string[]
  /** Optional secondary context shown alongside the label in the palette. */
  description?: string
  /** Primary keybinding, e.g. `Ctrl+Shift+E`, `F`, `?`. */
  keys?: string
  /** Additional keybindings that also invoke this command (not repeated in default hints). */
  altKeys?: readonly string[]
  /** Optional icon rendered in palette or menus. */
  icon?: CommandIcon
  /** Optional count or status text rendered in the palette (e.g. pending approval count). */
  badge?: string | number
  /** Context predicate: false hides the command from palette/help and skips its shortcut. */
  when?: () => boolean
  /** Availability predicate: false disables execution while keeping the command discoverable. */
  enabled?: () => boolean
  /** Unified action handler invoked identically across shortcuts, palette, menus, and buttons. */
  run: (ctx: CommandContext) => void
  /** Include in Command Palette (default: true). */
  palette?: boolean
  /** Include in Keyboard Shortcuts help dialog when `keys` is present (default: true). */
  inHelp?: boolean
  /** Allow shortcut while focus is inside an editable field (chords default true; plain keys default false). */
  inFields?: boolean
  /** Allow shortcut while focus is inside an aria-modal dialog / alertdialog (default: false). */
  inModals?: boolean
  /** Lower values sort earlier within the same category in the Command Palette. */
  order?: number
}

export interface ResolvedCommand {
  readonly id: string
  readonly label: string
  readonly category: CommandCategory
  readonly scope: CommandScope
  readonly keywords: readonly string[]
  readonly description?: string
  readonly keys?: string
  readonly altKeys: readonly string[]
  readonly icon?: CommandIcon
  readonly badge?: string | number
  readonly active: boolean
  readonly enabled: boolean
  readonly palette: boolean
  readonly inHelp: boolean
  readonly inFields?: boolean
  readonly inModals: boolean
  readonly order: number
}

interface Entry {
  readonly token: object
  def: CommandDefinition
}

let entries: Entry[] = []
const listeners = new Set<() => void>()

let cachedAll: ResolvedCommand[] | null = null
let cachedPalette: ResolvedCommand[] | null = null
let cachedHelp: ResolvedCommand[] | null = null
const cachedById = new Map<string, ResolvedCommand | null>()

const invalidate = (): void => {
  cachedAll = null
  cachedPalette = null
  cachedHelp = null
  cachedById.clear()
}

const emit = (): void => {
  invalidate()
  listeners.forEach((l) => l())
}

const evalActive = (def: CommandDefinition): boolean => (def.when ? Boolean(def.when()) : true)
const evalEnabled = (def: CommandDefinition): boolean =>
  def.enabled ? Boolean(def.enabled()) : true

const resolveEntry = (def: CommandDefinition): ResolvedCommand => {
  const active = evalActive(def)
  const enabled = active && evalEnabled(def)
  return {
    id: def.id,
    label: def.label,
    category: def.category,
    scope: def.scope ?? 'global',
    keywords: def.keywords ?? [],
    description: def.description,
    keys: def.keys,
    altKeys: def.altKeys ?? [],
    icon: def.icon,
    badge: def.badge,
    active,
    enabled,
    palette: def.palette !== false,
    inHelp: def.inHelp !== false && !!def.keys,
    inFields: def.inFields,
    inModals: !!def.inModals,
    order: def.order ?? 100
  }
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  const aa = a ?? []
  const bb = b ?? []
  if (aa.length !== bb.length) return false
  for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return false
  return true
}

const metaEqual = (prev: ResolvedCommand, next: ResolvedCommand): boolean =>
  prev.id === next.id &&
  prev.label === next.label &&
  prev.category === next.category &&
  prev.scope === next.scope &&
  prev.description === next.description &&
  prev.keys === next.keys &&
  prev.icon === next.icon &&
  prev.badge === next.badge &&
  prev.active === next.active &&
  prev.enabled === next.enabled &&
  prev.palette === next.palette &&
  prev.inHelp === next.inHelp &&
  prev.inFields === next.inFields &&
  prev.inModals === next.inModals &&
  prev.order === next.order &&
  sameList(prev.keywords, next.keywords) &&
  sameList(prev.altKeys, next.altKeys)

/** Returns the effective newest active entry for each command ID (in newest-first stack order). */
function effectiveEntriesNewestFirst(): Entry[] {
  const seen = new Set<string>()
  const result: Entry[] = []
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (seen.has(entry.def.id)) continue
    if (!evalActive(entry.def)) continue
    seen.add(entry.def.id)
    result.push(entry)
  }
  return result
}

function findEffectiveEntry(id: string): Entry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry.def.id !== id) continue
    if (!evalActive(entry.def)) continue
    return entry
  }
  return null
}

function contextFromTarget(
  source: CommandSource,
  target: EventTarget | null,
  event?: KeyboardEvent
): CommandContext {
  const el =
    typeof Element !== 'undefined' && target instanceof Element
      ? target
      : typeof document !== 'undefined' && document.activeElement instanceof Element
        ? document.activeElement
        : null
  return {
    source,
    event,
    inField: isEditableTarget(el),
    inModal: isModalTarget(el)
  }
}

const matchesAnyKey = (e: KeyLike, def: CommandDefinition): boolean => {
  if (def.keys && matches(e, def.keys)) return true
  if (def.altKeys) {
    for (const k of def.altKeys) {
      if (matches(e, k)) return true
    }
  }
  return false
}

/** Dispatches a keyboard event against the unified command registry. Exported for tests. */
export function dispatchCommandKey(
  e: KeyLike & { target?: EventTarget | null; preventDefault?: () => void }
): boolean {
  const target = typeof Element !== 'undefined' && e.target instanceof Element ? e.target : null
  const inField = isEditableTarget(target)
  const inModal = isModalTarget(target)
  const chord = e.ctrlKey || e.metaKey || e.altKey

  const active = effectiveEntriesNewestFirst()
  for (const entry of active) {
    const def = entry.def
    if (!matchesAnyKey(e, def)) continue
    if (inField && (chord ? def.inFields === false : !def.inFields)) continue
    if (inModal && !def.inModals) continue
    if (!evalEnabled(def)) return false
    e.preventDefault?.()
    def.run({
      source: 'shortcut',
      event: e as KeyboardEvent,
      inField,
      inModal
    })
    return true
  }
  return false
}

const onKey = (e: KeyboardEvent): void => {
  if (!e.defaultPrevented && !e.repeat) dispatchCommandKey(e)
}

/** Registers a command and returns its cleanup function. Newest active registration for an ID wins. */
export function registerCommand(def: CommandDefinition): () => void {
  const entry: Entry = { token: {}, def }
  if (entries.length === 0 && typeof window !== 'undefined') {
    window.addEventListener('keydown', onKey)
  }
  entries = [...entries, entry]
  emit()
  return () => {
    entries = entries.filter((item) => item.token !== entry.token)
    if (entries.length === 0 && typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKey)
    }
    emit()
  }
}

/** Executes a registered command by ID, respecting its `when` and `enabled` predicates. */
export function executeCommand(
  id: string,
  source: CommandSource = 'programmatic',
  event?: KeyboardEvent
): boolean {
  const entry = findEffectiveEntry(id)
  if (!entry) return false
  if (!evalEnabled(entry.def)) return false
  const ctx = contextFromTarget(source, event?.target ?? null, event)
  entry.def.run(ctx)
  return true
}

/** Returns the live effective active command for `id`, or null if none is active. */
export function getCommand(id: string): ResolvedCommand | null {
  const entry = findEffectiveEntry(id)
  return entry ? resolveEntry(entry.def) : null
}

export function getCommandKeys(id: string): string | undefined {
  return getCommand(id)?.keys
}

/** All active commands, deduplicated by ID (newest registration wins), in registration order. */
export function getResolvedCommands(): readonly ResolvedCommand[] {
  return effectiveEntriesNewestFirst()
    .map((e) => resolveEntry(e.def))
    .reverse()
}

/** Active commands visible in the Command Palette. */
export function getPaletteCommands(): readonly ResolvedCommand[] {
  return getResolvedCommands().filter((c) => c.palette)
}

/** Active commands with keybindings visible in the Keyboard Shortcuts help overlay (deduplicated by key). */
export function getHelpCommands(): readonly ResolvedCommand[] {
  const seenKeys = new Set<string>()
  return effectiveEntriesNewestFirst()
    .map((e) => resolveEntry(e.def))
    .filter((c) => c.inHelp && !!c.keys && !seenKeys.has(c.keys) && seenKeys.add(c.keys))
    .reverse()
}

function getCommandSnapshot(id: string): ResolvedCommand | null {
  if (cachedById.has(id)) return cachedById.get(id) ?? null
  const resolved = getCommand(id)
  cachedById.set(id, resolved)
  return resolved
}

function getResolvedCommandsSnapshot(): readonly ResolvedCommand[] {
  if (!cachedAll) cachedAll = [...getResolvedCommands()]
  return cachedAll
}

function getPaletteCommandsSnapshot(): readonly ResolvedCommand[] {
  if (!cachedPalette) cachedPalette = [...getPaletteCommands()]
  return cachedPalette
}

function getHelpCommandsSnapshot(): readonly ResolvedCommand[] {
  if (!cachedHelp) cachedHelp = [...getHelpCommands()]
  return cachedHelp
}

/**
 * Registers commands while the component is mounted.
 * Keeps LIFO precedence stable across re-renders while updating handlers, predicates, and
 * observable metadata (label, keys, badge, active/enabled) in place.
 */
export function useCommands(list: readonly (CommandDefinition | false | null | undefined)[]): void {
  const active = list.filter((c): c is CommandDefinition => !!c)
  const latestRef = useRef(active)
  const mountedRef = useRef<{ entry: Entry; off: () => void; resolved: ResolvedCommand }[]>([])
  const idSignature = active.map((c) => c.id).join('\0')

  useEffect(() => {
    latestRef.current = active
    const mounted = mountedRef.current
    const sameShape =
      mounted.length === active.length &&
      mounted.every((slot, i) => slot.entry.def.id === active[i].id)
    if (!sameShape) return
    let changed = false
    for (let i = 0; i < active.length; i++) {
      const slot = mounted[i]
      slot.entry.def = active[i]
      const next = resolveEntry(active[i])
      if (!metaEqual(slot.resolved, next)) {
        slot.resolved = next
        changed = true
      }
    }
    if (changed) emit()
  })

  useEffect(() => {
    const current = latestRef.current
    const slots = current.map((def) => {
      const entry: Entry = { token: {}, def }
      if (entries.length === 0 && typeof window !== 'undefined') {
        window.addEventListener('keydown', onKey)
      }
      entries = [...entries, entry]
      return {
        entry,
        resolved: resolveEntry(def),
        off: () => {
          entries = entries.filter((item) => item.token !== entry.token)
          if (entries.length === 0 && typeof window !== 'undefined') {
            window.removeEventListener('keydown', onKey)
          }
        }
      }
    })
    mountedRef.current = slots
    if (slots.length > 0) emit()
    return () => {
      mountedRef.current = []
      if (slots.length > 0) {
        slots.forEach((s) => s.off())
        emit()
      }
    }
  }, [idSignature])
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useCommand(id: string | undefined): ResolvedCommand | null {
  return useSyncExternalStore(
    subscribe,
    () => (id ? getCommandSnapshot(id) : null),
    () => null
  )
}

export function useCommandKeys(id: string | undefined, fallback?: string): string | undefined {
  const cmd = useCommand(id)
  return cmd?.keys ?? fallback
}

export function useCommandList(): readonly ResolvedCommand[] {
  return useSyncExternalStore(subscribe, getResolvedCommandsSnapshot, () => [])
}

export function usePaletteCommands(): readonly ResolvedCommand[] {
  return useSyncExternalStore(subscribe, getPaletteCommandsSnapshot, () => [])
}

export function useHelpCommands(): readonly ResolvedCommand[] {
  return useSyncExternalStore(subscribe, getHelpCommandsSnapshot, () => [])
}
