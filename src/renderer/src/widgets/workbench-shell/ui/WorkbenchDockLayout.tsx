import { useMemo, useRef, type ReactElement, type ReactNode } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { cn } from '@/shared/lib/utils'
import { focusRing } from '@/shared/ui/common/styles'
import {
  committedDockSize,
  docked,
  frontOf,
  remPx,
  tokenPx,
  type DockLayout,
  type DockState,
  type Tier
} from '@/shared/lib/layout'
import { DockGroup, PanelSheet, type WorkbenchPanel } from './Dock'

export interface WorkbenchDockLayoutProps {
  tier: Tier
  panels: WorkbenchPanel[]
  layout: DockLayout
  state: DockState & { sizes: Record<string, number> }
  setSize: (id: string, px: number) => void
  screenHost: HTMLDivElement
  preview?: boolean
  rootEl: HTMLDivElement | null
}

const separator = cn(
  focusRing,
  'relative z-sticky bg-border-default transition-colors duration-fast',
  'aria-[orientation=vertical]:w-px aria-[orientation=horizontal]:h-px',
  // a wider invisible grab area, primary while dragged or focused
  'after:absolute after:inset-y-0 after:-left-1 after:w-2 aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:inset-y-auto aria-[orientation=horizontal]:after:-top-1 aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:w-full',
  'hover:bg-border-strong focus-visible:bg-primary-solid data-[separator=active]:bg-primary-solid'
)

/** Resizable dock layout and mobile panel sheet; loaded lazily only when a screen provides docks. */
export default function WorkbenchDockLayout({
  tier,
  panels,
  layout,
  state,
  setSize,
  screenHost,
  preview,
  rootEl
}: WorkbenchDockLayoutProps): ReactElement {
  const horizontal = useRef<HTMLDivElement>(null)
  const vertical = useRef<HTMLDivElement>(null)
  const Main = preview ? 'section' : 'main'
  const byId = useMemo(() => new Map(panels.map((p) => [p.id, p])), [panels])
  const pick = (ids: string[]): WorkbenchPanel[] => ids.map((id) => byId.get(id)!)
  const rightKey = layout.columns.map((c) => c.join('+')).join('|')
  const minimumWidth = (id: string): number => {
    if (id === 'assistant') return 22 * remPx()
    if (id === 'editor') return 21 * remPx()
    return tokenPx('--dock-min', 240)
  }
  const columnSize = (col: string[]): number =>
    state.sizes[col[0]] ??
    Math.max(...col.map((id) => tokenPx(byId.get(id)?.size ?? '--dock-editor', 300)))

  return (
    <>
      <Group
        key={`h:${tier}:${rightKey}`}
        orientation="horizontal"
        elementRef={horizontal}
        onLayoutChanged={(sizes, meta) => {
          for (const [id] of layout.columns) {
            const size = committedDockSize(
              sizes[`dock-${id}`],
              meta.isUserInteraction,
              horizontal.current,
              'width'
            )
            if (size !== undefined) setSize(id, size)
          }
        }}
        className="min-w-0 flex-1"
      >
        <Panel id="main" minSize="20rem" groupResizeBehavior="preserve-relative-size">
          <Group
            key={`v:${tier}:${layout.bottom.join('+')}`}
            orientation="vertical"
            elementRef={vertical}
            onLayoutChanged={(sizes, meta) => {
              const size = committedDockSize(
                sizes.bottom,
                meta.isUserInteraction,
                vertical.current,
                'height'
              )
              if (size !== undefined) setSize('bottom', size)
            }}
          >
            <Panel id="screen" minSize="10rem" groupResizeBehavior="preserve-relative-size">
              <Main
                ref={(el: HTMLElement | null) => {
                  if (el && screenHost.parentNode !== el) el.appendChild(screenHost)
                }}
                id="workbench-screen"
                tabIndex={-1}
                data-workbench-region=""
                aria-label={preview ? 'Screen' : undefined}
                className="h-full min-h-0 overflow-auto outline-none"
              />
            </Panel>
            {layout.bottom.length > 0 && (
              <>
                <Separator className={separator} />
                <Panel
                  id="bottom"
                  defaultSize={state.sizes.bottom ?? tokenPx('--dock-activity', 220)}
                  minSize="7.5rem"
                  maxSize="70%"
                  groupResizeBehavior="preserve-pixel-size"
                >
                  <DockGroup
                    side="bottom"
                    panels={pick(layout.bottom)}
                    value={frontOf(layout.bottom, state, 'bottom')}
                  />
                </Panel>
              </>
            )}
          </Group>
        </Panel>
        {layout.columns.map((col) => (
          <ColumnPanel
            key={col.join('+')}
            id={col[0]}
            size={columnSize(col)}
            minSize={Math.max(...col.map(minimumWidth))}
          >
            <DockGroup side="right" panels={pick(col)} value={frontOf(col, state, 'right')} />
          </ColumnPanel>
        ))}
      </Group>
      {!docked(tier) && panels.length > 0 && (
        <PanelSheet
          panels={panels}
          tab={layout.sheet?.tab ?? null}
          size={layout.sheet?.size ?? 'half'}
          container={rootEl}
        />
      )}
    </>
  )
}

function ColumnPanel({
  id,
  size,
  minSize,
  children
}: {
  id: string
  size: number
  minSize: number
  children: ReactNode
}): ReactElement {
  return (
    <>
      <Separator className={separator} />
      <Panel
        id={`dock-${id}`}
        defaultSize={Math.max(size, minSize)}
        minSize={minSize}
        maxSize={tokenPx('--dock-max', 560)}
        groupResizeBehavior="preserve-pixel-size"
      >
        {children}
      </Panel>
    </>
  )
}
