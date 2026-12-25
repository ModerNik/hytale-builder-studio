// The app frame (S3 Workbench): title bar, the build's screen tabs and docks (including the Assistant
// dock on build tabs that enable it). App pages (Builds, Settings, Documentation, Labs) get the same
// title bar with no tabs and no docks.
// The app-wide listeners (review requests, show / show_sheet, the MCP status report, toasts) are in
// ../model/subscriptions.
import { lazy, Profiler, Suspense, useEffect, useState, type ReactElement } from 'react'
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { DropdownMenu } from 'radix-ui'
import {
  Activity,
  Bell,
  BookOpen,
  Box,
  Boxes,
  Camera,
  Columns2,
  Diff as ChangesIcon,
  Download,
  FlaskConical,
  GitBranch,
  Image,
  Images,
  Map as MapIcon,
  MessageCircle,
  Play,
  Plus,
  Rocket,
  ScanEye,
  ScanSearch,
  ScrollText,
  Settings as SettingsIcon,
  type LucideIcon
} from 'lucide-react'
import { Toaster } from '@/shared/ui/primitives/sonner'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { WorkbenchShell } from '@/widgets/workbench-shell/ui/WorkbenchShell'
import { TitleBar, type Crumb } from '@/widgets/workbench-shell/ui/TitleBar'
import {
  ActivityMenuItem,
  ActivityTriggerButton
} from '@/widgets/activity-center/ui/ActivityTrigger'
import { useActivityCenter, useActivityCounts } from '@/widgets/activity-center/model/store'
import { IconButton, TabBadge } from '@/shared/ui/common/parts'
import { menuItem } from '@/shared/ui/common/styles'
import { useWorkbench } from '@/widgets/workbench-shell/model/context'
import type { WorkbenchPanel } from '@/widgets/workbench-shell/ui/Dock'
import { requestShowCompare, useBuilds } from '@/entities/build/model/builds'
import { useGalleryDialog } from '@/entities/build/model/gallery'
import { latestRenderOf } from '@/entities/build/model/workspace'
import { comparisonBaseline } from '@/entities/build/model/diff'
import { useAvailability } from '@/entities/availability/model/availability'
import { useJobs } from '@/entities/job/model/jobs'
import { runJob, useRunOptions } from '@/entities/job/model/run'
import { useReview } from '@/entities/review/model/review'
import { useSettings } from '@/entities/settings/model/settings'
import { useVariants } from '@/features/agent-chat/model/variants'
import { activate, useAgent, useAgentPrefs } from '@/features/agent-chat/model/agent'
import { nextPendingApproval, totalPendingApprovals } from '@/features/agent-chat/model/approvals'
import { COMMAND_IDS, executeCommand, useCommandKeys, useCommands } from '@/shared/lib/commands'
import { formatKeysText } from '@/shared/lib/keys'
import { hasEnabledLintRule } from '@/shared/lib/format'
import { DEFAULT_LINTER_SETTINGS } from '@shared/constants'
import { useScreenPanels } from '@/widgets/workbench-shell/model/screenPanels'
import { SetupChip, SetupMenuItem } from '@/entities/availability/ui/SetupChip'
import { useSetupNotices } from '@/entities/availability/model/setupFix'
import { useAppSubscriptions } from '../model/subscriptions'
import { BUILD_ROUTE, BUILD_SCREENS, hasChatDock, type ScreenId } from '../model/screens'
import { UsageLimits } from '@/features/agent-chat/ui/UsageLimits'
import { RenderStudioPortal } from '@/features/render-studio/ui/RenderStudioPortal'
import { recordCommit } from '@/widgets/perf-hud/model/perf'
import {
  openRenderStudio,
  openSheetViewer,
  useSheetViewer
} from '@/features/render-studio/model/store'
import { STARTUP_MARKS, markStartupOnce } from '@/shared/lib/startup'

// dev only: production builds drop the HUD chunk with the dead branch
const PerfHud = import.meta.env.DEV ? lazy(() => import('@/widgets/perf-hud/ui/PerfHud')) : null
// Not needed for the first screen: the chat dock (and its markdown stack), the sheet zoom viewer, the palette
const AgentPanel = lazy(() =>
  import('@/features/agent-chat/ui/Agent').then((m) => ({ default: m.AgentPanel }))
)
const SheetViewerHost = lazy(() =>
  import('@/features/render-studio/ui/SheetViewerLightbox').then((m) => ({
    default: m.SheetViewerHost
  }))
)
const Palette = lazy(() => import('./Palette'))
const ActivityCenterPanel = lazy(() => import('@/widgets/activity-center/ui/ActivityCenterPanel'))

