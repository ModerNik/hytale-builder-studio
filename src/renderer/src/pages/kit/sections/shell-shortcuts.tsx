import { useState, type ReactElement } from 'react'
import { Keyboard, LocateFixed, RotateCw } from 'lucide-react'
import { executeCommand, useCommand, useCommands } from '@/shared/lib/commands'
import { Kbd } from '@/shared/ui/common/parts'
import { ShortcutsDialog } from '@/widgets/workbench-shell/ui/ShortcutsDialog'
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
const DEMO_FOCUS = 'kit.demo.focus'

export default function ShortcutsDemo(): ReactElement {
  const [open, setOpen] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const [last, setLast] = useState<string | null>(null)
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
      id: DEMO_FOCUS,
      keys: 'Alt+F',
      label: 'Focus selected part',
      category: 'Kit demo',
      scope: 'viewer',
      keywords: ['focus', 'part', 'kit'],
      icon: LocateFixed,
      enabled: () => hasSelection,
      run: ({ source }) => setLast(`Focus selected part (${source})`)
    }
  ])
  const focusCmd = useCommand(DEMO_FOCUS)
  return (
    <div>
      <p className="mb-4 max-w-prose text-fg-secondary">
        Screens register commands once with stable IDs, predicates, and handlers; the Command
        Palette (Ctrl+K), Keyboard shortcuts list (?), tooltips, and menus all read from the same
        registry. Disabled commands stay discoverable without firing, single keys stay out of text
        inputs, and modal dialogs block non-modal shortcuts.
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
          disabled={!focusCmd?.enabled}
          onClick={() => void executeCommand(DEMO_FOCUS, 'button')}
        >
          <LocateFixed aria-hidden="true" />
          Focus part {focusCmd?.keys && <Shortcut keys={focusCmd.keys} />}
        </Button>
        <span className="text-fg-secondary">
          Try <Kbd keys="Alt+R" className="pointer-coarse:inline-flex" /> or{' '}
          <Kbd keys="Alt+F" className="pointer-coarse:inline-flex" />
        </span>
        <output aria-live="polite" className="text-fg">
          {last ? `Ran: ${last}` : 'Nothing run yet'}
        </output>
        <ShortcutsDialog open={open} onOpenChange={setOpen} />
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
