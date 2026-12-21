import { useEffect, useRef, useSyncExternalStore, type ComponentType } from 'react'
import {
  isEditableTarget,
  isModalTarget,
  keyCanonicalId,
  matches,
  normalizeKeys,
  type KeyLike
} from './keys'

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
  | 'global'
  | 'build'
  | 'workspace'
  | 'viewer'
  | 'editor'
  | 'review'
  | 'site'
  | 'agent'
  | 'design-log'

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

/** Map of command ID -> normalized key string, or `null` when explicitly unbound. */
export type ShortcutOverrides = Record<string, string | null>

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
  /** Primary default keybinding, e.g. `Ctrl+Shift+E`, `F`, `?`. */
  keys?: string
  /** Additional default keybindings that also invoke this command (cleared when overridden). */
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
  /** Effective active keybinding after applying any user override (undefined if unbound). */
  readonly keys?: string
  /** Original default keybinding registered by the command. */
  readonly defaultKeys?: string
  /** True when the user has overridden or explicitly unbound this command's shortcut. */
  readonly customized: boolean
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

const OVERRIDES_STORAGE_KEY = 'bs.shortcut-overrides.v1'

function sanitizeOverrides(raw: unknown): ShortcutOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const next: ShortcutOverrides = {}
  for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.length > 128) continue
    if (val === null) {
      next[id] = null
    } else if (typeof val === 'string') {
      const normalized = normalizeKeys(val)
      if (normalized) next[id] = normalized
    }
  }
  return next
}

function readStoredOverrides(): ShortcutOverrides {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(OVERRIDES_STORAGE_KEY)
    return raw ? sanitizeOverrides(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

function writeStoredOverrides(next: ShortcutOverrides): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (Object.keys(next).length === 0) localStorage.removeItem(OVERRIDES_STORAGE_KEY)
    else localStorage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable */
  }
}

function sameOverrides(a: ShortcutOverrides, b: ShortcutOverrides): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) if (a[k] !== b[k]) return false
  return true
}

let entries: Entry[] = []
let overrides: ShortcutOverrides = readStoredOverrides()
let captureCount = 0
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

const hasOverride = (id: string): boolean => Object.prototype.hasOwnProperty.call(overrides, id)

function effectiveKeysOf(def: CommandDefinition): {
  keys?: string
  altKeys: readonly string[]
  customized: boolean
} {
  if (hasOverride(def.id)) {
    const value = overrides[def.id]
    return { keys: value ?? undefined, altKeys: [], customized: true }
  }
  return {
    keys: def.keys,
    altKeys: def.altKeys ?? [],
    customized: false
  }
}

/** Replaces all persisted shortcut overrides (typically synced from settings.json). */
export function setShortcutOverrides(next: ShortcutOverrides | undefined): void {
  const clean = sanitizeOverrides(next)
  if (sameOverrides(overrides, clean)) return
  overrides = clean
  writeStoredOverrides(clean)
  emit()
}

/** Sets or clears (null) a single command's shortcut override; removes the override if equal to defaultKeys. */
export function setShortcutOverride(
  id: string,
  keys: string | null,
  defaultKeys?: string
): ShortcutOverrides {
  const normalized = keys === null ? null : normalizeKeys(keys)
  if (keys !== null && !normalized) return overrides
  const next: ShortcutOverrides = { ...overrides }
  const defNorm = defaultKeys ? normalizeKeys(defaultKeys) : null
  if (normalized === defNorm) {
    delete next[id]
  } else {
    next[id] = normalized
  }
  if (sameOverrides(overrides, next)) return overrides
  overrides = next
  writeStoredOverrides(next)
  emit()
  return overrides
}

/** Restores a single command to its default keybinding. */
export function resetShortcutOverride(id: string): ShortcutOverrides {
  if (!hasOverride(id)) return overrides
  const next: ShortcutOverrides = { ...overrides }
  delete next[id]
  overrides = next
  writeStoredOverrides(next)
  emit()
  return overrides
}

/** Restores all commands to their default keybindings. */
export function resetAllShortcutOverrides(): ShortcutOverrides {
  if (Object.keys(overrides).length === 0) return overrides
  overrides = {}
  writeStoredOverrides(overrides)
  emit()
  return overrides
}

export function getShortcutOverrides(): Readonly<ShortcutOverrides> {
  return overrides
}

/** Temporarily pauses global command key dispatch while recording a new shortcut. */
export function setShortcutCaptureActive(active: boolean): void {
  captureCount = Math.max(0, captureCount + (active ? 1 : -1))
}

export function isShortcutCaptureActive(): boolean {
  return captureCount > 0
}

const evalActive = (def: CommandDefinition): boolean => (def.when ? Boolean(def.when()) : true)
const evalEnabled = (def: CommandDefinition): boolean =>
  def.enabled ? Boolean(def.enabled()) : true

const resolveEntry = (def: CommandDefinition): ResolvedCommand => {
  const active = evalActive(def)
  const enabled = active && evalEnabled(def)
  const { keys, altKeys, customized } = effectiveKeysOf(def)
  // Commands hidden from help only because of a range summary (e.g. screen.review) surface when customized.
  const showInHelp = (def.inHelp !== false || (customized && def.palette !== false)) && !!keys
  return {
    id: def.id,
    label: def.label,
    category: def.category,
    scope: def.scope ?? 'global',
    keywords: def.keywords ?? [],
    description: def.description,
    keys,
    defaultKeys: def.keys,
    customized,
    altKeys,
    icon: def.icon,
    badge: def.badge,
    active,
    enabled,
    palette: def.palette !== false,
    inHelp: showInHelp,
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
  prev.defaultKeys === next.defaultKeys &&
  prev.customized === next.customized &&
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
  const { keys, altKeys } = effectiveKeysOf(def)
  if (keys && matches(e, keys)) return true
  for (const k of altKeys) {
    if (matches(e, k)) return true
  }
  return false
}

/** Dispatches a keyboard event against the unified command registry. Exported for tests. */
export function dispatchCommandKey(
  e: KeyLike & { target?: EventTarget | null; preventDefault?: () => void }
): boolean {
  if (captureCount > 0) return false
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

/** Returns the effective active keybinding for `id`, honoring persisted overrides even before registration. */
export function getCommandKeys(id: string, fallback?: string): string | undefined {
  if (hasOverride(id)) return overrides[id] ?? undefined
  const cmd = getCommand(id)
  if (cmd) return cmd.keys
  return fallback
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
    .filter((c) => {
      if (!c.inHelp || !c.keys) return false
      const keyId = keyCanonicalId(c.keys)
      if (seenKeys.has(keyId)) return false
      seenKeys.add(keyId)
      return true
    })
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

export function useShortcutOverrides(): Readonly<ShortcutOverrides> {
  return useSyncExternalStore(
    subscribe,
    () => overrides,
    () => ({})
  )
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
  const currentOverrides = useShortcutOverrides()
  if (id && Object.prototype.hasOwnProperty.call(currentOverrides, id)) {
    return currentOverrides[id] ?? undefined
  }
  return cmd ? cmd.keys : fallback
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
