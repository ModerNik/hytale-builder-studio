// The Workspace's labels and pure helpers. The bridge data and parts overlays are in lib/analysis.ts;
// UI lives in app/workspace/*.
import {
  type BuildSummary,
  type HytalePatchline,
  type Job,
  type LintRule,
  type LintRuleToggles,
  type LintWhere,
  type PartInfo
} from '@shared/api'
import { DEFAULT_LINT_RULES } from '@shared/constants'
import { splitStateBlockId } from '@shared/hytale-math'
import type { Cell } from '@/entities/viewer/ui/BuildViewer'
import type { ViewName } from '@/entities/viewer/model/look'
import { isLintRuleEnabled, short } from '@/shared/lib/format'
export { errorMessage as errorText } from '@/shared/ui/feedback/errors'

/** Files over this size are checked and counted only when asked: the bridge reads the whole array. */
export const AUTO_LINT_BYTES = 512 * 1024

export type BuildVersion = {
  path: string
  mtime: number
  size: number
  sheet?: string
  parts?: boolean
  patchline?: HytalePatchline
  origin?: [number, number, number] // where the file's (0, 0, 0) sits in build coordinates
}

export const versionName = (path: string): string =>
  path
    .split('/')
    .pop()!
    .replace(/\.(?:prefab\.json|lpf)$/i, '')

export const partLabel = (name: string): string => (name === '-' ? 'Untagged' : name)

/** The build code that opened a part: `file:line in fn()`. */
export const partSources = (p: PartInfo): string[] =>
  p.sources.map(([f, l, fn]) => `${f}:${l} in ${fn}()`)

/** A part's center cell, for Locate. */
export const partCenter = (p: PartInfo): Cell =>
  p.box[0].map((lo, i) => Math.round((lo + p.box[1][i]) / 2)) as Cell

/** Returns the center of the combined bounding box of one or more selected parts. */
export function selectedPartsCenter(parts: readonly PartInfo[]): Cell | null {
  if (!parts.length) return null
  if (parts.length === 1) return partCenter(parts[0])
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const p of parts) {
    minX = Math.min(minX, p.box[0][0])
    minY = Math.min(minY, p.box[0][1])
    minZ = Math.min(minZ, p.box[0][2])
    maxX = Math.max(maxX, p.box[1][0])
    maxY = Math.max(maxY, p.box[1][1])
    maxZ = Math.max(maxZ, p.box[1][2])
  }
  return [
    Math.round((minX + maxX) / 2),
    Math.round((minY + maxY) / 2),
    Math.round((minZ + maxZ) / 2)
  ]
}

/** Resolves the newest available render image (version sheet, build sheet, or build preview). */
export function latestRenderOf(
  build: Pick<BuildSummary, 'sheet' | 'preview' | 'previewMtime' | 'mtime'> | undefined,
  version?: Pick<BuildVersion, 'sheet' | 'mtime'> | null
): { path: string; mtime: number } | null {
  if (version?.sheet) return { path: version.sheet, mtime: Math.round(version.mtime) }
  if (build?.sheet) return { path: build.sheet, mtime: Math.round(build.mtime) }
  if (build?.preview)
    return { path: build.preview, mtime: Math.round(build.previewMtime ?? build.mtime) }
  return null
}

export const CAMERA_LABELS: Partial<Record<ViewName, string>> = {
  iso_se: 'Southeast',
  iso_ne: 'Northeast',
  iso_nw: 'Northwest',
  iso_sw: 'Southwest',
  top: 'Top',
  elev_s: 'Front (south)',
  elev_e: 'Right (east)',
  elev_n: 'Back (north)',
  elev_w: 'Left (west)',
  orbit: 'Free orbit',
  bottom: 'Bottom'
}

const SIDES: Record<string, string> = {
  n: 'north',
  e: 'east',
  s: 'south',
  w: 'west',
  ne: 'northeast',
  nw: 'northwest',
  se: 'southeast',
  sw: 'southwest'
}

