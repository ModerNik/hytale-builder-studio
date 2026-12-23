import {
  COMMAND_IDS,
  editorToolCommandId,
  panelCommandId,
  screenCommandId,
  type CommandCategory,
  type CommandScope,
  type ResolvedCommand,
  type ShortcutOverrides
} from '@/shared/lib/commands'
import { keyCanonicalId, normalizeKeys } from '@/shared/lib/keys'

export interface CommandCatalogEntry {
  id: string
  label: string
  category: CommandCategory
  scope: CommandScope
  defaultKeys?: string
  altKeys?: readonly string[]
  keywords?: readonly string[]
  /** Commands in the same exclusiveGroup represent mutually exclusive transient modes (e.g. Escape cancels). */
  exclusiveGroup?: string
}

export interface ConfigurableCommand extends CommandCatalogEntry {
  /** Effective active shortcut after applying user overrides (undefined when unbound). */
  keys?: string
  /** Effective alternate shortcuts (empty when overridden). */
  effectiveAltKeys: readonly string[]
  /** True when an override or explicit unbind exists for this command ID. */
  customized: boolean
}

export interface ShortcutConflict {
  commandId: string
  label: string
  scope: CommandScope
  category: CommandCategory
  keys: string
  isAlt?: boolean
}

export const SCOPE_LABELS: Record<CommandScope, string> = {
  global: 'Global',
  build: 'Build',
  workspace: 'Workspace',
  viewer: '3D View',
  editor: 'Editor',
  review: 'Review',
  site: 'Location',
  agent: 'Chat',
  'design-log': 'Design log'
}

export const CATEGORY_ORDER: readonly string[] = [
  'App',
  'Workspace',
  'Build',
  'Agent',
  'Panels',
  'Screens',
  'View',
  'Editor',
  'Design log',
  'Focus',
  'Help'
]

/**
 * Canonical catalog of configurable commands so Settings → Keyboard shortcuts can view, customize,
 * detect conflicts for, and reset commands even when their owning screen is not currently mounted.
 */