const SCREEN_ICONS: Record<ScreenId, LucideIcon> = {
  workspace: Box,
  review: ScanEye,
  variants: GitBranch,
  ship: Rocket,
  site: MapIcon,
  refs: Images,
  log: ScrollText
}

export function Shell(): ReactElement {
  useEffect(() => void markStartupOnce(STARTUP_MARKS.shellMounted), [])
  // null until first opened: the palette's chunk loads then
  const [palette, setPalette] = useState<boolean | null>(null)
  const activityOpen = useActivityCenter((s) => s.open)
  const setActivityOpen = useActivityCenter((s) => s.setOpen)
  const [activityLoaded, setActivityLoaded] = useState(false)
  if (activityOpen && !activityLoaded) setActivityLoaded(true)
  const sheetOpen = useSheetViewer((s) => !!s.item)
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const match = BUILD_ROUTE.exec(pathname)
  const current = match ? decodeURIComponent(match[1]) : null
  const screen: ScreenId = (match?.[2] as ScreenId | undefined) ?? 'workspace'
  const builds = useBuilds().data ?? []
  const currentBuild = current ? builds.find((b) => b.name === current) : undefined
  const availability = useAvailability().data
  const engine = !!availability?.features.engine.ok
  const settings = useSettings().data
  const linter = settings?.linter ?? DEFAULT_LINTER_SETTINGS
  const currentRunning = useJobs((s) =>
    current ? s.jobs.some((j) => j.state === 'running' && j.spec.build === current) : false
  )
  const currentRunOpts = useRunOptions((s) => (current ? s.byBuild[current] : undefined)) ?? {}
  const notices = useSetupNotices()
  const threads = useAgent((s) => s.threads)
  const activeThreadId = useAgent((s) => s.active)
  const needsYou = Object.values(threads).reduce((n, t) => n + t.asks.length, 0)
  const drafts = useReview((s) => s.drafts)
  const reviewAsked = !!current && !!drafts[current]?.requestId
  const variants = useVariants((s) => s.builds)
  const lanesAsking = Object.values((current && variants[current]?.lanes) || {}).filter(
    (l) => l.asks.length > 0
  ).length
  const pendingApprovals = totalPendingApprovals({
    activeThreadId,
    threads,
    variants,
    reviews: drafts
  })
  const activityCounts = useActivityCounts(current)
  const currentLatestRender = latestRenderOf(currentBuild, currentBuild?.versions[0])

  const openGalleryDialog = (open: 'new' | 'import'): void => {
    void navigate({ to: '/' })
    useGalleryDialog.setState({ open })
  }

  const openNextApproval = (): void => {
    const agentState = useAgent.getState()
    const variantState = useVariants.getState()
    const reviewState = useReview.getState()
    const next = nextPendingApproval(
      {
        activeThreadId: agentState.active,
        threads: agentState.threads,
        variants: variantState.builds,
        reviews: reviewState.drafts
      },
      current
    )
    if (!next) return
    if (next.kind === 'thread') {
      activate(next.threadId)
      const targetBuild = next.build ?? current ?? builds[0]?.name
      if (targetBuild && (targetBuild !== current || !hasChatDock(targetBuild, screen))) {
        void navigate({ to: '/build/$name', params: { name: targetBuild } })
      }
      useAgentPrefs.setState({ open: true })
      return
    }
    if (next.kind === 'variant') {
      void navigate({ to: '/build/$name/variants', params: { name: next.build } })
      return
    }
    void navigate({ to: '/build/$name/review', params: { name: next.build } })
  }

  const openBuildCompare = (mode: 'side-by-side' | 'changes'): void => {
    if (!current || !currentBuild?.versions.length) return
    const latest = currentBuild.versions[0]
    const base = comparisonBaseline(currentBuild.versions, latest, null)
    if (mode === 'changes' && !base) return
    requestShowCompare(base?.path ?? latest.path, latest.path, mode)
    void navigate({ to: '/build/$name', params: { name: current } })
  }

  useCommands([
    {
      id: COMMAND_IDS.appPalette,
      keys: 'Ctrl+K',
      label: 'Search builds and commands',
      category: 'App',
      scope: 'global',
      keywords: ['search', 'command', 'palette', 'find'],
      inModals: true,
      palette: false,
      run: () => setPalette((o) => !o)
    },
    {
      id: COMMAND_IDS.appActivity,
      keys: 'Ctrl+Shift+B',
      label: 'Background activity',
      category: 'App',
      scope: 'global',
      keywords: [
        'activity',
        'background',
        'jobs',
        'running',
        'exports',
        'tasks',
        'progress',
        'setup',
        'approvals'
      ],
      icon: Activity,
      badge:
        activityCounts.runningCount > 0
          ? `${activityCounts.runningCount} running`
          : activityCounts.failedCount > 0
            ? `${activityCounts.failedCount} failed`
            : undefined,
      order: 2,
      run: () => useActivityCenter.getState().toggleOpen()
    },
    {
      id: COMMAND_IDS.appSettings,
      keys: 'Ctrl+,',
      label: 'Open Settings',
      category: 'App',
      scope: 'global',
      keywords: ['settings', 'preferences', 'config', 'options'],
      icon: SettingsIcon,
      order: 3,
      run: () => void navigate({ to: '/settings' })
    },
    {
      id: COMMAND_IDS.appHome,
      label: 'All builds',
      category: 'App',
      scope: 'global',
      keywords: ['gallery', 'home', 'builds', 'projects'],
      icon: Boxes,
      order: 4,
      run: () => void navigate({ to: '/' })
    },
    {
      id: COMMAND_IDS.appDocs,
      label: 'Documentation',
      category: 'App',
      scope: 'global',
      keywords: ['docs', 'guide', 'manual', 'help'],
      icon: BookOpen,
      order: 6,
      run: () => void navigate({ to: '/docs' })
    },
    {
      id: COMMAND_IDS.appLabs,
      label: 'Labs: palette, kit catalog, prefabs',
      category: 'App',
      scope: 'global',
      keywords: ['labs', 'palette', 'kit', 'prefabs'],
      icon: FlaskConical,
      order: 5,
      run: () => void navigate({ to: '/labs' })
    },
    {
      id: COMMAND_IDS.buildNew,
      label: 'New build',
      category: 'App',
      scope: 'global',
      keywords: ['create', 'new', 'build', 'project'],
      icon: Plus,
      order: 1,
      run: () => openGalleryDialog('new')
    },
    {
      id: COMMAND_IDS.buildImport,
      label: 'Import builds',
      category: 'App',
      scope: 'global',
      keywords: ['import', 'open', 'folder', 'builds'],
      icon: Download,
      order: 2,
      run: () => openGalleryDialog('import')
    },
    {
      id: COMMAND_IDS.agentOpenApprovals,
      keys: 'Ctrl+Shift+A',
      label: 'Review pending approvals',
      category: 'Agent',
      scope: 'global',
      keywords: ['approvals', 'permissions', 'asks', 'review', 'waiting', 'agent', 'allow'],
      icon: Bell,
      badge: pendingApprovals || undefined,
      order: 1,
      enabled: () => pendingApprovals > 0,
      run: openNextApproval
    },
    ...(current
      ? [
          {
            id: COMMAND_IDS.buildDraft,
            keys: 'Ctrl+Enter',
            label: 'Generate draft',
            category: 'Build' as const,
            scope: 'build' as const,
            keywords: ['draft', 'build', 'generate', 'proto', 'run'],
            icon: Play,
            order: 1,
            enabled: () => !currentRunning && engine,
            run: () => void runJob(current, 'proto', currentRunOpts)
          },
          {
            id: COMMAND_IDS.buildCheck,
            label: 'Check build',
            category: 'Build' as const,
            scope: 'build' as const,
            keywords: ['check', 'lint', 'verify', 'inspect'],
            icon: ScanSearch,
            order: 2,
            enabled: () =>
              !currentRunning && engine && linter.enabled && hasEnabledLintRule(linter.rules),
            run: () => void runJob(current, 'check', currentRunOpts)
          },
          {
            id: COMMAND_IDS.buildRender,
            keys: 'Ctrl+Shift+E',
            label: 'Render & export images',
            category: 'Build' as const,
            scope: 'build' as const,
            keywords: ['render', 'studio', 'export', 'image', 'screenshot'],
            icon: Camera,
            order: 3,
            enabled: () => !!currentBuild?.versions.length,
            run: () => openRenderStudio({ build: current })
          },
          {
            id: COMMAND_IDS.buildLatestRender,
            keys: 'Ctrl+Shift+L',
            label: 'Open latest render',
            category: 'Build' as const,
            scope: 'build' as const,
            keywords: ['latest', 'render', 'sheet', 'preview', 'image', 'lightbox'],
            icon: Image,
            order: 4,
            enabled: () => !!currentLatestRender,
            run: () => {
              if (!currentLatestRender) return
              openSheetViewer({
                build: current,
                path: currentLatestRender.path,
                mtime: currentLatestRender.mtime
              })
            }
          },
          {
            id: COMMAND_IDS.buildExport,
            label: 'Export build',
            category: 'Build' as const,
            scope: 'build' as const,
            keywords: ['export', 'ship', 'prefab', 'lpf'],
            icon: Rocket,
            order: 5,
            run: () => void navigate({ to: '/build/$name/ship', params: { name: current } })
          },
          {
            id: COMMAND_IDS.workspaceCompare,
            label: 'Compare side by side',
            category: 'Workspace' as const,
            scope: 'build' as const,
            keywords: ['compare', 'versions', 'side by side', 'diff'],
            icon: Columns2,
            order: 2,
            enabled: () => !!currentBuild?.versions.length,
            run: () => openBuildCompare('side-by-side')
          },
          {
            id: COMMAND_IDS.workspaceCompareChanges,
            label: 'Highlight changes',
            category: 'Workspace' as const,
            scope: 'build' as const,
            keywords: ['compare', 'diff', 'voxel', 'changes', 'highlight'],
            icon: ChangesIcon,
            order: 3,
            enabled: () => (currentBuild?.versions.length ?? 0) >= 2,
            run: () => openBuildCompare('changes')
          }
        ]
      : [])
  ])

  const settingsKeys = useCommandKeys(COMMAND_IDS.appSettings, 'Ctrl+,')
  const approvalsKeys = useCommandKeys(COMMAND_IDS.agentOpenApprovals, 'Ctrl+Shift+A')
  const activityKeys = useCommandKeys(COMMAND_IDS.appActivity, 'Ctrl+Shift+B')

  useAppSubscriptions(pathname, current)

  const page = !current
  const labelOf = (id: string): string => builds.find((b) => b.name === id)?.displayName ?? id
  const crumbs: Crumb[] = current
    ? [
        {
          label: labelOf(current),
          menu: {
            label: 'Switch build',
            items: builds.map((b) => ({ id: b.name, label: b.displayName || b.name })),
            value: current,
            onSelect: (name) => void navigate({ to: '/build/$name', params: { name } })
          }
        }
      ]
    : pathname.startsWith('/docs')
      ? [
          { label: 'Settings', onSelect: () => void navigate({ to: '/settings' }) },
          { label: 'Documentation' }
        ]
      : [
          {
            label: pathname.startsWith('/settings')
              ? 'Settings'
              : pathname.startsWith('/labs')
                ? 'Labs'
                : pathname.startsWith('/kit')
                  ? 'UI kit'
                  : 'Builds'
          }
        ]
  const links = [
    {
      commandId: COMMAND_IDS.appDocs,
      icon: BookOpen,
      label: 'Documentation'
    },
    {
      commandId: COMMAND_IDS.appSettings,
      icon: SettingsIcon,
      label: 'Settings',
      keys: settingsKeys
    }
  ] as const
  const screenPanels = useScreenPanels()
  const assistant: WorkbenchPanel = {
    id: 'assistant',
    side: 'right',
    title: 'Chat',
    icon: MessageCircle,
    keys: 'Ctrl+J',
    size: '--dock-assistant',
    badge: needsYou || undefined,
    badgeLabel: `${needsYou} ${needsYou === 1 ? 'ask needs' : 'asks need'} you`,
    badgeTone: 'attention',
    content: (
      <Suspense
        fallback={<LoadingState label="Loading the chat" layout="transcript" className="p-3" />}
      >
        <AgentPanel />
      </Suspense>
    )
  }
  const chatEnabled = hasChatDock(current, screen)
  const panels: WorkbenchPanel[] = page
    ? []
    : chatEnabled
      ? [...screenPanels, assistant]
      : screenPanels

  return (
    <>
      <WorkbenchShell
        layoutId={page ? 'page' : 'build'}
        onCustomizeShortcuts={() =>
          void navigate({ to: '/settings', search: { section: 'shortcuts' } })
        }
        titleBar={
          <TitleBar
            crumbs={crumbs}
            onHome={() => void executeCommand(COMMAND_IDS.appHome, 'button')}
            onSearch={() => void executeCommand(COMMAND_IDS.appPalette, 'button')}
            setup={<SetupChip notices={notices} />}
            actions={
              <>
                {pendingApprovals > 0 && (
                  <span className="relative inline-flex">
                    <IconButton
                      size="sm"
                      icon={Bell}
                      label={`Review pending approvals (${pendingApprovals})`}
                      commandId={COMMAND_IDS.agentOpenApprovals}
                      keys={approvalsKeys}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -end-0.5 -top-0.5 flex"
                    >
                      <TabBadge badge={pendingApprovals} tone="attention" />
                    </span>
                  </span>
                )}
                <ActivityDesktopPopover
                  open={activityOpen}
                  loaded={activityLoaded}
                  onOpenChange={setActivityOpen}
                  runningCount={activityCounts.runningCount}
                  approvalCount={activityCounts.approvalCount}
                  failedCount={activityCounts.failedCount}
                  keys={activityKeys}
                  currentBuild={current}
                  chatEnabled={chatEnabled}
                />
                {links.map((l) => (
                  <IconButton
                    key={l.commandId}
                    size="sm"
                    icon={l.icon}
                    label={l.label}
                    commandId={l.commandId}
                    keys={'keys' in l ? l.keys : undefined}
                  />
                ))}
              </>
            }
            overflow={
              <>
                <SetupMenuItem notices={notices} />
                <ActivityMenuItem
                  runningCount={activityCounts.runningCount}
                  failedCount={activityCounts.failedCount}
                  keys={activityKeys}
                  onSelect={() => setActivityOpen(true)}
                />
                {pendingApprovals > 0 && (
                  <DropdownMenu.Item
                    className={menuItem}
                    onSelect={() => void executeCommand(COMMAND_IDS.agentOpenApprovals, 'menu')}
                  >
                    <Bell aria-hidden="true" />
                    <span className="flex-1">Pending approvals</span>
                    <TabBadge badge={pendingApprovals} tone="attention" />
                    {approvalsKeys && (
                      <span className="ms-2 font-mono text-2xs text-fg-muted">
                        {formatKeysText(approvalsKeys)}
                      </span>
                    )}
                  </DropdownMenu.Item>
                )}
                {links.map((l) => (
                  <DropdownMenu.Item
                    key={l.commandId}
                    className={menuItem}
                    onSelect={() => void executeCommand(l.commandId, 'menu')}
                  >
                    <l.icon aria-hidden="true" />
                    <span className="flex-1">{l.label}</span>
                    {'keys' in l && l.keys && (
                      <span className="ms-2 font-mono text-2xs text-fg-muted">
                        {formatKeysText(l.keys)}
                      </span>
                    )}
                  </DropdownMenu.Item>
                ))}
              </>
            }
          />
        }
        screens={
          page
            ? []
            : BUILD_SCREENS.map((s) =>
                s.id === 'review' && reviewAsked
                  ? {
                      id: s.id,
                      label: s.label,
                      icon: SCREEN_ICONS[s.id],
                      group: s.group,
                      badge: 'dot' as const,
                      badgeLabel: 'The agent is waiting',
                      badgeTone: 'attention' as const
                    }
                  : s.id === 'variants' && lanesAsking
                    ? {
                        id: s.id,
                        label: s.label,
                        icon: SCREEN_ICONS[s.id],
                        group: s.group,
                        badge: lanesAsking,
                        badgeLabel: `${lanesAsking} ${lanesAsking === 1 ? 'lane needs' : 'lanes need'} you`,
                        badgeTone: 'attention' as const
                      }
                    : { id: s.id, label: s.label, icon: SCREEN_ICONS[s.id], group: s.group }
              )
        }
        screen={page ? '' : screen}
        onScreenChange={(id) =>
          current &&
          void (id === 'workspace'
            ? navigate({ to: '/build/$name', params: { name: current } })
            : navigate({
                to: `/build/$name/${id as Exclude<ScreenId, 'workspace'>}`,
                params: { name: current }
              }))
        }
        panels={panels}
        panelActions={chatEnabled && <UsageLimits />}
        skipLabel="Skip to the page"
      >
        <AssistantBridge enabled={chatEnabled} />
        <ActivityDockBridge
          current={current}
          hasActivityPanel={panels.some((p) => p.id === 'activity')}
        />
        <ActivityCompactSheet
          open={activityOpen}
          loaded={activityLoaded}
          onOpenChange={setActivityOpen}
          currentBuild={current}
          chatEnabled={chatEnabled}
        />
        {import.meta.env.DEV ? (
          <Profiler id="screen" onRender={recordCommit}>
            <Outlet />
          </Profiler>
        ) : (
          <Outlet />
        )}
      </WorkbenchShell>
      {palette !== null && (
        <Suspense fallback={null}>
          <Palette open={palette} setOpen={setPalette} current={current} />
        </Suspense>
      )}
      <RenderStudioPortal />
      {sheetOpen && (
        <Suspense fallback={null}>
          <SheetViewerHost />
        </Suspense>
      )}
      <Toaster position="bottom-right" />
      {PerfHud && (
        <Suspense fallback={null}>
          <PerfHud />
        </Suspense>
      )}
    </>
  )
}

