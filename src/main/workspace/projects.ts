// ProjectService: builds/* read straight from the repo (DESIGN.md, out/), refreshed by a chokidar watch.
import { watch, type FSWatcher } from 'chokidar'
import { existsSync, readFileSync } from 'fs'
import { mkdir, readdir, readFile, rename, stat } from 'fs/promises'
import { dirname, isAbsolute, join, posix, relative } from 'path'
import {
  ProjectMetaSchema,
  ProjectNameSchema,
  type BuildChange,
  type BuildChangeArea,
  type BuildChangeEventKind,
  type BuildsChangedEvent,
  type BuildSummary,
  type HytalePatchline,
  type Round
} from '@shared/api'
import { normalizeProjectName } from '@shared/project-name'
import { DEFAULT_HYTALE_PATCHLINE, isHytalePatchline } from '@shared/hytale'
import { toolPath, under, writeAtomic } from './paths'

const PROJECT_META_FILE = 'project.json'
const PREFAB_EXT_RE = /\.(?:prefab\.json|lpf)$/
const ISO_VIEWS = ['preview.png', 'iso_se.png', 'iso_sw.png', 'iso_ne.png', 'iso_nw.png'] as const

export const isPrefabFile = (name: string): boolean => PREFAB_EXT_RE.test(name)
export const prefabStem = (path: string): string => posix.basename(path).replace(PREFAB_EXT_RE, '')

function readProjectDisplayName(repo: string, name: string): string {
  try {
    const file = toolPath(repo, posix.join('builds', name, PROJECT_META_FILE))
    const parsed = ProjectMetaSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
    if (parsed.success) return parsed.data.name
  } catch {
    // missing or malformed metadata falls back to the folder name
  }
  return name
}

export function writeProjectDisplayName(repo: string, name: string, displayName: string): string {
  const clean = ProjectNameSchema.parse(displayName)
  buildDir(repo, name)
  const file = toolPath(repo, posix.join('builds', name, PROJECT_META_FILE))
  writeAtomic(file, JSON.stringify({ name: clean }, null, 2) + '\n')
  return clean
}

export function readHytalePatchline(path: string): HytalePatchline {
  let content: string
  try {
    content = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return DEFAULT_HYTALE_PATCHLINE
    throw error
  }
  return patchlineOf(content)
}

function patchlineOf(content: string): HytalePatchline {
  const parsed = JSON.parse(content) as Record<string, unknown>
  const value = parsed?.patchline
  if (value === undefined || value === null || value === '') return DEFAULT_HYTALE_PATCHLINE
  if (typeof value !== 'string' || !isHytalePatchline(value))
    throw new Error(`This project or draft uses an unsupported Hytale patchline: ${String(value)}`)
  return value
}

export function projectPatchline(repo: string, name: string): HytalePatchline {
  buildDir(repo, name)
  return readHytalePatchline(toolPath(repo, `builds/${name}/hytale.json`))
}

export function draftPatchline(repo: string, path: string): HytalePatchline {
  if (!isPrefabFile(path)) return DEFAULT_HYTALE_PATCHLINE
  return readHytalePatchline(toolPath(repo, path.replace(PREFAB_EXT_RE, '.hytale.json')))
}

function originOf(content: string): [number, number, number] | undefined {
  try {
    const origin = JSON.parse(content)?.origin
    return Array.isArray(origin) && origin.length === 3 && origin.every(Number.isInteger)
      ? (origin as [number, number, number])
      : undefined
  } catch {
    return undefined
  }
}

