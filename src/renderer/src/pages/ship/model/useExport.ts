// The Export screen's state and its one-button export: full build into staging -> read the file back ->
// copy to the destination -> DESIGN.md row and local Git commit. ui/Ship.tsx renders what this returns.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { HytaleExportMode, Job, JobSpec } from '@shared/api'
import { DEFAULT_LINTER_SETTINGS } from '@shared/constants'
import {
  DEFAULT_HYTALE_PATCHLINE,
  defaultExportFormat,
  supportedExportFormats,
  type ExportFormat
} from '@shared/hytale'
import type { ExportDestinationValue } from '@/entities/settings/ui/ExportDestinationPicker'
import { hasEnabledLintRule, lintProblems } from '@/shared/lib/format'
import { queryClient, studio } from '@/shared/api/studio'
import { lastOf, useJobs } from '@/entities/job/model/jobs'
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
  waitForJob
} from './ship'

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

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads most of this state
export function useExport(name: string) {
  const { data: build } = useBuild(name)
  const settings = useSettings().data
  const detectedQuery = useDetected()
  const detected = detectedQuery.data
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null)
  const [jobId, setJobId] = useState<number | null>(null)

  const activeJobId = useRef<number | null>(null)
  const canceled = useRef(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      canceled.current = true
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

  const job = jobId !== null ? jobs.find((j) => j.id === jobId) : undefined
  const log = job ? (logs[job.id] ?? job.log) : []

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
    canceled.current = true
    abortRef.current?.abort()
    abortRef.current = null
    const id = activeJobId.current
    if (id !== null) {
      activeJobId.current = null
      await studio.jobs.cancel(id).catch(() => undefined)
    }
  }

  async function runJob(spec: JobSpec): Promise<Job | null> {
    const id = await studio.jobs.run(spec)
    if (canceled.current) {
      await studio.jobs.cancel(id).catch(() => undefined)
      return null
    }
    activeJobId.current = id
    setJobId(id)
    const finished = await waitForJob(id, abortRef.current?.signal)
    activeJobId.current = null
    return finished
  }

  async function exportBuild(): Promise<void> {
    if (busy || !resolvedDestination) return
    canceled.current = false
    abortRef.current = new AbortController()
    setRunning(true)
    setOutcome(null)
    setError(null)
    setJobId(null)

    try {
      await queryClient.cancelQueries({ queryKey: ['availability'] })
      const checked = await studio.availability.get(true)
      queryClient.setQueryData(['availability'], checked)
      if (canceled.current) return
      const missing = isCustomDestination
        ? checked.features.engine.missing
        : [...new Set([...checked.features.engine.missing, ...checked.features.export.missing])]
      if (missing.length) {
        setError(missing.map((n) => checked.requirements[n].detail).join('; '))
        return
      }

      const built = await runJob({
        part: 'full',
        build: name,
        ship: true,
        format,
        noRender: !targetPack.data || !checked.requirements.browser.ok
      })
      if (canceled.current || built?.state === 'canceled') return
      const { wrote, bill, lint } = lastOf(built ?? undefined)
      const staged = built?.events.find((e) => e.event === 'copied')
      if (built?.state !== 'done' || !wrote || staged?.event !== 'copied') {
        const lastLine = built && (useJobs.getState().logs[built.id] ?? built.log).at(-1)
        setError(
          built
            ? `Build failed (exit ${built.code ?? '?'})${lastLine ? `: ${lastLine}` : ''}`
            : 'The build ended unexpectedly. Try again.'
        )
        return
      }

      // The engine writes a prefab over its own read limits, or with a wrong block count, without failing
      const reloaded = await studio.bridge.call(
        'bill',
        { path: staged.path, top: 1 },
        undefined,
        built.patchline ?? patchline
      )
      if (canceled.current) return
      if (bill && reloaded.total !== bill.total) {
        setError(
          `The prefab has ${reloaded.total.toLocaleString()} blocks, but the build made ${bill.total.toLocaleString()}. Nothing was saved.`
        )
        return
      }

      setSaving(true)
      const exportedPath = await studio.ship.finalize(built.id, undefined, resolvedDestination)

      const builtStem = stem(wrote.path)
      const lintSummary = lintActive ? lintText(lint?.counts, linter.rules) : 'off in Settings'
      let recordWarning: string | undefined
      try {
        await studio.ship.results(
          name,
          `Shipped ${builtStem} (${new Date().toLocaleDateString('sv')})`,
          exportResultsRows({
            file: wrote.path,
            format,
            shape: wrote.shape,
            paste: wrote.paste,
            lintSummary,
            exportedTo: exportedPath
          })
        )
        void queryClient.invalidateQueries({ queryKey: ['design', name] })
        if (checked.features.commit.ok) await studio.ship.commit(name, `${name}: ship ${builtStem}`)
      } catch (e) {
        recordWarning = errorText(e)
      }

      setOutcome({
        fileName: exportedPath.split(/[\\/]/).pop() ?? exportedPath,
        path: exportedPath,
        format,
        exportMode: resolvedDestination.mode,
        shape: wrote.shape,
        paste: wrote.paste,
        lintCount: lintActive && lint ? lintProblems(lint.counts, linter.rules) : 0,
        lintSummary,
        recordWarning
      })
    } catch (e) {
      if (!canceled.current) setError(errorText(e))
    } finally {
      activeJobId.current = null
      abortRef.current = null
      setRunning(false)
      setSaving(false)
    }
  }

  return {
    build,
    loading: !build || !settings || detectedQuery.isPending,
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
    busy,
    running,
    stage: saving ? 'save' : job?.state === 'done' ? 'verify' : job?.stage,
    saving,
    log,
    error,
    outcome,
    exportBuild,
    cancelExport,
    revealExported
  }
}
