// The Export screen's state and 1-button automatic pipeline:
// Check setup -> Advisory lint (non-blocking) -> Full build -> Verify export -> Copy to destination ->
// Automatic DESIGN.md update & Git commit. ui/Ship.tsx renders what this returns.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { type HytaleExportMode, type Job, type JobSpec } from '@shared/api'
import { DEFAULT_LINTER_SETTINGS } from '@shared/constants'
import {
  DEFAULT_HYTALE_PATCHLINE,
  defaultExportFormat,
  EXPORT_FORMAT_INFO,
  HYTALE_PATCHLINE_LABELS,
  supportedExportFormats,
  type ExportFormat
} from '@shared/hytale'
import type { CheckStatus } from '@/shared/ui/data/progress'
import type { ExportDestinationValue } from '@/entities/settings/ui/ExportDestinationPicker'
import { hasEnabledLintRule, lintProblems } from '@/shared/lib/format'
import { queryClient, studio } from '@/shared/api/studio'
import { lastOf, useJobs } from '@/entities/job/model/jobs'
import { useAvailability } from '@/entities/availability/model/availability'
import { useBuild } from '@/entities/build/model/builds'
import { useHytalePack, useSettings } from '@/entities/settings/model/settings'
import { useDetected, useHytaleMods, useHytaleWorlds } from '@/entities/settings/model/detected'
import { stem } from '@/entities/review/model/review'
import { errorText } from '@/entities/build/model/workspace'
import {
  destinationSummary,
  exportResultsRows,
  lintText,
  resolvePickerDestination,
  verifyExportResult,
  waitForJob
} from './ship'

export type ExportStepId = 'setup' | 'lint' | 'build' | 'verify' | 'save' | 'record'

export interface StepState {
  status: CheckStatus
  summary: string
  detail?: string
}

export interface ExportOutcome {
  fileName: string
  path: string
  format: ExportFormat
  exportMode: HytaleExportMode
  shape: [number, number, number]
  paste: [number, number, number]
  lintCount: number
  lintSummary: string
  recordWarning?: string
}

