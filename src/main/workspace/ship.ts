// Ship: the last steps of a build that touch things outside out/. A ship job's `full` finalizes into a staging
// folder (HYB_PREFABS), so nothing reaches the destination until verify passes and finalize copies it.
import { execFile } from 'child_process'
import { constants, copyFileSync, existsSync, mkdirSync, rmSync } from 'fs'
import { access, mkdir, stat } from 'fs/promises'
import { dirname, isAbsolute, join, posix, relative } from 'path'
import { promisify } from 'util'
import {
  isValidAssetPackName,
  type HytaleExportDestination,
  type ShipCommitResult
} from '@shared/api'
import { buildDir } from './projects'
import { under } from './paths'
import { appendDesignEntry, writeAtomic } from './review'

/** A fresh staging folder for one ship job's finalize. */
export const stagingDir = (cache: string, build: string): string =>
  join(cache, 'ship', `${build.replace(/[^\w.-]/g, '_')}-${Date.now()}`)

/** Validates that the export destination is an absolute, existing, writable folder. */
export async function validateExportDir(dir: string, create = false): Promise<string> {
  const trimmed = dir.trim()
  if (!trimmed) throw new Error('Choose an export destination folder')
  if (!isAbsolute(trimmed))
    throw new Error(`Export destination must be an absolute path: ${trimmed}`)
  if (create) await mkdir(trimmed, { recursive: true })
  const info = await stat(trimmed).catch(() => null)
  if (!info?.isDirectory()) throw new Error(`Export destination is not a folder: ${trimmed}`)
  await access(trimmed, constants.W_OK).catch(() => {
    throw new Error(`Export destination is not writable: ${trimmed}`)
  })
  return trimmed
}

/** Ensures `<packRoot>/manifest.json` exists with valid Hytale `PluginManifest` fields without overwriting an existing manifest. */
export async function ensureAssetPackManifest(packRoot: string, packName: string): Promise<string> {
  const manifestPath = join(packRoot, 'manifest.json')
  if (existsSync(manifestPath)) return manifestPath
  await mkdir(packRoot, { recursive: true })
  const manifest = {
    Group: 'BuilderStudio',
    Name: packName,
    Version: '1.0.0',
    Description: 'Prefabs exported from Hytale Builder Studio',
    IncludesAssetPack: true
  }
  writeAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  return manifestPath
}

export interface ResolvedExportDestination {
  targetRoot: string
  manifestPath?: string
}

/**
 * Resolves and prepares a Hytale export destination:
 * - `world`: `<worldPath>/prefabs/` (immediately visible in Hytale Creative Paste Tool `E`)
 * - `asset-pack`: `<modsDir>/<packName>/Server/Prefabs/` (auto-creating `manifest.json` if absent)
 * - `folder`: `<dir>/`
 */
export async function resolveExportDestination(
  destination: HytaleExportDestination
): Promise<ResolvedExportDestination> {
  if (destination.mode === 'world') {
    const worldDir = await validateExportDir(destination.worldPath)
    const prefabsRoot = join(worldDir, 'prefabs')
    await validateExportDir(prefabsRoot, true)
    return { targetRoot: prefabsRoot }
  }

  if (destination.mode === 'asset-pack') {
    const modsDir = await validateExportDir(destination.modsDir, true)
    const packName = destination.packName.trim()
    if (!isValidAssetPackName(packName)) {
      throw new Error(
        `Asset pack name must be 1-64 letters, digits, spaces, underscores, dots or hyphens: ${packName}`
      )
    }
    const packRoot = under(modsDir, packName)
    if (!packRoot) throw new Error(`Invalid asset pack name: ${packName}`)
    const manifestPath = await ensureAssetPackManifest(packRoot, packName)
    const targetRoot = join(packRoot, 'Server', 'Prefabs')
    await validateExportDir(targetRoot, true)
    return { targetRoot, manifestPath }
  }

  const targetRoot = await validateExportDir(destination.dir)
  return { targetRoot }
}

/**
 * Copies the staged final to the same sub path under `target`; refuses a file outside the staging folder.
 * `replaceOtherFormat` removes the same prefab in the other format, as Hytale's own save does: the game loads
 * `<name>.lpf` even when `<name>.prefab.json` is picked, so an older one would hide this export.
 */
export function finalizeStaged(
  staged: string,
  staging: string,
  target: string,
  replaceOtherFormat = false
): string {
  const sub = relative(staging, staged)
  const dest = under(target, sub)
  if (!under(staging, sub) || !dest || !existsSync(staged))
    throw new Error(`${staged} is not a staged final`)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(staged, dest)
  if (replaceOtherFormat) {
    const other = dest.endsWith('.lpf')
      ? dest.replace(/\.lpf$/, '.prefab.json')
      : dest.replace(/\.prefab\.json$/, '.lpf')
    if (other !== dest) rmSync(other, { force: true })
  }
  return dest
}

export function formatResultsTable(title: string, rows: readonly [string, string][]): string {
  const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  return [
    `### ${title}`,
    '',
    '| Check | Result |',
    '| --- | --- |',
    ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`)
  ].join('\n')
}

/** The results table, added at the end of the DESIGN.md log like a review gist (Status untouched). */
export async function appendResults(
  repo: string,
  build: string,
  title: string,
  rows: [string, string][]
): Promise<void> {
  await appendDesignEntry(repo, build, formatResultsTable(title, rows))
}

const git = promisify(execFile)

/** Stages and commits builds/<name> only, nothing else in the repo; succeeds cleanly if nothing changed. */
export async function commitBuild(
  repo: string,
  build: string,
  message: string,
  executable = 'git'
): Promise<ShipCommitResult> {
  buildDir(repo, build) // validates the name
  const path = posix.join('builds', build)
  const run = async (...args: string[]): Promise<string> =>
    (await git(executable, args, { cwd: repo, windowsHide: true })).stdout
  const status = (await run('status', '--porcelain', '--', path)).trim()
  if (!status) return { committed: false, output: 'Nothing to commit (already up to date)' }
  await run('add', '-A', '--', path)
  const output = await run('commit', '-m', message, '--', path)
  return { committed: true, output }
}