/** A screen that asks for the assistant (useAgentPrefs.open) brings its dock to the front once Chat is available. */
function AssistantBridge({ enabled }: { enabled: boolean }): null {
  const { dock } = useWorkbench()
  const asked = useAgentPrefs((s) => s.open)
  useEffect(() => {
    if (!asked || !enabled) return
    dock({ type: 'open', id: 'assistant' })
    useAgentPrefs.setState({ open: false })
  }, [asked, enabled, dock])
  return null
}

/** Opens Workspace's bottom Activity dock when navigated to from the Background Activity Center. */
function ActivityDockBridge({
  current,
  hasActivityPanel
}: {
  current: string | null
  hasActivityPanel: boolean
}): null {
  const { dock } = useWorkbench()
  const pending = useActivityCenter((s) => s.pendingDock)
  const clear = useActivityCenter((s) => s.clearPendingDock)
  useEffect(() => {
    if (!pending || !hasActivityPanel || pending.build !== current) return
    dock({ type: 'open', id: pending.panel })
    clear()
  }, [pending, hasActivityPanel, current, dock, clear])
  return null
}

function ActivityDesktopPopover({
  open,
  loaded,
  onOpenChange,
  runningCount,
  approvalCount,
  failedCount,
  keys,
  currentBuild,
  chatEnabled
}: {
  open: boolean
  loaded: boolean
  onOpenChange: (open: boolean) => void
  runningCount: number
  approvalCount: number
  failedCount: number
  keys?: string
  currentBuild: string | null
  chatEnabled: boolean
}): ReactElement {
  const { tier } = useWorkbench()
  const compact = tier === 'tablet' || tier === 'phone'
  return (
    <Popover open={!compact && open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <ActivityTriggerButton
          open={!compact && open}
          runningCount={runningCount}
          approvalCount={approvalCount}
          failedCount={failedCount}
          keys={keys}
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        aria-label="Background activity"
        className="w-104 max-w-[calc(100vw-2rem)] p-0"
      >
        {loaded && (
          <Suspense fallback={<LoadingState label="Loading activity" className="p-3" />}>
            <ActivityCenterPanel currentBuild={currentBuild} chatEnabled={chatEnabled} />
          </Suspense>
        )}
      </PopoverContent>
    </Popover>
  )
}

function ActivityCompactSheet({
  open,
  loaded,
  onOpenChange,
  currentBuild,
  chatEnabled
}: {
  open: boolean
  loaded: boolean
  onOpenChange: (open: boolean) => void
  currentBuild: string | null
  chatEnabled: boolean
}): ReactElement | null {
  const { tier } = useWorkbench()
  const compact = tier === 'tablet' || tier === 'phone'
  if (!compact || !loaded) return null
  return (
    <Suspense fallback={null}>
      <ActivityCenterPanel
        mode="sheet"
        open={open}
        onOpenChange={onOpenChange}
        side={tier === 'phone' ? 'bottom' : 'end'}
        currentBuild={currentBuild}
        chatEnabled={chatEnabled}
      />
    </Suspense>
  )
}