export const COMMAND_CATALOG: readonly CommandCatalogEntry[] = [
  // App
  {
    id: COMMAND_IDS.appPalette,
    label: 'Search builds and commands',
    category: 'App',
    scope: 'global',
    defaultKeys: 'Ctrl+K',
    keywords: ['search', 'palette', 'find', 'command']
  },
  {
    id: COMMAND_IDS.appActivity,
    label: 'Background activity',
    category: 'App',
    scope: 'global',
    defaultKeys: 'Ctrl+Shift+B',
    keywords: ['activity', 'jobs', 'running', 'exports']
  },
  {
    id: COMMAND_IDS.appSettings,
    label: 'Open Settings',
    category: 'App',
    scope: 'global',
    defaultKeys: 'Ctrl+,',
    keywords: ['settings', 'preferences']
  },
  {
    id: COMMAND_IDS.appHome,
    label: 'All builds',
    category: 'App',
    scope: 'global',
    keywords: ['gallery', 'home', 'builds']
  },
  {
    id: COMMAND_IDS.buildNew,
    label: 'New build',
    category: 'App',
    scope: 'global',
    keywords: ['create', 'new', 'build']
  },
  {
    id: COMMAND_IDS.buildImport,
    label: 'Import builds',
    category: 'App',
    scope: 'global',
    keywords: ['import', 'folder', 'builds']
  },
  {
    id: COMMAND_IDS.appLabs,
    label: 'Labs: palette, kit catalog, prefabs',
    category: 'App',
    scope: 'global',
    keywords: ['labs', 'palette', 'kit', 'prefabs']
  },
  {
    id: COMMAND_IDS.appDocs,
    label: 'Documentation',
    category: 'App',
    scope: 'global',
    keywords: ['docs', 'guide', 'manual']
  },

  // Agent
  {
    id: COMMAND_IDS.agentOpenApprovals,
    label: 'Review pending approvals',
    category: 'Agent',
    scope: 'global',
    defaultKeys: 'Ctrl+Shift+A',
    keywords: ['approvals', 'permissions', 'asks', 'agent']
  },

  // Workspace
  {
    id: COMMAND_IDS.workspaceView3d,
    label: '3D view',
    category: 'Workspace',
    scope: 'workspace',
    defaultKeys: '1',
    keywords: ['3d', 'canvas', 'viewport']
  },
  {
    id: COMMAND_IDS.workspaceCompare,
    label: 'Compare side by side',
    category: 'Workspace',
    scope: 'workspace',
    defaultKeys: '2',
    keywords: ['compare', 'versions', 'diff']
  },
  {
    id: COMMAND_IDS.workspaceCompareChanges,
    label: 'Highlight changes',
    category: 'Workspace',
    scope: 'workspace',
    defaultKeys: '3',
    keywords: ['compare', 'diff', 'voxel', 'changes']
  },
  {
    id: COMMAND_IDS.workspaceFocusPart,
    label: 'Focus selected part',
    category: 'Workspace',
    scope: 'workspace',
    defaultKeys: 'F',
    keywords: ['focus', 'part', 'locate', 'camera']
  },
  {
    id: COMMAND_IDS.workspaceIsolatePart,
    label: 'Isolate selected parts',
    category: 'Workspace',
    scope: 'workspace',
    defaultKeys: 'Shift+I',
    keywords: ['isolate', 'part', 'solo']
  },
  {
    id: COMMAND_IDS.workspaceToggleProjection,
    label: 'Toggle perspective / isometric view',
    category: 'Workspace',
    scope: 'workspace',
    keywords: ['projection', 'perspective', 'isometric', 'camera']
  },

  // Build
  {
    id: COMMAND_IDS.buildDraft,
    label: 'Generate draft',
    category: 'Build',
    scope: 'build',
    defaultKeys: 'Ctrl+Enter',
    keywords: ['draft', 'build', 'generate']
  },
  {
    id: COMMAND_IDS.buildCheck,
    label: 'Check build',
    category: 'Build',
    scope: 'build',
    keywords: ['check', 'lint', 'verify']
  },
  {
    id: COMMAND_IDS.buildRender,
    label: 'Render & export images',
    category: 'Build',
    scope: 'build',
    defaultKeys: 'Ctrl+Shift+E',
    keywords: ['render', 'studio', 'export', 'image']
  },
  {
    id: COMMAND_IDS.buildLatestRender,
    label: 'Open latest render',
    category: 'Build',
    scope: 'build',
    defaultKeys: 'Ctrl+Shift+L',
    keywords: ['latest', 'render', 'sheet', 'lightbox']
  },
  {
    id: COMMAND_IDS.buildExport,
    label: 'Export build',
    category: 'Build',
    scope: 'build',
    keywords: ['export', 'ship', 'prefab', 'lpf']
  },
  {
    id: COMMAND_IDS.buildDraftSettings,
    label: 'Draft settings',
    category: 'Build',
    scope: 'workspace',
    keywords: ['draft', 'options', 'settings']
  },
  {
    id: COMMAND_IDS.buildImportSchematic,
    label: 'Import prefab',
    category: 'Build',
    scope: 'workspace',
    keywords: ['import', 'prefab', 'lpf']
  },
  {
    id: COMMAND_IDS.buildUpgradeTarget,
    label: 'Change version',
    category: 'Build',
    scope: 'workspace',
    keywords: ['hytale', 'patchline', 'version', 'target']
  },
  {
    id: COMMAND_IDS.buildDeleteVersion,
    label: 'Delete selected version',
    category: 'Build',
    scope: 'workspace',
    keywords: ['delete', 'remove', 'version']
  },
  {
    id: COMMAND_IDS.buildStop,
    label: 'Stop the running build',
    category: 'Build',
    scope: 'workspace',
    defaultKeys: 'Escape',
    exclusiveGroup: 'cancel-mode',
    keywords: ['stop', 'cancel', 'abort', 'job']
  },

  // Panels
  {
    id: panelCommandId('editor'),
    label: 'Toggle Editor panel',
    category: 'Panels',
    scope: 'workspace',
    defaultKeys: 'Ctrl+I',
    keywords: ['panel', 'dock', 'editor']
  },
  {
    id: panelCommandId('assistant'),
    label: 'Toggle Chat panel',
    category: 'Panels',
    scope: 'build',
    defaultKeys: 'Ctrl+J',
    keywords: ['panel', 'dock', 'chat', 'assistant']
  },
  {
    id: panelCommandId('activity'),
    label: 'Toggle Activity panel',
    category: 'Panels',
    scope: 'workspace',
    defaultKeys: 'Ctrl+`',
    keywords: ['panel', 'dock', 'activity']
  },
  {
    id: panelCommandId('review'),
    label: 'Toggle Review panel',
    category: 'Panels',
    scope: 'review',
    defaultKeys: 'Ctrl+I',
    keywords: ['panel', 'dock', 'review']
  },
  {
    id: panelCommandId('site-inspector'),
    label: 'Toggle Location panel',
    category: 'Panels',
    scope: 'site',
    defaultKeys: 'Ctrl+I',
    keywords: ['panel', 'dock', 'site', 'inspector']
  },

  // Screens
  {
    id: COMMAND_IDS.screenNext,
    label: 'Next screen',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+Tab',
    keywords: ['screen', 'tab', 'next']
  },
  {
    id: COMMAND_IDS.screenPrev,
    label: 'Previous screen',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+Shift+Tab',
    keywords: ['screen', 'tab', 'previous']
  },
  {
    id: screenCommandId('workspace'),
    label: 'Go to Workspace',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+1',
    keywords: ['screen', 'workspace']
  },
  {
    id: screenCommandId('review'),
    label: 'Go to Review',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+2',
    keywords: ['screen', 'review']
  },
  {
    id: screenCommandId('variants'),
    label: 'Go to Variants',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+3',
    keywords: ['screen', 'variants']
  },
  {
    id: screenCommandId('site'),
    label: 'Go to Location',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+4',
    keywords: ['screen', 'location', 'site']
  },
  {
    id: screenCommandId('refs'),
    label: 'Go to References',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+5',
    keywords: ['screen', 'refs', 'references']
  },
  {
    id: screenCommandId('log'),
    label: 'Go to Design log',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+6',
    keywords: ['screen', 'design', 'log']
  },
  {
    id: screenCommandId('ship'),
    label: 'Go to Export',
    category: 'Screens',
    scope: 'build',
    defaultKeys: 'Ctrl+7',
    keywords: ['screen', 'export', 'ship']
  },

  // View
  {
    id: COMMAND_IDS.viewClipLower,
    label: 'Clip one layer lower',
    category: 'View',
    scope: 'viewer',
    defaultKeys: '[',
    keywords: ['clip', 'height', 'layer', 'down']
  },
  {
    id: COMMAND_IDS.viewClipHigher,
    label: 'Clip one layer higher',
    category: 'View',
    scope: 'viewer',
    defaultKeys: ']',
    keywords: ['clip', 'height', 'layer', 'up']
  },

  // Editor
  {
    id: COMMAND_IDS.editorUndo,
    label: 'Undo hand edit',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Ctrl+Z',
    keywords: ['undo', 'revert', 'edit']
  },
  {
    id: COMMAND_IDS.editorRedo,
    label: 'Redo hand edit',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Ctrl+Y',
    altKeys: ['Ctrl+Shift+Z'],
    keywords: ['redo', 'edit']
  },
  {
    id: editorToolCommandId('select'),
    label: 'Select tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'S',
    keywords: ['tool', 'select']
  },
  {
    id: editorToolCommandId('place'),
    label: 'Place tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'P',
    keywords: ['tool', 'place']
  },
  {
    id: editorToolCommandId('erase'),
    label: 'Erase tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'E',
    keywords: ['tool', 'erase']
  },
  {
    id: editorToolCommandId('pick'),
    label: 'Pick tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'I',
    keywords: ['tool', 'pick', 'eyedropper']
  },
  {
    id: editorToolCommandId('brush'),
    label: 'Brush tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'B',
    keywords: ['tool', 'brush']
  },
  {
    id: editorToolCommandId('paint'),
    label: 'Paint tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'N',
    keywords: ['tool', 'paint']
  },
  {
    id: editorToolCommandId('fill'),
    label: 'Fill tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'G',
    keywords: ['tool', 'fill', 'bucket']
  },
  {
    id: editorToolCommandId('shape'),
    label: 'Shape tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'U',
    keywords: ['tool', 'shape']
  },
  {
    id: editorToolCommandId('terrain'),
    label: 'Terrain tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'T',
    keywords: ['tool', 'terrain']
  },
  {
    id: editorToolCommandId('transform'),
    label: 'Transform tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'M',
    keywords: ['tool', 'transform', 'move']
  },
  {
    id: editorToolCommandId('ruler'),
    label: 'Ruler tool',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'L',
    keywords: ['tool', 'ruler', 'measure']
  },
  {
    id: COMMAND_IDS.editorEraseSelection,
    label: 'Erase the selection',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Delete',
    keywords: ['delete', 'erase', 'selection']
  },
  {
    id: COMMAND_IDS.editorBrushSmaller,
    label: 'Smaller brush',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: '-',
    keywords: ['brush', 'size', 'smaller']
  },
  {
    id: COMMAND_IDS.editorBrushBigger,
    label: 'Bigger brush',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: '=',
    keywords: ['brush', 'size', 'bigger']
  },
  {
    id: COMMAND_IDS.editorTurnCcw,
    label: 'Turn selection anticlockwise',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Q',
    keywords: ['turn', 'rotate', 'anticlockwise']
  },
  {
    id: COMMAND_IDS.editorTurnCw,
    label: 'Turn selection clockwise',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'R',
    keywords: ['turn', 'rotate', 'clockwise']
  },
  {
    id: COMMAND_IDS.editorApplyTransform,
    label: 'Apply transform',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Enter',
    keywords: ['transform', 'apply', 'confirm']
  },
  {
    id: COMMAND_IDS.editorCancelTransform,
    label: 'Cancel transform',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Escape',
    exclusiveGroup: 'cancel-mode',
    keywords: ['transform', 'cancel']
  },
  {
    id: COMMAND_IDS.editorCancelStroke,
    label: 'Cancel stroke',
    category: 'Editor',
    scope: 'editor',
    defaultKeys: 'Escape',
    exclusiveGroup: 'cancel-mode',
    keywords: ['stroke', 'cancel']
  },

  // Design log
  {
    id: COMMAND_IDS.logSave,
    label: 'Save design log',
    category: 'Design log',
    scope: 'design-log',
    defaultKeys: 'Ctrl+S',
    keywords: ['save', 'design', 'log']
  },
  {
    id: COMMAND_IDS.logCancel,
    label: 'Cancel editing design log',
    category: 'Design log',
    scope: 'design-log',
    defaultKeys: 'Escape',
    exclusiveGroup: 'cancel-mode',
    keywords: ['cancel', 'design', 'log']
  },

  // Focus & Help
  {
    id: COMMAND_IDS.focusNextRegion,
    label: 'Next region',
    category: 'Focus',
    scope: 'global',
    defaultKeys: 'F6',
    keywords: ['focus', 'region', 'landmark']
  },
  {
    id: COMMAND_IDS.focusPrevRegion,
    label: 'Previous region',
    category: 'Focus',
    scope: 'global',
    defaultKeys: 'Shift+F6',
    keywords: ['focus', 'region', 'landmark']
  },
  {
    id: COMMAND_IDS.helpShortcuts,
    label: 'Keyboard shortcuts',
    category: 'Help',
    scope: 'global',
    defaultKeys: '?',
    keywords: ['help', 'shortcuts', 'hotkeys']
  }
]

