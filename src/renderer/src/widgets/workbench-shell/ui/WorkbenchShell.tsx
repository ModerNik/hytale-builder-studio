// The S3 Workbench shell: title bar, screen tabs with dock toggles, and the screen with its docks.
// It renders whatever screen it is given; tiers come from its own width (container-based, not the window).
//
// Focus order (Tab), and F6 / Shift F6 between these regions:
//   1. Skip link ("Skip to the 3D view") → the screen
//   2. Title bar: home, breadcrumb and build switcher, search, setup chip, app links
//   3. Screen tabs: one Tab stop, arrow keys inside, then More
//   4. Dock toggles
//   5. The screen (toolbar, then the 3D view)
//   6. Right dock columns, left to right
//   7. Bottom dock
// Sheets and dialogs trap focus and give it back to their trigger.
import './shell.css'
import { lazy, Suspense, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/shared/lib/utils'
import {
  defaultDock,
  dockReducer,
  frontOf,
  readStored,
  renamePanel,
  resolveDock,
  tierOf,
  remPx,
  useContainerWidth,
  writeStored,
  type DockAction,
  type DockState
} from '@/shared/lib/layout'
import { COMMAND_IDS, panelCommandId, screenCommandId, useCommands } from '@/shared/lib/commands'
import { WorkbenchContext } from '../model/context'
import { useWindowChrome } from '../model/windowControls'
import type { WorkbenchPanel } from './Dock'
import { ScreenTabs, type Screen } from './ScreenTabs'
import { PanelToggle } from './PanelToggle'
import { WindowControls } from './WindowControls'

// Loaded lazily only when a build screen mounts docks or when the user opens keyboard shortcuts help.
const WorkbenchDockLayout = lazy(() => import('./WorkbenchDockLayout'))
const ShortcutsDialog = lazy(() =>
  import('./ShortcutsDialog').then((m) => ({ default: m.ShortcutsDialog }))
)

interface Remembered extends DockState {
  sizes: Record<string, number> // px: right columns by their first panel, `bottom` for the bottom dock
}

const SCREEN_KEYS = ['1', '2', '3', '4', '5', '6', '7']

export function WorkbenchShell({
  layoutId,
  titleBar,
  screens,
  screen,
  onScreenChange,
  panels,
  skipLabel = 'Skip to the screen',
  shortcuts = true,
  onCustomizeShortcuts,
  preview,
  className,
  children
}: {
  /** Remembered layouts are kept per id and tier, e.g. `workspace` and `review`. */
  layoutId: string
  titleBar: ReactNode
  /** No screens and no panels: an app page (Gallery, Settings) with no document-tabs row. */
  screens: Screen[]
  screen: string
  onScreenChange: (id: string) => void
  panels: WorkbenchPanel[]
  /** Names where the skip link goes, e.g. "Skip to the 3D view". */
  skipLabel?: string
  /** Register the shell's shortcuts (one shell per window does). */
  shortcuts?: boolean
  onCustomizeShortcuts?: () => void
  /** Kit preview: draws the caption inset at a fixed width, without a window drag region, and no landmarks. */
  preview?: { captionInset: number }
  className?: string
  children: ReactNode
}): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const width = useContainerWidth(root)
  const tier = tierOf((width || 1440) / remPx())
  const windowChrome = useWindowChrome()
  const chrome = preview ? 'preview' : windowChrome.isApp ? 'app' : 'web'
  const showCustomControls = !preview && windowChrome.customControls
  const showPreviewControls = !!preview && preview.captionInset > 0
  const controlsMode = showCustomControls ? 'custom' : showPreviewControls ? 'preview' : undefined
  // null until first opened so ShortcutsDialog's chunk stays out of initial boot
  const [help, setHelp] = useState<boolean | null>(null)
  // the dock layout remounts its panels when docks open or the tier changes; the screen renders once into this
  // node, which moves into <main>, so it never reloads (a 3D view, its state)
  const [screenHost] = useState(() => {
    const el = document.createElement('div')
    el.style.display = 'contents'
    return el
  })

  // remembered per layout and tier: open panels, the tab in front, sizes
  const key = `bs.workbench.${layoutId}.${tier}`
  const [store, setStore] = useState<Record<string, Remembered>>({})
  const load = (): Remembered =>
    renamePanel(readStored(key, { ...defaultDock(tier, panels), sizes: {} }), 'inspector', 'editor')
  const state: Remembered = store[key] ?? load()
  const dock = (action: DockAction): void =>
    setStore((all) => {
      const prev = all[key] ?? load()
      const next = { ...prev, ...dockReducer(tier, panels, prev, action) }
      writeStored(key, { ...next, sheet: null }) // a sheet never reopens by itself
      return { ...all, [key]: next }
    })
  const setSize = (id: string, px: number): void =>
    setStore((all) => {
      const prev = all[key] ?? load()
      if (Math.abs((prev.sizes[id] ?? 0) - px) < 1) return all
      const next = { ...prev, sizes: { ...prev.sizes, [id]: Math.round(px) } }
      writeStored(key, { ...next, sheet: null })
      return { ...all, [key]: next }
    })
  const layout = resolveDock(tier, panels, state)
  const openPanels = layout.sheet
    ? [layout.sheet.tab]
    : [
        ...layout.columns.map((col) => frontOf(col, state, 'right')),
        ...(layout.bottom.length ? [frontOf(layout.bottom, state, 'bottom')] : [])
      ]

  // F6 / Shift F6: the next region after the one holding focus
  const cycleRegion = (back: boolean): void => {
    const regions = [
      ...(root.current?.querySelectorAll<HTMLElement>('[data-workbench-region]') ?? [])
    ]
    if (!regions.length) return
    const at = regions.findIndex((r) => r.contains(document.activeElement))
    const next = regions[(at + (back ? -1 : 1) + regions.length) % regions.length]
    const first = next.querySelector<HTMLElement>(
      'button:not([disabled]):not([tabindex="-1"]), [href], input, select, textarea, [tabindex="0"]'
    )
    ;(first ?? next).focus()
  }
  const go = (step: number): void => {
    if (!screens.length) return
    const at = screens.findIndex((s) => s.id === screen)
    onScreenChange(screens[(at + step + screens.length) % screens.length].id)
  }
  useCommands(
    shortcuts
      ? [
          ...panels
            .filter((p) => p.keys)
            .map((p) => ({
              id: panelCommandId(p.id),
              keys: p.keys!,
              label: p.title,
              category: 'Panels' as const,
              scope: p.scope ?? ('build' as const),
              keywords: ['panel', 'dock', 'toggle', p.id, p.title.toLowerCase()],
              icon: p.icon,
              run: () => dock({ type: 'toggle', id: p.id })
            })),
          {
            id: COMMAND_IDS.screenNext,
            keys: 'Ctrl+Tab',
            label: 'Next screen',
            category: 'Screens' as const,
            scope: 'build' as const,
            when: () => screens.length > 1,
            palette: false,
            run: () => go(1)
          },
          {
            id: COMMAND_IDS.screenPrev,
            keys: 'Ctrl+Shift+Tab',
            label: 'Previous screen',
            category: 'Screens' as const,
            scope: 'build' as const,
            when: () => screens.length > 1,
            palette: false,
            run: () => go(-1)
          },
          ...screens.slice(0, 7).map((s, i) => ({
            id: screenCommandId(s.id),
            keys: `Ctrl+${SCREEN_KEYS[i]}`,
            label: s.label,
            category: 'Screens' as const,
            scope: 'build' as const,
            keywords: ['screen', 'tab', 'go to', s.id, s.label.toLowerCase()],
            icon: s.icon,
            inHelp: false,
            palette: true,
            order: i,
            run: () => onScreenChange(s.id)
          })),
          {
            id: COMMAND_IDS.focusNextRegion,
            keys: 'F6',
            label: 'Next region',
            category: 'Focus' as const,
            scope: 'global' as const,
            inFields: true,
            palette: false,
            run: () => cycleRegion(false)
          },
          {
            id: COMMAND_IDS.focusPrevRegion,
            keys: 'Shift+F6',
            label: 'Previous region',
            category: 'Focus' as const,
            scope: 'global' as const,
            inFields: true,
            palette: false,
            run: () => cycleRegion(true)
          },
          {
            id: COMMAND_IDS.helpShortcuts,
            keys: '?',
            label: 'Keyboard shortcuts',
            category: 'Help' as const,
            scope: 'global' as const,
            keywords: ['help', 'hotkeys', 'keys', 'bindings', 'shortcuts'],
            run: () => setHelp(true)
          }
        ]
      : []
  )

  const Main = preview ? 'section' : 'main'
  const Header = preview ? 'div' : 'header'
  const rightPanels = panels.filter((p) => p.side === 'right')
  const bottomPanels = panels.filter((p) => p.side === 'bottom')
  const compactBar = tier === 'tablet' || tier === 'phone'
  const hasPanels = panels.length > 0

  const plainMain = (
    <Main
      ref={(el: HTMLElement | null) => {
        if (el && screenHost.parentNode !== el) el.appendChild(screenHost)
      }}
      id="workbench-screen"
      tabIndex={-1}
      data-workbench-region=""
      aria-label={preview ? 'Screen' : undefined}
      className="h-full min-h-0 min-w-0 flex-1 overflow-auto outline-none"
    />
  )

  return (
    <WorkbenchContext.Provider
      value={{
        tier,
        dock,
        openPanels
      }}
    >
      <div
        ref={(el) => {
          root.current = el
          setRootEl(el)
        }}
        data-tier={tier}
        data-chrome={chrome}
        data-window-controls={controlsMode}
        className={cn(
          'relative isolate flex h-full min-h-0 flex-col overflow-hidden bg-surface text-fg',
          className
        )}
      >
        <a
          href="#workbench-screen"
          className="workbench-skip rounded-lg bg-primary-solid px-3 py-1.5 text-primary-on-solid"
        >
          {skipLabel}
        </a>
        <Header
          data-workbench-region=""
          data-chrome={chrome}
          data-window-controls={controlsMode}
          aria-label={preview ? 'Title bar' : undefined}
          className="workbench-titlebar flex shrink-0 items-center border-b border-border-default bg-surface"
        >
          {titleBar}
          {showCustomControls && (
            <WindowControls
              maximized={windowChrome.maximized}
              onMinimize={windowChrome.minimize}
              onToggleMaximize={windowChrome.toggleMaximize}
              onClose={windowChrome.close}
              className="ms-2"
            />
          )}
          {showPreviewControls && <WindowControls maximized={false} decorative className="ms-2" />}
        </Header>

        {screens.length > 0 && (
          <div
            data-workbench-region=""
            className={cn(
              'flex h-[max(var(--shell-tabbar),calc(var(--density-control)+var(--space-1)))] shrink-0 items-center gap-2 border-b border-border-default bg-surface-panel',
              tier === 'phone' ? 'px-3' : 'px-4'
            )}
          >
            <ScreenTabs
              screens={screens}
              value={screen}
              onChange={onScreenChange}
              mode={compactBar ? 'icons' : 'tabs'}
            />

            {/* a landmark beside the screen tabs' nav, so nothing on the screen sits outside one */}
            {(rightPanels.length > 0 || bottomPanels.length > 0) && (
              <nav aria-label="Panels" className="ml-auto flex shrink-0 items-center gap-1">
                {rightPanels.map((p) => (
                  <PanelToggle key={p.id} panel={p} showLabel={!compactBar} />
                ))}
                {rightPanels.length > 0 && bottomPanels.length > 0 && (
                  <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle" />
                )}
                {bottomPanels.map((p) => (
                  <PanelToggle key={p.id} panel={p} />
                ))}
              </nav>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {hasPanels ? (
            width > 0 ? (
              <Suspense fallback={plainMain}>
                <WorkbenchDockLayout
                  tier={tier}
                  panels={panels}
                  layout={layout}
                  state={state}
                  setSize={setSize}
                  screenHost={screenHost}
                  preview={!!preview}
                  rootEl={rootEl}
                />
              </Suspense>
            ) : (
              plainMain
            )
          ) : (
            plainMain
          )}
          {createPortal(children, screenHost)}
        </div>

        {help !== null && (
          <Suspense fallback={null}>
            <ShortcutsDialog
              open={help}
              onOpenChange={setHelp}
              onCustomize={preview ? undefined : onCustomizeShortcuts}
              container={preview ? rootEl : undefined}
              extra={
                screens.length > 0
                  ? [
                      {
                        keys: `Ctrl+1`,
                        label: `Screen by position (Ctrl 1 to ${Math.min(screens.length, 7)})`,
                        group: 'Screens'
                      }
                    ]
                  : []
              }
            />
          </Suspense>
        )}
      </div>
    </WorkbenchContext.Provider>
  )
}