/** What a render file shows, from the view the engine named it after: eye_s.png is "Eye (south)". */
export function renderLabel(path: string): string {
  const stem = path
    .split(/[\\/]/)
    .pop()!
    .replace(/\.\w+$/, '')
  if (stem === 'sheet') return 'All views'
  const words = stem
    // "Front (south)" is the flat elev_s; front_s has perspective
    .replace(/^front_(?=[nesw]$)/, 'facade_')
    .replace(/^elev_/, 'elevation_')
    .replace(/_([ns][ew]|[nesw])$/, (_, side) => ` (${SIDES[side]})`)
    .replaceAll('_', ' ')
  return CAMERA_LABELS[stem as ViewName] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

export const CHECK_LABELS: Record<string, string> = {
  invalid: 'Invalid blocks or rotations',
  filler_broken: 'Broken multi-blocks',
  filler_overlap: 'Overlapping multi-blocks',
  support: 'Missing support',
  dark: 'Dark areas',
  gap: 'Hitbox gaps',
  clip: 'Hitbox clips',
  palette: 'Block types'
}
export const checkLabel = (key: string): string => CHECK_LABELS[key] ?? key.replaceAll('_', ' ')

/** Check markers in the 3D view and the dot beside each check: categorical and semantic tokens. */
export const CHECK_COLORS: Record<string, string> = {
  invalid: '--cat-5',
  filler_broken: '--cat-7',
  filler_overlap: '--danger-solid',
  support: '--cat-2',
  dark: '--cat-1',
  gap: '--cat-3',
  clip: '--warning-solid'
}

export const CHECK_DESCRIPTIONS: Record<LintRule, string> = {
  invalid:
    'Unknown block IDs, invalid VariantRotation indices, unknown fluids or out-of-range fluid levels.',
  filler_broken:
    'Multi-block origins missing required filler cells, or orphaned filler cells pointing to a missing origin.',
  filler_overlap: 'Multi-block footprints colliding with or clobbering another block.',
  support: 'Blocks violating Hytale structural support or falling-block rules.',
  dark: 'Covered spawnable cells with RGB block light (0, 0, 0). Turning this off also speeds up checks.',
  gap: 'Open gaps through walls or floors detected from block hitboxes.',
  clip: 'Adjacent block hitboxes clipping into each other.'
}

export const JOB_LABELS: Record<Job['spec']['part'], string> = {
  proto: 'Draft generation',
  check: 'Build check',
  full: 'Full build',
  dump: 'Layer export'
}

/** The material list grouped by base block id, biggest first, each with its synthesized state variants. */
export function groupMaterials(
  states: [string, number][]
): [string, { n: number; states: [string, number][] }][] {
  const grouped = new Map<string, { n: number; states: [string, number][] }>()
  for (const [raw, n] of states) {
    if (raw.includes('[')) {
      const [id, properties = ''] = short(raw).split('[')
      const block = grouped.get(id) ?? { n: 0, states: [] }
      block.n += n
      if (properties) block.states.push([properties.replace(/]$/, '').replaceAll(',', ', '), n])
      grouped.set(id, block)
      continue
    }
    const { baseId, stateName } = splitStateBlockId(raw)
    const block = grouped.get(baseId) ?? { n: 0, states: [] }
    block.n += n
    if (stateName) block.states.push([stateName, n])
    grouped.set(baseId, block)
  }
  return [...grouped].sort((a, b) => b[1].n - a[1].n)
}

/**
 * The checks to locate: generation checks run before hidden blocks are removed, so a check is placed in
 * 3D only where the saved file found the same count as the job did.
 */
export function locatableChecks(
  where: Record<string, LintWhere>,
  counts: Record<string, number>,
  jobCounts?: Record<string, number>,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): [string, LintWhere][] {
  return Object.entries(where).filter(
    ([k]) =>
      isLintRuleEnabled(k, rules) &&
      (!jobCounts || (jobCounts[k] > 0 && counts[k] === jobCounts[k]))
  )
}

/** Checks the job counted that the saved file counts differently. */
export const shiftedChecks = (
  counts: Record<string, number>,
  jobCounts?: Record<string, number>,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): string[] =>
  Object.entries(jobCounts ?? {})
    .filter(([k, n]) => isLintRuleEnabled(k, rules) && n > 0 && counts[k] !== n)
    .map(([k]) => k)