const IDLE: StepState = { status: 'idle', summary: '' }

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads most of this state
export function useExport(name: string) {
  const availability = useAvailability().data
  const { data: build } = useBuild(name)
  const settings = useSettings().data
  const detected = useDetected().data
  const worlds = useHytaleWorlds().data ?? []
  const modPacks = useHytaleMods().data ?? []

  const patchline = build?.patchline ?? settings?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const targetPack = useHytalePack(patchline)
  const jobs = useJobs((s) => s.jobs)
  const logs = useJobs((s) => s.logs)

  const supportedFormats = supportedExportFormats()
  const defaultFmt = defaultExportFormat()
  const [chosenFormat, setChosenFormat] = useState<ExportFormat | null>(null)
  const format: ExportFormat =
    chosenFormat && supportedFormats.includes(chosenFormat) ? chosenFormat : defaultFmt

  const defaultDestination: ExportDestinationValue = {
    mode: settings?.exportMode ?? 'folder',
    worldPath: settings?.exportWorld ?? '',
    modsDir: settings?.exportModsDir ?? '',
    packName: settings?.exportAssetPack ?? '',
    folderDir: settings?.prefabs ?? ''
  }
  const [destOverride, setDestOverride] = useState<Partial<ExportDestinationValue> | null>(null)
  const destinationValue: ExportDestinationValue = {
    ...defaultDestination,
    ...(destOverride ?? {})
  }
  const isCustomDestination = destOverride !== null
  const resolvedDestination = resolvePickerDestination(
    destinationValue,
    detected?.mods ?? '',
    detected?.prefabs ?? ''
  )
  const destinationText = destinationSummary(resolvedDestination)

  const [running, setRunning] = useState(false)
  const [hasRun, setHasRun] = useState(false)
  const [expandedStep, setExpandedStep] = useState<ExportStepId | null>(null)
  const [setup, setSetup] = useState<StepState>(IDLE)
  const [lintStep, setLintStep] = useState<StepState & { counts?: Record<string, number> }>(IDLE)
  const [buildStep, setBuildStep] = useState<StepState>(IDLE)
  const [verify, setVerify] = useState<StepState>(IDLE)
  const [save, setSave] = useState<StepState>(IDLE)
  const [record, setRecord] = useState<
    StepState & {
      designTitle?: string
      designRows?: [string, string][]
      gitOutput?: string
    }
  >(IDLE)
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null)
  const [checkJobId, setCheckJobId] = useState<number | null>(null)
  const [fullJobId, setFullJobId] = useState<number | null>(null)

  const activeJobId = useRef<number | null>(null)
  const cancelled = useRef(false)
  const mounted = useRef(true)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      cancelled.current = true
      abortRef.current?.abort()
      abortRef.current = null
      const id = activeJobId.current
      if (id !== null) {
        activeJobId.current = null
        void studio.jobs.cancel(id).catch(() => undefined)
      }
    }
  }, [])

  const linter = settings?.linter ?? DEFAULT_LINTER_SETTINGS
  const lintActive = linter.enabled && hasEnabledLintRule(linter.rules)
  const busy = running || jobs.some((j) => j.spec.build === name && j.state === 'running')

  const checkJob = checkJobId !== null ? jobs.find((j) => j.id === checkJobId) : undefined
  const fullJob = fullJobId !== null ? jobs.find((j) => j.id === fullJobId) : undefined
  const logOf = (j: Job | undefined): string[] => (j ? (logs[j.id] ?? j.log) : [])

  function updateDestination(patch: Partial<ExportDestinationValue>): void {
    setDestOverride((cur) => ({ ...(cur ?? {}), ...patch }))
  }

  function resetDestination(): void {
    setDestOverride(null)
  }

  async function pickWorldDir(): Promise<void> {
    try {
      const picked = await studio.workspace.pick(
        destinationValue.worldPath || detected?.saves || ''
      )
      if (picked) updateDestination({ worldPath: picked })
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  async function pickModsDir(): Promise<void> {
    try {
      const picked = await studio.workspace.pick(destinationValue.modsDir || detected?.mods || '')
      if (picked) updateDestination({ modsDir: picked })
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  async function pickFolderDir(): Promise<void> {
    try {
      const picked = await studio.workspace.pick(
        destinationValue.folderDir || detected?.prefabs || ''
      )
      if (picked) updateDestination({ folderDir: picked })
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  async function revealExported(): Promise<void> {
    if (!outcome?.path) return
    try {
      await studio.ship.reveal(outcome.path)
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  async function cancelExport(): Promise<void> {
    cancelled.current = true
    abortRef.current?.abort()
    abortRef.current = null
    const id = activeJobId.current
    if (id !== null) {
      activeJobId.current = null
      await studio.jobs.cancel(id).catch(() => undefined)
    }
  }

  async function runJob(spec: JobSpec, onStart?: (id: number) => void): Promise<Job | null> {
    try {
      const id = await studio.jobs.run(spec)
      if (cancelled.current) {
        await studio.jobs.cancel(id).catch(() => undefined)
        return null
      }
      activeJobId.current = id
      if (mounted.current) onStart?.(id)
      const finished = await waitForJob(id, abortRef.current?.signal)
      if (activeJobId.current === id) activeJobId.current = null
      return finished
    } catch (e) {
      activeJobId.current = null
      if (mounted.current) toast.error(errorText(e))
      return null
    }
  }

  async function exportBuild(): Promise<void> {
    if (busy) return
    cancelled.current = false
    abortRef.current?.abort()
    abortRef.current = new AbortController()
    setRunning(true)
    setHasRun(true)
    setOutcome(null)
    setCheckJobId(null)
    setFullJobId(null)
    setSetup(IDLE)
    setLintStep(IDLE)
    setBuildStep(IDLE)
    setVerify(IDLE)
    setSave(IDLE)
    setRecord(IDLE)

    const chosenFmt = format
    const chosenDest = resolvedDestination
    const patchlineLabel = HYTALE_PATCHLINE_LABELS[patchline]

    try {
      // 1. Setup & destination check
      setSetup({
        status: 'running',
        summary: `Checking Hytale (${patchlineLabel}), build tools, and destination…`
      })
      setExpandedStep('setup')
      await queryClient.cancelQueries({ queryKey: ['availability'] })
      const checked = await studio.availability.get(true)
      queryClient.setQueryData(['availability'], checked)
      if (cancelled.current) {
        setSetup({ status: 'skipped', summary: 'Cancelled' })
        return
      }
      const missing = isCustomDestination
        ? checked.features.engine.missing
        : [...new Set([...checked.features.engine.missing, ...checked.features.export.missing])]
      if (missing.length) {
        setSetup({
          status: 'failed',
          summary: missing.map((n) => checked.requirements[n].detail).join('; ')
        })
        return
      }
      if (!chosenDest) {
        setSetup({
          status: 'failed',
          summary: 'Configure a World Save, Asset Pack, or export folder before exporting.'
        })
        return
      }
      setSetup({
        status: 'done',
        summary: `Hytale ${patchlineLabel} ready · ${EXPORT_FORMAT_INFO[chosenFmt].extension}`
      })

      // 2. Advisory lint (never blocks export)
      let lintCount = 0
      let lintSummary = !linter.enabled
        ? 'skipped (linter off)'
        : !lintActive
          ? 'skipped (all rules off)'
          : 'clean'

      if (!lintActive) {
        setLintStep({
          status: 'skipped',
          summary: !linter.enabled
            ? 'Linter is off in Settings'
            : 'All lint rules are off in Settings'
        })
      } else {
        setLintStep({ status: 'running', summary: 'Running advisory lint check…' })
        setExpandedStep('lint')
        const c = await runJob({ part: 'check', build: name }, setCheckJobId)
        if (cancelled.current || c?.state === 'cancelled') {
          setLintStep({ status: 'skipped', summary: 'Cancelled' })
          return
        }
        const counts = lastOf(c ?? undefined).lint?.counts
        if (c?.state === 'done' && counts) {
          lintCount = lintProblems(counts, linter.rules)
          lintSummary = lintText(counts, linter.rules)
          setLintStep({
            status: lintCount > 0 ? 'warning' : 'done',
            counts,
            summary:
              lintCount > 0
                ? `${lintCount} ${lintCount === 1 ? 'suggestion' : 'suggestions'}: ${lintSummary} (continuing)`
                : 'No suggestions'
          })
        } else {
          lintSummary = c ? `check exited ${c.code ?? 'with error'}` : 'check failed'
          setLintStep({
            status: 'warning',
            counts,
            summary: `${lintSummary} — continuing to build`
          })
        }
      }

      if (cancelled.current) {
        setBuildStep({ status: 'skipped', summary: 'Cancelled' })
        return
      }

      // 3. Full build & format packaging (into staging)
      const fmtInfo = EXPORT_FORMAT_INFO[chosenFmt]
      setBuildStep({
        status: 'running',
        summary: `Building full prefab (${fmtInfo.extension})…`
      })
      setExpandedStep('build')
      const b = await runJob(
        {
          part: 'full',
          build: name,
          ship: true,
          format: chosenFmt,
          noRender: !targetPack.data || !checked.requirements.browser.ok
        },
        setFullJobId
      )
      if (cancelled.current || b?.state === 'cancelled') {
        setBuildStep({ status: 'skipped', summary: 'Cancelled' })
        return
      }
      const ev = lastOf(b ?? undefined)
      const wrote = ev.wrote
      const staged = b?.events.find((e) => e.event === 'copied')
      if (b?.state !== 'done' || !wrote || staged?.event !== 'copied') {
        const freshLog = b ? (useJobs.getState().logs[b.id] ?? b.log) : []
        const lastLine = freshLog.at(-1)
        setBuildStep({
          status: 'failed',
          summary: b
            ? `Build failed (exit ${b.code ?? '?'})${lastLine ? `: ${lastLine}` : ''}`
            : 'Build could not start'
        })
        return
      }
      const stagedName = staged.path.split(/[\\/]/).pop() ?? `${name}${fmtInfo.extension}`
      setBuildStep({
        status: 'done',
        summary: `${stagedName} · ${wrote.shape.join('×')} · paste at ${wrote.paste.join(', ')}${ev.done ? ` · ${ev.done.seconds}s` : ''}`
      })

      if (cancelled.current) {
        setVerify({ status: 'skipped', summary: 'Cancelled' })
        return
      }

      // 4. Verify export (bridge reads staged file back)
      setVerify({ status: 'running', summary: `Verifying ${stagedName}…` })
      setExpandedStep('verify')
      const artifactPatchline = b.patchline ?? patchline
      let verifyDesignSummary = 'bill and shape match'
      try {
        const got = await studio.bridge.call(
          'bill',
          { path: staged.path, top: 1000 },
          undefined,
          artifactPatchline
        )
        if (cancelled.current) {
          if (mounted.current) setVerify({ status: 'skipped', summary: 'Cancelled' })
          return
        }
        const layer = await studio.bridge.call(
          'layer',
          { path: staged.path, y: 0 },
          undefined,
          artifactPatchline
        )
        if (cancelled.current) {
          if (mounted.current) setVerify({ status: 'skipped', summary: 'Cancelled' })
          return
        }
        const result = verifyExportResult({
          reloadedBlocks: got.total,
          builtBlocks: ev.bill?.total,
          reloadedShape: layer.shape,
          builtShape: wrote.shape
        })
        verifyDesignSummary = result.designSummary
        if (mounted.current) {
          setVerify({
            status: result.ok ? 'done' : 'failed',
            summary: result.summary,
            detail: result.detail
          })
        }
        if (!result.ok) return
      } catch (e) {
        if (mounted.current) {
          const msg = errorText(e)
          setVerify({ status: 'failed', summary: 'Verification error', detail: msg })
        }
        return
      }

      if (cancelled.current) {
        setSave({ status: 'skipped', summary: 'Cancelled' })
        return
      }

      // 5. Copy verified file to destination
      setSave({ status: 'running', summary: `Saving to ${destinationSummary(chosenDest)}…` })
      setExpandedStep('save')
      let exportedPath: string
      try {
        exportedPath = await studio.ship.finalize(b.id, undefined, chosenDest)
        setSave({ status: 'done', summary: exportedPath })
      } catch (e) {
        setSave({ status: 'failed', summary: errorText(e) })
        return
      }

      if (cancelled.current) {
        setRecord({ status: 'skipped', summary: 'Cancelled after saving file' })
        return
      }

      // 6. Automatic DESIGN.md update + Git commit
      setRecord({ status: 'running', summary: 'Updating DESIGN.md and committing…' })
      setExpandedStep('record')
      const builtStem = stem(wrote.path)
      const designTitle = `Shipped ${builtStem} (${new Date().toLocaleDateString('sv')})`
      const designRows = exportResultsRows({
        file: wrote.path,
        format: chosenFmt,
        shape: wrote.shape,
        paste: wrote.paste,
        lintSummary,
        verifySummary: verifyDesignSummary,
        exportedTo: exportedPath
      })
      const commitMessage = `${name}: ship ${builtStem}`.trim()
      const gitOk = checked.features.commit.ok
      let recordWarning: string | undefined
      let gitOutput: string | undefined

      try {
        await studio.ship.results(name, designTitle, designRows)
        void queryClient.invalidateQueries({ queryKey: ['design', name] })
        void queryClient.invalidateQueries({ queryKey: ['builds'] })
        if (gitOk) {
          const gitResult = await studio.ship.commit(name, commitMessage)
          gitOutput = gitResult.output
          setRecord({
            status: 'done',
            summary: gitResult.committed
              ? `DESIGN.md updated · committed "${commitMessage}"`
              : 'DESIGN.md updated · already up to date in Git',
            designTitle,
            designRows,
            gitOutput
          })
        } else {
          setRecord({
            status: 'done',
            summary: 'DESIGN.md updated · Git commit skipped (Git not configured)',
            designTitle,
            designRows
          })
        }
      } catch (e) {
        recordWarning = errorText(e)
        setRecord({
          status: 'warning',
          summary: `Exported file saved, but log/commit hit an issue: ${recordWarning}`,
          designTitle,
          designRows,
          gitOutput
        })
      }

      const exportedFileName = exportedPath.split(/[\\/]/).pop() ?? stagedName
      setOutcome({
        fileName: exportedFileName,
        path: exportedPath,
        format: chosenFmt,
        exportMode: chosenDest.mode,
        shape: wrote.shape,
        paste: wrote.paste,
        lintCount,
        lintSummary,
        recordWarning
      })
      setExpandedStep(recordWarning ? 'record' : lintCount > 0 ? 'lint' : null)
    } catch (e) {
      if (mounted.current) toast.error(errorText(e))
    } finally {
      activeJobId.current = null
      abortRef.current = null
      if (mounted.current) setRunning(false)
    }
  }

  return {
    availability,
    build,
    patchline,
    supportedFormats,
    format,
    setFormat: setChosenFormat,
    worlds,
    modPacks,
    detectedModsDir: detected?.mods ?? '',
    defaultFolderDir: detected?.prefabs ?? '',
    destinationValue,
    resolvedDestination,
    destinationText,
    isCustomDestination,
    updateDestination,
    resetDestination,
    pickWorldDir,
    pickModsDir,
    pickFolderDir,
    linter,
    lintActive,
    busy,
    running,
    hasRun,
    expandedStep,
    setExpandedStep,
    setup,
    lintStep,
    buildStep,
    verify,
    save,
    record,
    outcome,
    checkJob,
    fullJob,
    logOf,
    exportBuild,
    cancelExport,
    revealExported
  }
}
