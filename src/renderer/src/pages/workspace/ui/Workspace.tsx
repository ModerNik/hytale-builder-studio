// The Workspace screen (G6.1 A, viewer-first): toolbar, canvas, Editor and Activity. Data and labels
// live in lib/workspace.ts and lib/analysis.ts; the parts are in app/workspace/*.
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useParams } from '@tanstack/react-router'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import {
  Activity,
  Box,
  Camera,
  Columns2,
  Diff as ChangesIcon,
  Download,
  Focus,
  Image,
  LocateFixed,
  PencilRuler,
  Play,
  Pyramid,
  ScanSearch,
  SlidersHorizontal,
  Square,
  Trash2
} from 'lucide-react'
import type { WorkbenchPanel } from '@/widgets/workbench-shell/ui/Dock'
import { deleteVersion, useReportWorkspace } from '../model/actions'
import { cancelJob } from '@/entities/job/model/jobs'
import { lastOf, useJobs } from '@/entities/job/model/jobs'
import { useAvailability } from '@/entities/availability/model/availability'
import { clearShow, matchShow, useBuild, useShow } from '@/entities/build/model/builds'
import { useHytalePack, useSettings } from '@/entities/settings/model/settings'
import { useSaveSettings } from '@/entities/settings/model/save'
import { type LintRule } from '@shared/api'
import { DEFAULT_LINTER_SETTINGS } from '@shared/constants'
import { hasEnabledLintRule } from '@/shared/lib/format'
import { activeThread, follow, useAgent, useAgentPrefs } from '@/features/agent-chat/model/agent'
import { changeDraft } from '@/features/agent-chat/model/drafts'
import { comparisonBaseline } from '@/widgets/version-compare/model/comparison'
import { COMMAND_IDS, executeCommand, useCommands } from '@/shared/lib/commands'
import { clearScreenPanels, setScreenPanels } from '@/widgets/workbench-shell/model/screenPanels'
import { useResolvedTheme } from '@/shared/lib/theme'
import { useVersionAnalysis } from '@/pages/workspace/model/analysis'
import { JOB_LABELS, latestRenderOf, selectedPartsCenter } from '@/entities/build/model/workspace'
import type { Cell, ViewerStats } from '@/entities/viewer/ui/BuildViewer'
import type { ViewName } from '@/entities/viewer/model/look'
import { useProjection } from '@/entities/viewer/model/projection'
import type { StudioCameraPreset } from '@/entities/viewer/lib/cinematic/presets'
import { openRenderStudio, openSheetViewer } from '@/features/render-studio/model/store'
import { runJob, useRunOptions } from '@/entities/job/model/run'
import { WorkspaceCompare, type ComparisonMode } from '@/widgets/version-compare/ui/Compare'
import { WorkspaceToolbar, type WorkspaceView } from './Toolbar'
import { CanvasState, Stage3D } from './Canvas'
import { Editor, type EditorTab } from './Editor'
import { ActivityPane } from './Activity'
import { DeleteVersion, DraftSettings, StopJob, UpgradeTarget } from './dialogs'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { ImportSchematicDialog } from '@/features/import-schematic/ui/ImportSchematic'
import { useBlockEditor } from '@/widgets/block-editor/model/editor'

const EMPTY_STATS: ViewerStats = { dims: null, loadMs: 0 }
type Ping = { cell: Cell; t: number } | null
const STUDIO_PRESET_VIEWS = new Set<string>([
  'iso_se',
  'iso_ne',
  'iso_nw',
  'iso_sw',
  'top',
  'eye_s',
  'elev_s',
  'elev_e',
  'elev_n',
  'elev_w'
])

export function Workspace(): ReactElement {
  const { name } = useParams({ from: '/build/$name' })
  return <BuildWorkspace key={name} name={name} />
}