const DISJOINT_SCREEN_SCOPES = new Set<CommandScope>(['workspace', 'review', 'site', 'design-log'])

/**
 * Returns true when two command scopes can be active simultaneously in the UI.
 * Screen-exclusive scopes (`workspace`/`editor` vs `review` vs `site` vs `design-log`) do not overlap,
 * while `global`, `build`, and `agent` overlap with all screens.
 */
export function scopesOverlap(a: CommandScope, b: CommandScope): boolean {
  if (a === b) return true
  if (a === 'global' || b === 'global') return true
  if (a === 'build' || b === 'build') return true
  if (a === 'agent' || b === 'agent') return true
  if (a === 'design-log' || b === 'design-log') return false
  if (a === 'viewer' || b === 'viewer') return true
  if (a === 'editor' || b === 'editor') {
    const other = a === 'editor' ? b : a
    return other === 'workspace'
  }
  if (DISJOINT_SCREEN_SCOPES.has(a) && DISJOINT_SCREEN_SCOPES.has(b)) return false
  return true
}

/**
 * Merges the static catalog with any live registered commands and resolves effective bindings
 * from the given persisted `overrides`.
 */
export function resolveConfigurableCommands(
  overrides: Readonly<ShortcutOverrides>,
  liveCommands: readonly ResolvedCommand[] = [],
  catalog: readonly CommandCatalogEntry[] = COMMAND_CATALOG
): ConfigurableCommand[] {
  const byId = new Map<string, CommandCatalogEntry>()
  for (const item of catalog) byId.set(item.id, item)
  for (const cmd of liveCommands) {
    if (cmd.id.startsWith('shortcut:')) continue
    const existing = byId.get(cmd.id)
    if (!existing) {
      byId.set(cmd.id, {
        id: cmd.id,
        label: cmd.label,
        category: cmd.category,
        scope: cmd.scope,
        defaultKeys: cmd.defaultKeys,
        altKeys: cmd.altKeys,
        keywords: cmd.keywords
      })
    }
  }

  const out: ConfigurableCommand[] = []
  for (const entry of byId.values()) {
    const hasCustom = Object.prototype.hasOwnProperty.call(overrides, entry.id)
    const keys = hasCustom ? (overrides[entry.id] ?? undefined) : entry.defaultKeys
    out.push({
      ...entry,
      keys,
      effectiveAltKeys: hasCustom ? [] : (entry.altKeys ?? []),
      customized: hasCustom
    })
  }
  return out
}

