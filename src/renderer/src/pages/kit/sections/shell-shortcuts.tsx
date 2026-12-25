import { useState, type ReactElement } from 'react'
import { Focus, Keyboard, RotateCw } from 'lucide-react'
import {
  executeCommand,
  resetShortcutOverride,
  setShortcutOverride,
  useCommand,
  useCommands,
  useShortcutOverrides,
  type ShortcutOverrides
} from '@/shared/lib/commands'
import { Kbd } from '@/shared/ui/common/parts'
import { ShortcutsDialog } from '@/widgets/workbench-shell/ui/ShortcutsDialog'
import { ShortcutsManager } from '@/features/shortcuts/ui/ShortcutsManager'
import type { CommandCatalogEntry } from '@/features/shortcuts/model/catalog'
import { Button } from '@/shared/ui/primitives/button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { Specimen } from './shell-demo/Specimen'

export const meta = { group: 'Shell', title: 'Shortcuts and focus order' }

const ORDER = [
  ['Skip link', 'First Tab on the page jumps straight to the screen.'],
  ['Title bar', 'App mark, breadcrumb and build switcher, search, setup, actions.'],
  ['Screen tabs', 'One stop; arrow keys move between screens.'],
  ['Dock toggles', 'Editor, Chat, Activity (Ctrl I, Ctrl J, Ctrl `).'],
  ['Screen', 'The canvas and its overlays.'],
  ['Right dock', 'One column at a time, tabs first.'],
  ['Bottom dock', 'Activity.']
]

const DEMO_ROTATE = 'kit.demo.rotate'
const DEMO_ISOLATE = 'kit.demo.isolate'
const DEMO_LOG_SAVE = 'kit.demo.logSave'

const DEMO_CATALOG: readonly CommandCatalogEntry[] = [
  {
    id: DEMO_ROTATE,
    label: 'Rotate the view a quarter turn',
    category: 'Kit demo',
    scope: 'viewer',
    defaultKeys: 'Alt+R',
    keywords: ['rotate', 'camera']
  },
  {
    id: DEMO_ISOLATE,
    label: 'Isolate selected part',
    category: 'Kit demo',
    scope: 'workspace',
    defaultKeys: 'Alt+I',
    keywords: ['isolate', 'part']
  },
  {
    id: DEMO_LOG_SAVE,
    label: 'Save design log',
    category: 'Design log',
    scope: 'design-log',
    defaultKeys: 'Alt+S',
    keywords: ['save', 'log']
  }
]

export default function ShortcutsDemo(): ReactElement {
  const [open, setOpen] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const [last, setLast] = useState<string | null>(null)
  const [demoOverrides, setDemoOverrides] = useState<ShortcutOverrides>({})
  const liveOverrides = useShortcutOverrides()

  useCommands([
    {
      id: DEMO_ROTATE,
      keys: 'Alt+R',
      label: 'Rotate the view a quarter turn',
      category: 'Kit demo',
      scope: 'viewer',
      keywords: ['rotate', 'camera', 'kit'],
      icon: RotateCw,
      run: ({ source }) => setLast(`Rotate the view a quarter turn (${source})`)
    },
    {
      id: DEMO_ISOLATE,
      keys: 'Alt+I',
      label: 'Isolate selected part',
      category: 'Kit demo',
      scope: 'workspace',
      keywords: ['isolate', 'part', 'kit'],
      icon: Focus,
      enabled: () => hasSelection,
      run: ({ source }) => setLast(`Isolate selected part (${source})`)
    }
  ])

  const rotateCmd = useCommand(DEMO_ROTATE)
  const isolateCmd = useCommand(DEMO_ISOLATE)
  const mergedOverrides: ShortcutOverrides = { ...liveOverrides, ...demoOverrides }

  const onSetDemoOverride = (id: string, keys: string | null, defaultKeys?: string): void => {
    setShortcutOverride(id, keys, defaultKeys)
    setDemoOverrides((prev) => {
      const next = { ...prev }
      if (keys === defaultKeys) delete next[id]
      else next[id] = keys
      return next
    })
  }

  const onResetDemoOne = (id: string): void => {
    resetShortcutOverride(id)
    setDemoOverrides((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const onResetDemoAll = (): void => {
    for (const item of DEMO_CATALOG) resetShortcutOverride(item.id)
    setDemoOverrides({})
  }

  const onUnbindDemoConflicts = (ids: readonly string[]): void => {
    for (const id of ids) onSetDemoOverride(id, null)
  }

  return (
    <div>
      <p className="mb-4 max-w-prose text-fg-secondary">
        Screens register commands once with stable IDs, predicates, and handlers; the Command
        Palette (Ctrl+K), Keyboard shortcuts list (?), tooltips, and menus all read from the same
        registry and stay synchronized when shortcuts are customized, cleared, or reset.
      </p>
      <Specimen label="Unified command registry" className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={() => setOpen(true)}>
          <Keyboard aria-hidden="true" />
          Show all shortcuts
        </Button>
        <Button variant="outline" onClick={() => setHasSelection((v) => !v)}>
          {hasSelection ? 'Clear mock selection' : 'Select mock part'}
        </Button>
        <Button
          variant="outline"
          disabled={!isolateCmd?.enabled}
          onClick={() => void executeCommand(DEMO_ISOLATE, 'button')}
        >
          <Focus aria-hidden="true" />
          Isolate part {isolateCmd?.keys && <Shortcut keys={isolateCmd.keys} />}
        </Button>
        <span className="text-fg-secondary">
          Try{' '}
          {rotateCmd?.keys ? (
            <Kbd keys={rotateCmd.keys} className="pointer-coarse:inline-flex" />
          ) : (
            'unbound'
          )}{' '}
          or{' '}
          {isolateCmd?.keys ? (
            <Kbd keys={isolateCmd.keys} className="pointer-coarse:inline-flex" />
          ) : (
            'unbound'
          )}
        </span>
        <output aria-live="polite" className="text-fg">
          {last ? `Ran: ${last}` : 'Nothing run yet'}
        </output>
        <ShortcutsDialog open={open} onOpenChange={setOpen} />
      </Specimen>
      <Specimen label="Configurable shortcuts with scope-aware conflict detection">
        <ShortcutsManager
          catalog={DEMO_CATALOG}
          overrides={mergedOverrides}
          onSetOverride={onSetDemoOverride}
          onResetOne={onResetDemoOne}
          onResetAll={onResetDemoAll}
          onUnbindConflicts={onUnbindDemoConflicts}
        />
      </Specimen>
      <Specimen label="Focus order in the workbench; F6 and Shift F6 jump between regions">
        <ol className="grid gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr]">
          {ORDER.map(([name, what], i) => (
            <li key={name} className="contents">
              <span className="font-medium">
                {i + 1}. {name}
              </span>
              <span className="text-fg-secondary">{what}</span>
            </li>
          ))}
        </ol>
      </Specimen>
    </div>
  )
}
