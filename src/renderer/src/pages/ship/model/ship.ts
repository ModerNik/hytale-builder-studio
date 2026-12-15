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

export interface ExportVerification {
  ok: boolean
  summary: string
  detail: string
  designSummary: string
}

/**
 * Verifies a reloaded staged export against the build's emitted metrics.
 * Staged exports omit `.hytale.json`, so reloading yields the tight non-empty bounding box
 * rather than the padded canvas shape; every reloaded axis must fit within the built canvas.
 */
export function verifyExportResult(input: {
  reloadedBlocks: number
  builtBlocks?: number
  reloadedShape: readonly number[]
  builtShape: readonly number[]
}): ExportVerification {
  const { reloadedBlocks, builtBlocks, reloadedShape, builtShape } = input
  const blocksOk = builtBlocks === undefined ? true : reloadedBlocks === builtBlocks
  const shapeOk =
    reloadedShape.length === 3 &&
    builtShape.length === 3 &&
    reloadedShape.every((d, i) => d >= 0 && d <= builtShape[i]) &&
    (reloadedBlocks === 0 || reloadedShape.every((d) => d > 0))
  const exactShape = shapeOk && reloadedShape.every((d, i) => d === builtShape[i])
  const ok = blocksOk && shapeOk

  if (ok) {
    const shapeNote = exactShape
      ? `shape ${reloadedShape.join('×')} matches`
      : `bounds ${reloadedShape.join('×')} fit within ${builtShape.join('×')} canvas`
    const detail = `Verified ${reloadedBlocks.toLocaleString()} blocks · ${shapeNote}`
    return {
      ok: true,
      summary: detail,
      detail,
      designSummary: exactShape
        ? 'bill and shape match'
        : `bill matches (${reloadedBlocks.toLocaleString()} blocks, bounds ${reloadedShape.join('×')})`
    }
  }

  const reasons: string[] = []
  if (!blocksOk) reasons.push('block count mismatch')
  if (!shapeOk) reasons.push('bounds exceed built canvas')
  const summary = `Verification failed: ${reasons.join(' and ')}`
  const detail = `Reloaded ${reloadedBlocks.toLocaleString()} blocks (${builtBlocks?.toLocaleString() ?? '?'} built), bounds ${reloadedShape.join('×')} (${builtShape.join('×')} canvas)`
  return { ok: false, summary, detail, designSummary: summary }
}

/** Resolves with the job once it ends, or null if aborted or evicted before finishing. */
export function waitForJob(id: number, signal?: AbortSignal): Promise<Job | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null)
      return
    }
    let settled = false
    let seen = false
    const finish = (job: Job | null): void => {
      if (settled) return
      settled = true
      off()
      signal?.removeEventListener('abort', onAbort)
      resolve(job)
    }
    const onAbort = (): void => finish(null)
    const check = (): void => {
      const job = useJobs.getState().jobs.find((j) => j.id === id)
      if (job) {
        seen = true
        if (job.state !== 'running') finish(job)
      } else if (seen) {
        finish(null)
      }
    }
    const off = useJobs.subscribe(check)
    signal?.addEventListener('abort', onAbort, { once: true })
    check()
  })
}

/** "14:20:36 after 5s" for a finished job. */
export function endedText(j: Job): string {
  const at = new Date(j.ended ?? Date.now()).toLocaleTimeString('en-GB')
  return `${at} after ${Math.round(((j.ended ?? Date.now()) - j.started) / 1000)}s`
}