/**
 * Finds all commands in `items` whose effective keybindings collide with `candidateKeys`
 * for `commandId` in an overlapping scope.
 */
export function findShortcutConflicts(
  items: readonly ConfigurableCommand[],
  commandId: string,
  candidateKeys: string | null | undefined
): ShortcutConflict[] {
  if (!candidateKeys) return []
  const norm = normalizeKeys(candidateKeys)
  if (!norm) return []
  const wantId = keyCanonicalId(norm)
  const self = items.find((item) => item.id === commandId)
  if (!self) return []

  const conflicts: ShortcutConflict[] = []
  for (const other of items) {
    if (other.id === self.id) continue
    if (!scopesOverlap(self.scope, other.scope)) continue
    if (self.exclusiveGroup && self.exclusiveGroup === other.exclusiveGroup) continue

    if (other.keys && keyCanonicalId(other.keys) === wantId) {
      conflicts.push({
        commandId: other.id,
        label: other.label,
        scope: other.scope,
        category: other.category,
        keys: other.keys
      })
      continue
    }
    for (const alt of other.effectiveAltKeys) {
      if (keyCanonicalId(alt) === wantId) {
        conflicts.push({
          commandId: other.id,
          label: other.label,
          scope: other.scope,
          category: other.category,
          keys: alt,
          isAlt: true
        })
        break
      }
    }
  }
  return conflicts
}

/** Computes a map of commandId -> conflicts across all commands in `items`. */
export function computeAllConflicts(
  items: readonly ConfigurableCommand[]
): Map<string, ShortcutConflict[]> {
  const result = new Map<string, ShortcutConflict[]>()
  for (const item of items) {
    if (!item.keys) continue
    const conflicts = findShortcutConflicts(items, item.id, item.keys)
    if (conflicts.length > 0) result.set(item.id, conflicts)
  }
  return result
}

export function categoryRank(category: string): number {
  const idx = CATEGORY_ORDER.indexOf(category)
  return idx === -1 ? CATEGORY_ORDER.length : idx
}