/** The `## Status` bullets, the `### Round N: title` headings and the `### Shipped <stem> (date)` headings Export adds. */
export function parseDesign(md: string): { status: string[]; rounds: Round[]; shipped: string[] } {
  const status: string[] = []
  const rounds: Round[] = []
  const shipped: string[] = []
  let inStatus = false
  for (const line of md.split(/\r?\n/)) {
    if (/^##\s/.test(line)) inStatus = /^##\s+Status\b/i.test(line)
    else if (inStatus && line.trim()) {
      if (/^\s*[-*]\s/.test(line)) status.push(line.replace(/^\s*[-*]\s+/, ''))
      else if (status.length) status[status.length - 1] += ' ' + line.trim() // wrapped bullet
    }
    const r = /^###\s+Round\s+(\d+)\s*[:.\-–—]?\s*(.*)$/i.exec(line)
    if (r) rounds.push({ n: Number(r[1]), title: r[2].trim() })
    const s = /^###\s+Shipped\s+(.+?)(?:\s+\(\d{4}-\d{2}-\d{2}\))?\s*$/.exec(line)
    if (s) shipped.push(s[1].trim())
  }
  return {
    status: status.filter((line) => !/^[^:]+:\s*$/.test(line.trim())),
    rounds,
    shipped
  }
}

async function dirs(p: string): Promise<string[]> {
  const entries = await readdir(p, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== '__pycache__')
    .map((e) => e.name)
}

/** One unreadable or newer version file must not hide every project; running it still fails in projectSettings. */
function listedPatchline(read: () => HytalePatchline): HytalePatchline | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

async function findIsoRender(
  out: string,
  rel: (...p: string[]) => string,
  renders: Set<string>,
  stem: string
): Promise<{ path: string; mtime: number } | undefined> {
  for (const dir of [`${stem}_3d`, `${stem}_ctx`]) {
    if (!renders.has(dir)) continue
    const fullDir = join(out, dir)
    for (const file of ISO_VIEWS) {
      const s = await stat(join(fullDir, file)).catch(() => null)
      if (s?.isFile()) return { path: rel('out', dir, file), mtime: s.mtimeMs }
    }
    const entries = await readdir(fullDir, { withFileTypes: true }).catch(() => [])
    const extra = entries
      .filter((e) => e.isFile() && /^iso_.*\.png$/i.test(e.name))
      .map((e) => e.name)
      .sort()[0]
    if (extra) {
      const s = await stat(join(fullDir, extra)).catch(() => null)
      if (s?.isFile()) return { path: rel('out', dir, extra), mtime: s.mtimeMs }
    }
  }
  return undefined
}

async function summary(repo: string, name: string): Promise<BuildSummary> {
  const dir = join(repo, 'builds', name)
  const displayName = readProjectDisplayName(repo, name)
  const patchline = listedPatchline(() => projectPatchline(repo, name))
  const design = await readFile(join(dir, 'DESIGN.md'), 'utf8').catch(() => '')
  const out = join(dir, 'out')
  const rel = (...p: string[]): string => posix.join('builds', name, ...p)
  const files = await readdir(out, { withFileTypes: true }).catch(() => [])
  const versions: BuildSummary['versions'] = []
  let sheet: { path: string; mtime: number } | undefined
  // one link check for out/; a sidecar is read only when readdir lists it as a plain file (never a link)
  let outInside = false
  try {
    toolPath(repo, rel('out'))
    outInside = true
  } catch {
    outInside = false
  }
  const plain = new Set(files.filter((f) => f.isFile()).map((f) => f.name))
  await Promise.all(
    files.map(async (f) => {
      if (f.isFile() && isPrefabFile(f.name)) {
        const sidecar = f.name.replace(PREFAB_EXT_RE, '.hytale.json')
        const [s, meta] = await Promise.all([
          stat(join(out, f.name)),
          outInside && plain.has(sidecar)
            ? readFile(join(out, sidecar), 'utf8').catch(() => undefined)
            : null
        ])
        versions.push({
          path: rel('out', f.name),
          mtime: s.mtimeMs,
          size: s.size,
          patchline: !outInside
            ? undefined
            : meta === null
              ? DEFAULT_HYTALE_PATCHLINE
              : listedPatchline(() => patchlineOf(meta ?? '')),
          origin: meta ? originOf(meta) : undefined
        })
      } else if (f.isDirectory() && !f.name.startsWith('.')) {
        const s = await stat(join(out, f.name, 'sheet.png')).catch(() => null)
        if (s && (!sheet || s.mtimeMs > sheet.mtime))
          sheet = { path: rel('out', f.name, 'sheet.png'), mtime: s.mtimeMs }
      }
    })
  )
  const renders = new Set(files.filter((f) => f.isDirectory()).map((f) => f.name))
  const tagged = new Set(files.filter((f) => f.isFile()).map((f) => f.name))
  for (const v of versions) {
    const stem = prefabStem(v.path)
    if (tagged.has(`${stem}.parts.npz`)) v.parts = true
    const dir = [`${stem}_3d`, `${stem}_ctx`].find(
      (d) => renders.has(d) && existsSync(join(out, d, 'sheet.png'))
    )
    if (dir) v.sheet = rel('out', dir, 'sheet.png')
  }
  versions.sort((a, b) => b.mtime - a.mtime)
  const parsed = parseDesign(design)
  const previewCandidates = [
    ...[...parsed.shipped].reverse(),
    ...versions.map((v) => prefabStem(v.path)),
    posix.basename(name),
    'full'
  ]
  const seen = new Set<string>()
  let preview: { path: string; mtime: number } | undefined
  // Custom Render Studio thumbnails (preview.png) take priority over auto-rendered iso views
  for (const dir of renders) {
    if (!dir.endsWith('_3d') && !dir.endsWith('_ctx')) continue
    const s = await stat(join(out, dir, 'preview.png')).catch(() => null)
    if (s?.isFile() && (!preview || s.mtimeMs > preview.mtime))
      preview = { path: rel('out', dir, 'preview.png'), mtime: s.mtimeMs }
  }
  if (!preview) {
    for (const stem of previewCandidates) {
      if (!stem || seen.has(stem)) continue
      seen.add(stem)
      preview = await findIsoRender(out, rel, renders, stem)
      if (preview) break
    }
  }
  const mtime = Math.max(0, versions[0]?.mtime ?? 0, sheet?.mtime ?? 0, preview?.mtime ?? 0)
  return {
    name,
    displayName,
    patchline,
    ...parsed,
    preview: preview?.path,
    previewMtime: preview?.mtime,
    sheet: sheet?.path,
    versions,
    mtime
  }
}

export function compareBuildSummaries(a: BuildSummary, b: BuildSummary): number {
  return b.mtime - a.mtime || a.name.localeCompare(b.name)
}

function isBuildRoot(repo: string, name: string): boolean {
  const dir = join(repo, 'builds', name)
  return ['build.py', 'DESIGN.md'].some((f) => existsSync(join(dir, f)))
}

async function listBuildNames(repo: string): Promise<string[]> {
  if (!repo) return []
  const root = join(repo, 'builds')
  const names: string[] = []
  for (const d of await dirs(root)) {
    if (d === ARCHIVE) continue
    if (d.startsWith('_')) names.push(...(await dirs(join(root, d))).map((s) => `${d}/${s}`))
    else names.push(d)
  }
  return names.filter((n) => isValidBuildName(n) && isBuildRoot(repo, n))
}

export async function readBuildSummary(
  repo: string,
  name: string,
  onSummaryRead?: (build: string) => void
): Promise<BuildSummary | null> {
  if (!repo || !isValidBuildName(name)) return null
  const dir = under(repo, posix.join('builds', name))
  if (!dir || !existsSync(dir) || !isBuildRoot(repo, name)) return null
  onSummaryRead?.(name)
  return summary(repo, name)
}

/** builds/<name> with a build.py or DESIGN.md; folders starting with _ hold more builds one level down. */
export async function listBuilds(repo: string): Promise<BuildSummary[]> {
  const real = await listBuildNames(repo)
  return (await Promise.all(real.map((n) => summary(repo, n)))).sort(compareBuildSummaries)
}

const ARCHIVE = '_archive'
const BUILD_SEG_RE = /^[\w.-]+$/
const IGNORED_SEGMENTS = new Set(['__pycache__', '.cache', '.diff', '.parts', 'node_modules'])
export const ALL_BUILD_AREAS: readonly BuildChangeArea[] = [
  'summary',
  'design',
  'review',
  'refs',
  'out',
  'site'
]
const VERSION_PATH_RE = /^builds\/((?:_[\w.-]+\/)?[\w.-]+)\/out\/([\w.-]+)\.(?:prefab\.json|lpf)$/
const SHEET_PATH_RE = /^builds\/((?:_[\w.-]+\/)?[\w.-]+)\/out\/((?:[\w.-]+\/)*[\w.-]+)\.png$/

function isSafeSegment(seg: string): boolean {
  return BUILD_SEG_RE.test(seg) && seg !== '.' && seg !== '..'
}

/** Valid build id (`castle`, `_examples/showcase`), rejecting `.`/`..` segments and `_archive`. */
export function isValidBuildName(name: string): boolean {
  const parts = name.split('/')
  if (parts.length === 1) return isSafeSegment(parts[0]) && parts[0] !== ARCHIVE
  if (parts.length === 2) {
    const [group, leaf] = parts
    return group.startsWith('_') && group !== ARCHIVE && isSafeSegment(group) && isSafeSegment(leaf)
  }
  return false
}

/** Parses `builds/<build>/out/<stem>.(prefab.json|lpf)`, validating build id and stem segments. */
export function parseBuildVersionPath(path: string): { build: string; stem: string } | null {
  const m = VERSION_PATH_RE.exec(path)
  if (!m) return null
  const [, build, stem] = m
  if (!isValidBuildName(build) || !isSafeSegment(stem)) return null
  return { build, stem }
}

/** Parses `builds/<build>/out/.../<file>.png`, validating build id and every path segment. */
export function parseBuildSheetPath(path: string): { build: string; relOut: string } | null {
  const m = SHEET_PATH_RE.exec(path)
  if (!m) return null
  const [, build, relOut] = m
  if (!isValidBuildName(build)) return null
  if (relOut.split('/').some((seg) => !isSafeSegment(seg))) return null
  return { build, relOut }
}

/** Sends a file or folder to the Recycle Bin (Electron's shell.trashItem; injected so tests can run in node). */
export type Trash = (path: string) => Promise<void>

export function buildDir(repo: string, name: string): string {
  const dir = isValidBuildName(name) ? under(repo, posix.join('builds', name)) : null
  if (!dir || !existsSync(dir)) throw new Error(`no build ${name}`)
  return dir
}

/** builds/<b>/out/<stem>.(prefab.json|lpf), its <stem>_3d/ and _ctx/ renders, its <stem>.parts.npz op tags and the
 *  .parts/<stem>/ files cut from them to the Recycle Bin. */
export async function deleteVersion(repo: string, path: string, trash: Trash): Promise<void> {
  const parsed = parseBuildVersionPath(path)
  const file = parsed && under(repo, path)
  if (!parsed || !file || !existsSync(file)) throw new Error(`no version ${path}`)
  await trash(file)
  const beside = [
    `${parsed.stem}_3d`,
    `${parsed.stem}_ctx`,
    `${parsed.stem}.parts.npz`,
    `${parsed.stem}.hytale.json`,
    `.parts/${parsed.stem}`
  ]
  for (const p of beside.map((s) => join(dirname(file), s))) if (existsSync(p)) await trash(p)
}

/** Updates the project's display name in project.json while keeping its folder stable; returns its build id. */
export async function renameBuild(repo: string, name: string, to: string): Promise<string> {
  const clean = ProjectNameSchema.parse(to)
  buildDir(repo, name)
  const existing = await listBuildNames(repo)
  const target = normalizeProjectName(clean)
  if (
    existing.some(
      (b) => b !== name && normalizeProjectName(readProjectDisplayName(repo, b)) === target
    )
  )
    throw new Error(`${clean} already exists`)
  writeProjectDisplayName(repo, name, clean)
  return name
}

/** Keeps the sources: the build to builds/_archive/<name>, its out/ (drafts and renders) to the Recycle Bin.
 *  When either step fails, the build stays where it was. */
export async function archiveBuild(repo: string, name: string, trash: Trash): Promise<string> {
  const dir = buildDir(repo, name)
  let target = join(repo, 'builds', ARCHIVE, posix.basename(name))
  if (existsSync(target)) target += '_' + new Date().toISOString().slice(0, 19).replace(/\D/g, '')
  await mkdir(dirname(target), { recursive: true })
  // first the move: Windows refuses it while a file in the build is open, such as an attachment being copied
  await rename(dir, target)
  const out = join(target, 'out')
  try {
    if (existsSync(out)) await trash(out)
  } catch (e) {
    await rename(target, dir)
    throw e
  }
  return target
}

/** Bytes under builds/<name>/out, for the delete dialog. */
export async function outSize(repo: string, name: string): Promise<number> {
  const walk = async (p: string): Promise<number> => {
    const entries = await readdir(p, { withFileTypes: true }).catch(() => [])
    const sizes = await Promise.all(
      entries.map((e) =>
        e.isDirectory()
          ? walk(join(p, e.name))
          : stat(join(p, e.name)).then(
              (s) => s.size,
              () => 0
            )
      )
    )
    return sizes.reduce((a, b) => a + b, 0)
  }
  return walk(join(buildDir(repo, name), 'out'))
}

export interface RawWatchEvent {
  event: BuildChangeEventKind
  path: string
}

export type ClassifiedWorkspaceChange =
  | { kind: 'ignore' }
  | { kind: 'ambiguous' }
  | { kind: 'build'; build: string; areas: BuildChangeArea[]; event: BuildChangeEventKind }

const DEFAULT_MAX_DELTA_BUILDS = 32
const DEFAULT_DEBOUNCE_MS = 300
const DEFAULT_STABILITY_MS = 400
const DEFAULT_RECOVERY_DELAY_MS = 1000

/** Classifies a chokidar path under `builds/` into an ignored event, a specific build & area, or an ambiguous full refresh. */
export function classifyWorkspacePath(
  buildsRoot: string,
  event: BuildChangeEventKind,
  filePath: string
): ClassifiedWorkspaceChange {
  const rel = relative(buildsRoot, filePath).replace(/\\/g, '/')
  if (rel === '' || rel === '.') return { kind: 'ambiguous' }
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return { kind: 'ignore' }
  const parts = rel.split('/').filter(Boolean)
  if (parts.length === 0) return { kind: 'ambiguous' }
  if (parts.some((seg) => IGNORED_SEGMENTS.has(seg))) return { kind: 'ignore' }
  if (parts[0] === ARCHIVE || parts[0].startsWith('.')) return { kind: 'ignore' }

  const isDirEvent = event === 'addDir' || event === 'unlinkDir'
  let build: string
  let sub: string[]
  if (parts[0].startsWith('_')) {
    if (parts.length === 1) return isDirEvent ? { kind: 'ambiguous' } : { kind: 'ignore' }
    if (parts[1].startsWith('.')) return { kind: 'ignore' }
    build = `${parts[0]}/${parts[1]}`
    if (!isValidBuildName(build)) return { kind: 'ignore' }
    if (parts.length === 2) {
      return isDirEvent
        ? { kind: 'build', build, areas: [...ALL_BUILD_AREAS], event }
        : { kind: 'ignore' }
    }
    sub = parts.slice(2)
  } else {
    build = parts[0]
    if (!isValidBuildName(build)) return { kind: 'ignore' }
    if (parts.length === 1) {
      return isDirEvent
        ? { kind: 'build', build, areas: [...ALL_BUILD_AREAS], event }
        : { kind: 'ignore' }
    }
    sub = parts.slice(1)
  }

  const top = sub[0]
  if (top === 'DESIGN.md') return { kind: 'build', build, areas: ['summary', 'design'], event }
  if (top === 'build.py' || top === PROJECT_META_FILE || top === 'hytale.json')
    return { kind: 'build', build, areas: ['summary'], event }
  if (top === 'out') return { kind: 'build', build, areas: ['summary', 'out'], event }
  if (top === 'review') return { kind: 'build', build, areas: ['review'], event }
  if (top === 'refs') return { kind: 'build', build, areas: ['refs'], event }
  if (top === 'data' && (sub.length === 1 || sub[1] === 'site.json'))
    return { kind: 'build', build, areas: ['site'], event }
  return { kind: 'ignore' }
}

export type CoalescedWorkspaceBatch =
  | { kind: 'empty' }
  | { kind: 'full'; reason: 'ambiguous' }
  | {
      kind: 'delta'
      entries: Map<string, { areas: Set<BuildChangeArea>; events: Set<BuildChangeEventKind> }>
    }

/** Coalesces a burst of raw filesystem events by build id, falling back to full refresh on ambiguity or burst overflow. */
export function coalesceWorkspaceEvents(
  buildsRoot: string,
  rawEvents: readonly RawWatchEvent[],
  maxDeltaBuilds = DEFAULT_MAX_DELTA_BUILDS
): CoalescedWorkspaceBatch {
  const entries = new Map<
    string,
    { areas: Set<BuildChangeArea>; events: Set<BuildChangeEventKind> }
  >()
  for (const raw of rawEvents) {
    const classified = classifyWorkspacePath(buildsRoot, raw.event, raw.path)
    if (classified.kind === 'ignore') continue
    if (classified.kind === 'ambiguous') return { kind: 'full', reason: 'ambiguous' }
    let entry = entries.get(classified.build)
    if (!entry) {
      entry = { areas: new Set(), events: new Set() }
      entries.set(classified.build, entry)
      if (entries.size > maxDeltaBuilds) return { kind: 'full', reason: 'ambiguous' }
    }
    for (const area of classified.areas) entry.areas.add(area)
    entry.events.add(classified.event)
  }
  return entries.size === 0 ? { kind: 'empty' } : { kind: 'delta', entries }
}

/** Resolves a burst of raw filesystem events into a typed `BuildsChangedEvent`, reading summaries only for affected builds. */
export async function resolveWorkspaceChanges(
  repo: string,
  rawEvents: readonly RawWatchEvent[],
  options: { maxDeltaBuilds?: number; onSummaryRead?: (build: string) => void } = {}
): Promise<BuildsChangedEvent | null> {
  if (!repo || rawEvents.length === 0) return null
  const batch = coalesceWorkspaceEvents(
    join(repo, 'builds'),
    rawEvents,
    options.maxDeltaBuilds ?? DEFAULT_MAX_DELTA_BUILDS
  )
  if (batch.kind === 'empty') return null
  if (batch.kind === 'full') return batch
  const changes: BuildChange[] = await Promise.all(
    [...batch.entries.entries()].map(async ([build, entry]) => {
      const areas = [...entry.areas]
      const events = [...entry.events]
      if (entry.areas.has('summary') || entry.areas.has('out')) {
        const s = await readBuildSummary(repo, build, options.onSummaryRead)
        return { build, summary: s, areas, events }
      }
      return { build, areas, events }
    })
  )
  return { kind: 'delta', changes }
}

/** Builds an immediate typed delta event for a single IPC-mutated build (reading at most one summary). */
export async function createBuildDeltaEvent(
  repo: string,
  build: string,
  areas: readonly BuildChangeArea[],
  event: BuildChangeEventKind = 'ipc',
  onSummaryRead?: (build: string) => void
): Promise<BuildsChangedEvent> {
  const uniqueAreas = [...new Set(areas)]
  const needsSummary = uniqueAreas.includes('summary') || uniqueAreas.includes('out')
  const s = needsSummary ? await readBuildSummary(repo, build, onSummaryRead) : undefined
  return {
    kind: 'delta',
    changes: [
      {
        build,
        ...(needsSummary ? { summary: s } : {}),
        areas: uniqueAreas,
        events: [event]
      }
    ]
  }
}

export interface ProjectServiceOptions {
  debounceMs?: number
  maxDeltaBuilds?: number
  stabilityThresholdMs?: number
  recoveryDelayMs?: number
  onSummaryRead?: (build: string) => void
}

export class ProjectService {
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | undefined
  private recoveryTimer: NodeJS.Timeout | undefined
  private epoch = 0
  private repo = ''
  private pending: RawWatchEvent[] = []
  private flushChain: Promise<void> = Promise.resolve()

  constructor(
    private changed: (event: BuildsChangedEvent) => void,
    private options: ProjectServiceOptions = {}
  ) {}

  async watch(repo: string): Promise<void> {
    const epoch = ++this.epoch
    this.repo = repo
    this.clearPending()
    await this.closeWatcher()
    if (epoch !== this.epoch || !repo || !existsSync(join(repo, 'builds'))) return
    const watcher = watch(join(repo, 'builds'), {
      ignoreInitial: true,
      depth: 4, // builds/<group>/<name>/out/<stem>_3d/sheet.png
      awaitWriteFinish: {
        stabilityThreshold: this.options.stabilityThresholdMs ?? DEFAULT_STABILITY_MS,
        pollInterval: 100
      },
      ignored: (p) => /[\\/](__pycache__|\.cache|\.diff|\.parts|node_modules)([\\/]|$)/.test(p)
    })
    if (epoch !== this.epoch) {
      await watcher.close()
      return
    }
    this.watcher = watcher
    watcher.on('all', (event, filePath) => {
      if (epoch !== this.epoch) return
      if (
        event === 'add' ||
        event === 'change' ||
        event === 'unlink' ||
        event === 'addDir' ||
        event === 'unlinkDir'
      ) {
        this.record(event, filePath)
      }
    })
    watcher.on('error', () => {
      if (epoch !== this.epoch) return
      this.handleWatcherError(epoch, repo)
    })
  }

  /** Records a raw watcher event into the current debounce window (exposed for deterministic tests). */
  record(event: BuildChangeEventKind, filePath: string): void {
    if (!this.repo) return
    const classified = classifyWorkspacePath(join(this.repo, 'builds'), event, filePath)
    if (classified.kind === 'ignore') return
    this.pending.push({ event, path: filePath })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS)
  }

  /** Resolves and emits any queued changes in serialized order. */
  flush(): Promise<void> {
    const run = this.flushChain.then(() => this.flushNow())
    this.flushChain = run.catch(() => {})
    return run
  }

  private async flushNow(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const epoch = this.epoch
    const repo = this.repo
    if (!repo || this.pending.length === 0) return
    const batch = this.pending
    this.pending = []
    const resolvedEvent = await resolveWorkspaceChanges(repo, batch, {
      maxDeltaBuilds: this.options.maxDeltaBuilds,
      onSummaryRead: this.options.onSummaryRead
    })
    if (epoch !== this.epoch || !resolvedEvent) return
    this.changed(resolvedEvent)
  }

  /** Emits an immediate delta for an IPC-mutated build without waiting for the filesystem debounce. */
  async notifyBuild(repo: string, build: string, areas: readonly BuildChangeArea[]): Promise<void> {
    if (!repo) return
    const epoch = this.epoch
    const event = await createBuildDeltaEvent(repo, build, areas, 'ipc', this.options.onSummaryRead)
    if (this.repo && repo !== this.repo) return
    if (epoch !== this.epoch) return
    this.changed(event)
  }

  /** Recovers from a watcher error by emitting full reconciliation and re-establishing the watcher. */
  handleWatcherError(epoch = this.epoch, repo = this.repo): void {
    if (epoch !== this.epoch || !repo || this.recoveryTimer) return
    this.clearPending()
    void this.closeWatcher()
    this.changed({ kind: 'full', reason: 'watcher-recovery' })
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined
      if (epoch !== this.epoch || this.repo !== repo) return
      void this.watch(repo).then(() => {
        if (this.repo === repo && this.watcher) {
          this.changed({ kind: 'full', reason: 'watcher-recovery' })
        }
      })
    }, this.options.recoveryDelayMs ?? DEFAULT_RECOVERY_DELAY_MS)
  }

  private clearPending(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    clearTimeout(this.recoveryTimer)
    this.recoveryTimer = undefined
    this.pending = []
  }

  private async closeWatcher(): Promise<void> {
    const watcher = this.watcher
    this.watcher = null
    await watcher?.close()
  }

  async dispose(): Promise<void> {
    this.epoch++
    this.clearPending()
    await this.closeWatcher()
  }
}
