// The Export screen's pure logic: lint formatting, DESIGN.md result rows, destination resolution, and job waiting.
import { type HytaleExportDestination, type Job, type LintRuleToggles } from '@shared/api'
import { DEFAULT_LINT_RULES } from '@shared/constants'
import { EXPORT_FORMAT_INFO, type ExportFormat } from '@shared/hytale'
import type { ExportDestinationValue } from '@/entities/settings/ui/ExportDestinationPicker'
import { useJobs } from '@/entities/job/model/jobs'
import { isLintRuleEnabled, LINT_LABELS } from '@/shared/lib/format'

/** "falls (gravity) 3, overhang 2", "clean", or "not run". */
export function lintText(
  counts: Record<string, number> | undefined,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): string {
  if (!counts) return 'not run'
  return (
    Object.entries(counts)
      .filter(([k, c]) => c && isLintRuleEnabled(k, rules))
      .map(([k, c]) => `${LINT_LABELS[k] ?? k} ${c}`)
      .join(', ') || 'clean'
  )
}

/** Converts picker UI state + detected defaults into a concrete IPC `HytaleExportDestination`, or null if incomplete. */
export function resolvePickerDestination(
  value: ExportDestinationValue,
  detectedModsDir = '',
  defaultFolderDir = ''
): HytaleExportDestination | null {
  if (value.mode === 'world') {
    const worldPath = value.worldPath.trim()
    return worldPath ? { mode: 'world', worldPath } : null
  }
  if (value.mode === 'asset-pack') {
    const modsDir = (value.modsDir || detectedModsDir).trim()
    const packName = value.packName.trim()
    return modsDir && packName ? { mode: 'asset-pack', modsDir, packName } : null
  }
  const dir = (value.folderDir || defaultFolderDir).trim()
  return dir ? { mode: 'folder', dir } : null
}

/** Human-readable summary of a resolved Hytale export destination. */
export function destinationSummary(dest: HytaleExportDestination | null): string {
  if (!dest) return 'No destination configured'
  if (dest.mode === 'world') return `${dest.worldPath}\\prefabs`
  if (dest.mode === 'asset-pack') return `${dest.modsDir}\\${dest.packName}\\Server\\Prefabs`
  return dest.dir
}

/** Rows appended to builds/<name>/DESIGN.md after an automatic export. */
export function exportResultsRows(input: {
  file: string
  format: ExportFormat
  shape: readonly number[]
  paste: readonly number[]
  lintSummary: string
  verifySummary: string
  exportedTo: string
}): [string, string][] {
  const fmt = EXPORT_FORMAT_INFO[input.format]
  return [
    ['File', input.file],
    ['Format', `${fmt.extension} (${fmt.label})`],
    ['Shape', input.shape.join(' × ')],
    ['Paste at', input.paste.join(', ')],
    ['Lint', input.lintSummary],
    ['Verify', input.verifySummary],
    ['Exported to', input.exportedTo]
  ]
}

/** Resolves with the job once it ends. */
export function waitForJob(id: number): Promise<Job> {
  return new Promise((resolve) => {
    const ended = (): Job | undefined =>
      useJobs.getState().jobs.find((j) => j.id === id && j.state !== 'running')
    const now = ended()
    if (now) return resolve(now)
    const off = useJobs.subscribe(() => {
      const j = ended()
      if (j) {
        off()
        resolve(j)
      }
    })
  })
}

/** "14:20:36 after 5s" for a finished job. */
export function endedText(j: Job): string {
  const at = new Date(j.ended ?? Date.now()).toLocaleTimeString('en-GB')
  return `${at} after ${Math.round(((j.ended ?? Date.now()) - j.started) / 1000)}s`
}