function BuildWorkspace({ name }: { name: string }): ReactElement {
  const availability = useAvailability().data
  const engine = !!availability?.features.engine.ok
  const { data: build, isLoading, error: buildError, refetch } = useBuild(name)
  const settings = useSettings().data
  const patchline = build?.patchline ?? settings?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const targetPack = useHytalePack(build ? patchline : undefined)
  const jobs = useJobs(useShallow((s) => s.jobs.filter((j) => j.spec.build === name)))
  const job = jobs[0]
  const running = job?.state === 'running'

  const [picked, setPicked] = useState<string | null>(null)
  const version = build?.versions.find((v) => v.path === picked) ?? build?.versions[0] ?? null
  const [tab, setTab] = useState<WorkspaceView>('3d')
  const [mode, setMode] = useState<ComparisonMode>('side-by-side')
  const [baseline, setBaseline] = useState<string | null>(null)
  const base = comparisonBaseline(build?.versions ?? [], version, baseline)
  const [compareVisited, setCompareVisited] = useState(false)
  if (tab === 'compare' && !compareVisited) setCompareVisited(true)
  const [view, setView] = useState<ViewName>('iso_se')
  const [stats, setStats] = useState<ViewerStats>(EMPTY_STATS)
  const [clipY, setClipY] = useState<number | null>(null)
  const [focus, setFocus] = useState<Ping>(null)
  const [editorTab, setEditorTab] = useState<EditorTab>('edit')
  const [draftOpen, setDraftOpen] = useState(false)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importDraft, setImportDraft] = useState<string>()
  const [doomed, setDoomed] = useState<string | null>(null)
  const [stopAsk, setStopAsk] = useState(false)
  const importDraftFailed =
    !!importDraft &&
    job?.spec.part === 'proto' &&
    job.spec.name === importDraft &&
    (job.state === 'failed' || job.state === 'canceled')
  useEffect(() => {
    if (importDraftFailed)
      toast.error('Part imported. Generate a draft to see it in 3D.', { id: importDraft })
  }, [importDraft, importDraftFailed])
  const moreTrigger = useRef<HTMLButtonElement>(null)
  // the Editor and Activity are shell docks; this screen draws into them through portals
  const [editorHost, setEditorHost] = useState<HTMLElement | null>(null)
  const [activityHost, setActivityHost] = useState<HTMLElement | null>(null)
  const [editorContent] = useState(() => (
    <div ref={setEditorHost} className="flex h-full min-h-0 flex-col" />
  ))
  const [activityContent] = useState(() => <div ref={setActivityHost} className="h-full min-h-0" />)
  const activityBadgeTone =
    job?.state === 'running' ? 'running' : job?.state === 'failed' ? 'danger' : undefined
  const activityBadgeLabel =
    job?.state === 'running'
      ? job.stage
        ? `${JOB_LABELS[job.spec.part]}: ${job.stage}`
        : `${JOB_LABELS[job.spec.part]} running`
      : job?.state === 'failed'
        ? `${JOB_LABELS[job.spec.part]} failed`
        : undefined
  const panels = useMemo<WorkbenchPanel[]>(
    () => [
      {
        id: 'editor',
        side: 'right',
        title: 'Editor',
        icon: PencilRuler,
        keys: 'Ctrl+I',
        scope: 'workspace',
        size: '--dock-editor',
        defaultOpen: true,
        content: editorContent
      },
      {
        id: 'activity',
        side: 'bottom',
        title: 'Activity',
        icon: Activity,
        keys: 'Ctrl+`',
        scope: 'workspace',
        size: '--dock-activity',
        badge: activityBadgeTone ? 'dot' : undefined,
        badgeTone: activityBadgeTone,
        badgeLabel: activityBadgeLabel,
        content: activityContent
      }
    ],
    [editorContent, activityContent, activityBadgeTone, activityBadgeLabel]
  )
  useEffect(() => {
    setScreenPanels(panels)
  }, [panels])
  useEffect(() => clearScreenPanels, [])
  const height = stats.dims?.[1] ?? 0

  // a version this session wrote opens at once
  const wrote = lastOf(job).wrote?.path
  const [previousWrite, setPreviousWrite] = useState(wrote)
  if (previousWrite !== wrote) {
    setPreviousWrite(wrote)
    if (wrote) setPicked(wrote)
  }
  // the agent showed a version or a preview sheet (MCP show / show_sheet): consume once so
  // reopening the Workspace tab later returns to 3D mode instead of replaying a stale preview
  const shown = useShow()
  const [previousShow, setPreviousShow] = useState<typeof shown | null>(null)
  if (previousShow !== shown) {
    setPreviousShow(shown)
    const match = matchShow(shown, name)
    if (match && 'compare' in match) {
      setPicked(match.compare.target)
      setBaseline(match.compare.base)
      setTab('compare')
      setMode(match.compare.mode)
    } else if (match && 'path' in match) {
      setPicked(match.path)
      setTab('3d')
    }
  }
  useEffect(() => {
    const match = matchShow(shown, name)
    if (!match) return
    if ('sheet' in match) {
      openSheetViewer({ build: name, path: match.sheet, mtime: Math.round(build?.mtime ?? 0) })
    }
    clearShow(shown)
  }, [name, shown, build?.mtime])

  const writer = jobs.find((j) => version && lastOf(j).wrote?.path === version.path)
  const jobCounts = writer && lastOf(writer).lint?.counts
  const theme = useResolvedTheme()
  const linter = settings?.linter ?? DEFAULT_LINTER_SETTINGS
  const saveSettings = useSaveSettings()
  const a = useVersionAnalysis({
    version,
    engine,
    jobCounts,
    anchor: writer?.spec.part !== 'dump' && writer?.spec.sx != null ? 'edges' : undefined,
    theme,
    linter
  })
  // hand edits draw over the newest version and are made there; other versions show their files as they are
  const edit = useBlockEditor({
    build: name,
    source: a.source,
    active: tab === '3d',
    origin: version?.origin,
    hasVersion: !!version,
    newest: !!version && version.path === build?.versions[0]?.path,
    patchline: a.patchline ?? patchline,
    pack: a.pack,
    onSelect: a.onPick,
    selectParts: a.partsView
  })
  const [previousSource, setPreviousSource] = useState(a.source)
  if (previousSource !== a.source) {
    setPreviousSource(a.source)
    setStats(EMPTY_STATS)
    setClipY(null)
    setFocus(null)
  }

  useReportWorkspace(
    name,
    version?.path ?? null,
    tab === 'compare' && mode === 'changes' ? 'diff' : tab,
    a.pick,
    a.names
  )

  const run = useRunOptions((s) => s.byBuild[name]) ?? {}
  const setRun = useRunOptions((s) => s.set)
  const canDraft = !running && engine
  const canCheck = !running && engine && linter.enabled && hasEnabledLintRule(linter.rules)
  const onLinterEnabled = (enabled: boolean): void =>
    saveSettings.mutate({ linter: { ...linter, enabled } })
  const onLintRule = (rule: LintRule, enabled: boolean): void =>
    saveSettings.mutate({ linter: { ...linter, rules: { ...linter.rules, [rule]: enabled } } })
  const start = (part: 'proto' | 'check'): void =>
    void runJob(name, part, {
      ...run,
      noRender:
        part === 'proto' &&
        (run.noRender || !targetPack.data || !availability?.requirements.browser.ok)
    })
  const showView = (next: WorkspaceView, nextMode?: ComparisonMode): void => {
    setTab(next)
    if (nextMode) setMode(nextMode)
  }
  const ping = (set: (p: Ping) => void, cell: Cell): void => {
    setTab('3d')
    setClipY(null)
    set({ cell, t: performance.now() })
  }
  const askAgent = (): void => {
    if (!version) return
    follow(name)
    changeDraft(activeThread(useAgent.getState()), {
      ask: { version: version.path, mtime: version.mtime, parts: a.chosen }
    })
    useAgentPrefs.setState({ open: true })
  }

  const openRender = (): void => {
    if (!version) return
    openRenderStudio({
      build: name,
      versionPath: version.path,
      initialView: STUDIO_PRESET_VIEWS.has(view) ? (view as StudioCameraPreset) : 'iso_se',
      initialProjection: useProjection.getState().projection,
      initialClipY: clipY
    })
  }
  const latestRender = latestRenderOf(build, version)
  const openLatestRender = (): void => {
    if (!latestRender) return
    openSheetViewer({ build: name, path: latestRender.path, mtime: latestRender.mtime })
  }
  const selectedCenter = selectedPartsCenter(a.chosen)
  const focusSelectedParts = (): void => {
    if (!selectedCenter) return
    ping(setFocus, selectedCenter)
  }
  const perspective = useProjection((s) => s.projection === 'perspective')
  const toggleProjection = (): void => {
    useProjection.setState({ projection: perspective ? 'isometric' : 'perspective' })
  }

  useCommands([
    {
      id: COMMAND_IDS.workspaceView3d,
      keys: '1',
      label: '3D view',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['3d', 'canvas', 'viewport', 'model'],
      icon: Box,
      order: 1,
      run: () => showView('3d')
    },
    {
      id: COMMAND_IDS.workspaceCompare,
      keys: '2',
      label: 'Compare side by side',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['compare', 'versions', 'side by side', 'diff'],
      icon: Columns2,
      order: 2,
      run: () => showView('compare', 'side-by-side')
    },
    {
      id: COMMAND_IDS.workspaceCompareChanges,
      keys: '3',
      label: 'Highlight changes',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['compare', 'diff', 'voxel', 'changes', 'highlight'],
      icon: ChangesIcon,
      order: 3,
      run: () => showView('compare', 'changes')
    },
    {
      id: COMMAND_IDS.workspaceFocusPart,
      keys: 'F',
      label: 'Focus selected part',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['focus', 'part', 'locate', 'camera', 'center', 'zoom'],
      icon: LocateFixed,
      order: 4,
      enabled: () => !!selectedCenter,
      run: focusSelectedParts
    },
    {
      id: COMMAND_IDS.workspaceIsolatePart,
      keys: 'Shift+I',
      label: a.isolate ? 'Show all parts' : 'Isolate selected parts',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['isolate', 'part', 'solo', 'focus', 'hide'],
      icon: Focus,
      order: 5,
      enabled: () => a.names.length > 0 || a.isolate,
      run: () => a.setIsolate(!a.isolate)
    },
    {
      id: COMMAND_IDS.workspaceToggleProjection,
      label: perspective ? 'Switch to isometric view' : 'Switch to perspective view',
      category: 'Workspace',
      scope: 'workspace',
      keywords: ['projection', 'perspective', 'isometric', 'camera', '3d'],
      icon: Pyramid,
      order: 6,
      when: () => tab === '3d',
      run: toggleProjection
    },
    {
      id: COMMAND_IDS.buildRender,
      keys: 'Ctrl+Shift+E',
      label: 'Render & export images',
      category: 'Build',
      scope: 'workspace',
      keywords: ['render', 'studio', 'export', 'image', 'screenshot', 'photo'],
      icon: Camera,
      order: 3,
      enabled: () => !!version,
      run: openRender
    },
    {
      id: COMMAND_IDS.buildLatestRender,
      keys: 'Ctrl+Shift+L',
      label: 'Open latest render',
      category: 'Build',
      scope: 'workspace',
      keywords: ['latest', 'render', 'sheet', 'preview', 'image', 'lightbox'],
      icon: Image,
      order: 4,
      enabled: () => !!latestRender,
      run: openLatestRender
    },
    {
      id: COMMAND_IDS.buildDraft,
      keys: 'Ctrl+Enter',
      label: 'Generate draft',
      category: 'Build',
      scope: 'workspace',
      keywords: ['draft', 'build', 'generate', 'proto', 'run'],
      icon: Play,
      order: 1,
      enabled: () => canDraft,
      run: () => start('proto')
    },
    {
      id: COMMAND_IDS.buildCheck,
      label: 'Check build',
      category: 'Build',
      scope: 'workspace',
      keywords: ['check', 'lint', 'verify', 'inspect'],
      icon: ScanSearch,
      order: 2,
      enabled: () => canCheck,
      run: () => start('check')
    },
    {
      id: COMMAND_IDS.buildDraftSettings,
      label: 'Draft settings',
      category: 'Build',
      scope: 'workspace',
      keywords: ['draft', 'options', 'settings', 'run'],
      icon: SlidersHorizontal,
      order: 6,
      run: () => setDraftOpen(true)
    },
    {
      id: COMMAND_IDS.buildImportSchematic,
      label: 'Import prefab',
      category: 'Build',
      scope: 'workspace',
      keywords: ['import', 'prefab', 'lpf', 'json'],
      icon: Download,
      order: 7,
      enabled: () => !!build && engine && !running,
      run: () => setImportOpen(true)
    },
    {
      id: COMMAND_IDS.buildUpgradeTarget,
      label: 'Change version',
      category: 'Build',
      scope: 'workspace',
      keywords: ['hytale', 'patchline', 'version', 'target', 'upgrade'],
      order: 8,
      enabled: () => !!build && !running,
      run: () => setUpgradeOpen(true)
    },
    {
      id: COMMAND_IDS.buildDeleteVersion,
      label: 'Delete selected version',
      category: 'Build',
      scope: 'workspace',
      keywords: ['delete', 'remove', 'version'],
      icon: Trash2,
      order: 9,
      enabled: () => !!version && !running,
      run: () => version && setDoomed(version.path)
    },
    {
      id: COMMAND_IDS.buildStop,
      keys: 'Escape',
      label: 'Stop the running build',
      category: 'Build',
      scope: 'workspace',
      keywords: ['stop', 'cancel', 'abort', 'build', 'job'],
      icon: Square,
      when: () => running,
      run: ({ event }) => {
        // Escape that closes a menu or popover is not a request to stop
        if (event?.target instanceof Element && event.target.closest('[role=menu], [role=listbox]'))
          return
        setStopAsk(true)
      }
    }
  ])

  const displayName = build?.displayName || name
  const editor = (
    <Editor
      tab={editorTab}
      onTab={setEditorTab}
      a={a}
      build={displayName}
      edit={edit}
      onShowNewest={() => setPicked(null)}
      version={version}
      engine={engine}
      linter={linter}
      onLinterEnabled={onLinterEnabled}
      onLintRule={onLintRule}
      jobCounts={jobCounts}
      canDraft={canDraft}
      onDraft={() => start('proto')}
      canCheck={canCheck}
      onCheck={() => void executeCommand(COMMAND_IDS.buildCheck, 'button')}
      onLocate={(cell) => ping(setFocus, cell)}
      onFocusSelected={() => void executeCommand(COMMAND_IDS.workspaceFocusPart, 'button')}
      onAsk={askAgent}
    />
  )
  const standIn = (
    <CanvasState
      name={displayName}
      error={buildError}
      loading={isLoading}
      missing={!build}
      empty={!version}
      onRetry={() => void refetch()}
      canDraft={canDraft}
      onDraft={() => start('proto')}
      onDraftSettings={() => setDraftOpen(true)}
    />
  )
  const panel = 'flex min-h-0 flex-1 flex-col'

  return (
    <div className="flex h-full min-w-0 flex-col">
      <WorkspaceToolbar
        buildId={name}
        name={displayName}
        versions={build?.versions ?? []}
        version={version}
        onVersion={setPicked}
        view={tab}
        onView={(v) =>
          void executeCommand(
            v === '3d' ? COMMAND_IDS.workspaceView3d : COMMAND_IDS.workspaceCompare,
            'button'
          )
        }
        mode={mode}
        onMode={(m) =>
          void executeCommand(
            m === 'changes' ? COMMAND_IDS.workspaceCompareChanges : COMMAND_IDS.workspaceCompare,
            'button'
          )
        }
        base={base}
        onBase={setBaseline}
        canRender={!!version}
        onRender={() => void executeCommand(COMMAND_IDS.buildRender, 'button')}
        canLatestRender={!!latestRender}
        onLatestRender={() => void executeCommand(COMMAND_IDS.buildLatestRender, 'menu')}
        canDraft={canDraft}
        onDraft={() => void executeCommand(COMMAND_IDS.buildDraft, 'menu')}
        onDraftSettings={() => void executeCommand(COMMAND_IDS.buildDraftSettings, 'menu')}
        canImport={!!build && engine && !running}
        onImport={() => void executeCommand(COMMAND_IDS.buildImportSchematic, 'menu')}
        onUpgradeTarget={() => void executeCommand(COMMAND_IDS.buildUpgradeTarget, 'menu')}
        canUpgradeTarget={!!build && !running}
        canDelete={!!version && !running}
        onDelete={() => void executeCommand(COMMAND_IDS.buildDeleteVersion, 'menu')}
        moreRef={moreTrigger}
        onMenuCloseFocus={() => draftOpen || importOpen || upgradeOpen || !!doomed}
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col bg-surface-viewer">
            <section aria-label="3D view" className={panel} hidden={tab !== '3d'}>
              {buildError || isLoading || !build || !version ? (
                standIn
              ) : (
                <Stage3D
                  a={a}
                  view={view}
                  onViewChange={setView}
                  clipY={clipY}
                  onClip={setClipY}
                  height={height}
                  focus={focus}
                  onFocusSelected={() =>
                    void executeCommand(COMMAND_IDS.workspaceFocusPart, 'button')
                  }
                  onStats={setStats}
                  edit={edit}
                />
              )}
            </section>
            {compareVisited && (
              <section aria-label="Compare" className={panel} hidden={tab !== 'compare'}>
                <WorkspaceCompare
                  versions={build?.versions ?? []}
                  version={version}
                  base={base}
                  view={view}
                  clipY={clipY}
                  mode={mode}
                  onViewChange={setView}
                  active={tab === 'compare'}
                />
              </section>
            )}
          </div>
        </div>
      </div>
      {editorHost && createPortal(editor, editorHost)}
      {activityHost && createPortal(<ActivityPane job={job} stats={stats} />, activityHost)}
      <DraftSettings
        open={draftOpen}
        onOpenChange={setDraftOpen}
        value={run}
        onChange={(value) => setRun(name, value)}
        onRun={() => start('proto')}
        canRun={canDraft}
        onClosed={() => moreTrigger.current?.focus()}
      />
      <UpgradeTarget
        name={name}
        current={patchline}
        open={upgradeOpen}
        onOpenChange={setUpgradeOpen}
        onClosed={() => moreTrigger.current?.focus()}
      />
      <ImportSchematicDialog
        build={name}
        open={importOpen}
        onOpenChange={setImportOpen}
        onClosed={() => moreTrigger.current?.focus()}
        onImported={(draft) => {
          setImportDraft(draft)
          showView('3d')
        }}
      />
      <DeleteVersion
        path={doomed}
        onCancel={() => setDoomed(null)}
        onClosed={() => moreTrigger.current?.focus()}
        onConfirm={(path) =>
          deleteVersion(path, () => {
            if (path === picked) setPicked(null)
          })
        }
      />
      <StopJob
        what={job ? JOB_LABELS[job.spec.part] : 'Build'}
        open={stopAsk && running}
        onOpenChange={setStopAsk}
        onStop={() => job && cancelJob(job.id)}
      />
    </div>
  )
}
