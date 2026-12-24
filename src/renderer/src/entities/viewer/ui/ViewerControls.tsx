import { useState, type ReactElement } from 'react'
import { Toolbar } from 'radix-ui'
import { Focus, Layers, LocateFixed, X } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Slider } from '@/shared/ui/primitives/slider'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { Tip } from '@/shared/ui/common/Tip'
import { COMMAND_IDS, useCommandKeys, useCommands } from '@/shared/lib/commands'
import { ariaKeyShortcuts } from '@/shared/lib/keys'
import { ViewerOverlay, ViewerSegmented, ViewerToolbarSeparator } from './ViewerOverlay'
import { viewerToolButton } from '../model/styles'

export type ColorBy = 'blocks' | 'parts'

export function PartsToolbar({
  colorBy,
  onColorBy,
  isolate,
  onIsolate,
  onFocus,
  selected,
  onClear,
  className
}: {
  colorBy: ColorBy
  onColorBy: (v: ColorBy) => void
  isolate: boolean
  onIsolate: (on: boolean) => void
  onFocus?: () => void
  selected: number
  onClear: () => void
  className?: string
}): ReactElement {
  const none = selected === 0
  const focusKeys = useCommandKeys(COMMAND_IDS.workspaceFocusPart)
  const isolateKeys = useCommandKeys(COMMAND_IDS.workspaceIsolatePart)
  return (
    <Toolbar.Root
      aria-label="Parts"
      className={cn('viewer-overlay flex flex-wrap items-center gap-0.5 p-1 text-fg', className)}
    >
      <span className="px-1.5 text-xs text-fg-muted">Color by</span>
      <ViewerSegmented
        label="Color by"
        value={colorBy}
        onChange={onColorBy}
        options={[
          { value: 'blocks', label: 'Blocks' },
          { value: 'parts', label: 'Parts' }
        ]}
      />
      <ViewerToolbarSeparator />
      {onFocus && (
        <Tip
          side="bottom"
          label={
            <>
              {none ? 'Pick a part to focus it' : 'Focus selected part'}
              {focusKeys && <Shortcut keys={focusKeys} />}
            </>
          }
        >
          <Toolbar.Button
            disabled={none}
            aria-keyshortcuts={ariaKeyShortcuts(focusKeys)}
            onClick={onFocus}
            className={viewerToolButton}
          >
            <LocateFixed aria-hidden="true" />
            Focus
          </Toolbar.Button>
        </Tip>
      )}
      <Tip
        side="bottom"
        label={
          <>
            {none
              ? 'Pick a part to isolate it'
              : isolate
                ? 'Show all parts'
                : 'Show only the selected parts'}
            {isolateKeys && <Shortcut keys={isolateKeys} />}
          </>
        }
      >
        <Toolbar.Button
          aria-pressed={isolate}
          disabled={none && !isolate}
          aria-keyshortcuts={ariaKeyShortcuts(isolateKeys)}
          onClick={() => onIsolate(!isolate)}
          className={cn(viewerToolButton, 'aria-pressed:bg-primary-subtle')}
        >
          <Focus aria-hidden="true" />
          Isolate
        </Toolbar.Button>
      </Tip>
      {!none && (
        <>
          <ViewerToolbarSeparator />
          <span className="px-1.5 text-sm text-fg-secondary tabular-nums" aria-live="polite">
            {selected} selected
          </span>
          <Tip side="bottom" label="Clear the selection">
            <Toolbar.Button
              aria-label="Clear the selection"
              onClick={onClear}
              className={viewerToolButton}
            >
              <X aria-hidden="true" />
            </Toolbar.Button>
          </Tip>
        </>
      )}
    </Toolbar.Root>
  )
}

export function ClipHeightControl({
  value,
  min,
  max,
  onChange,
  shortcuts = true,
  orientation = 'horizontal',
  className
}: {
  value: number
  min: number
  max: number
  onChange: (y: number) => void
  /** Register [ and ] (one control per screen does). */
  shortcuts?: boolean
  orientation?: 'horizontal' | 'vertical'
  className?: string
}): ReactElement {
  const [open, setOpen] = useState(false)
  const clamp = (y: number): number => Math.min(max, Math.max(min, y))
  useCommands(
    shortcuts
      ? [
          {
            id: COMMAND_IDS.viewClipLower,
            keys: '[',
            label: 'Clip one layer lower',
            category: 'View',
            scope: 'viewer',
            keywords: ['clip', 'height', 'layer', 'slice', 'down'],
            palette: false,
            run: () => onChange(clamp(value - 1))
          },
          {
            id: COMMAND_IDS.viewClipHigher,
            keys: ']',
            label: 'Clip one layer higher',
            category: 'View',
            scope: 'viewer',
            keywords: ['clip', 'height', 'layer', 'slice', 'up'],
            palette: false,
            run: () => onChange(clamp(value + 1))
          }
        ]
      : []
  )
  const lowerKey = useCommandKeys(COMMAND_IDS.viewClipLower, '[')
  const higherKey = useCommandKeys(COMMAND_IDS.viewClipHigher, ']')
  const keyHint = [lowerKey, higherKey].filter(Boolean).join(' ')
  const all = value >= max
  const vertical = orientation === 'vertical'
  const readout = (
    <output
      className={cn(
        'min-w-0 shrink-0 font-mono text-xs whitespace-nowrap text-fg tabular-nums',
        vertical ? 'text-center' : 'text-right'
      )}
      style={{ width: `${Math.max(3, 2 + Math.max(String(min).length, String(max).length))}ch` }}
      aria-hidden="true"
    >
      {all ? 'All' : `Y ${value}`}
    </output>
  )
  const slider = (
    <Slider
      aria-label="Clip height"
      aria-valuetext={all ? 'All layers' : `Y ${value}`}
      aria-keyshortcuts={ariaKeyShortcuts(keyHint)}
      orientation={orientation}
      min={min}
      max={max}
      step={1}
      value={[value]}
      onValueChange={([y]) => onChange(y)}
      className={vertical ? 'min-h-44 flex-1' : 'w-28'}
    />
  )
  return vertical ? (
    <ViewerOverlay
      className={cn(
        'flex min-w-(--density-control) flex-col items-center gap-1 px-1 pt-1',
        open ? 'pb-2.5' : 'self-start pb-1',
        className
      )}
    >
      <Tip side="left" label={open ? 'Hide clip height' : 'Show clip height'}>
        <button
          type="button"
          aria-label="Clip height"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={viewerToolButton}
        >
          <Layers aria-hidden="true" />
        </button>
      </Tip>
      {/* a clipped build keeps its readout, so hidden layers are never a surprise */}
      {(open || !all) && readout}
      {open && slider}
    </ViewerOverlay>
  ) : (
    <ViewerOverlay
      className={cn('flex h-(--density-control) items-center gap-2 px-2.5', className)}
    >
      <Layers aria-hidden="true" className="size-4 shrink-0 text-fg-secondary" />
      <span aria-hidden="true" className="text-sm text-fg-secondary">
        Height
      </span>
      {slider}
      {readout}
    </ViewerOverlay>
  )
}
