// Development-only .env loader and settings overrides; never active in packaged builds.
import { existsSync, readFileSync, statSync } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { parseEnv } from 'util'
import {
  HytaleExportModeSchema,
  HytalePatchlineSchema,
  ProviderSchema,
  SETUP_STEPS,
  SettingsSchema,
  UI_SCALES,
  type Settings
} from '@shared/api'

/** Highest-to-lowest precedence, matching Vite's development env lookup. */
const DEV_ENV_FILES = ['.env.development.local', '.env.development', '.env.local', '.env'] as const

type StringSettingKey = {
  [K in keyof Settings]-?: Settings[K] extends string ? K : never
}[keyof Settings]

const STRING_SETTINGS: ReadonlyArray<readonly [envKey: string, settingKey: StringSettingKey]> = [
  ['BS_WORKSPACE', 'workspace'],
  ['BS_ASSETS', 'assets'],
  ['BS_RESOURCES', 'resources'],
  ['BS_RUNTIME', 'runtime'],
  ['BS_RUNTIME_HOME', 'runtimeHome'],
  ['BS_PREVIOUS_RUNTIME', 'previousRuntime'],
  ['BS_CACHE', 'cache'],
  ['BS_PYTHON', 'python'],
  ['BS_BROWSER', 'browser'],
  ['BS_GIT', 'git'],
  ['BS_IMPORT_SOURCE', 'importSource'],
  ['BS_HYTALE_HOME', 'hytaleHome'],
  ['BS_ASSETS_ZIP', 'assetsZip'],
  ['BS_PACK', 'pack'],
  ['BS_SAVES', 'saves'],
  ['BS_PREFABS', 'prefabs'],
  ['BS_EXPORT_WORLD', 'exportWorld'],
  ['BS_EXPORT_ASSET_PACK', 'exportAssetPack'],
  ['BS_EXPORT_MODS_DIR', 'exportModsDir'],
  ['BS_CLAUDE', 'claude'],
  ['BS_CODEX', 'codex'],
  ['BS_GIT_BASH', 'gitBash'],
  ['BS_OLLAMA_ENDPOINT', 'ollamaEndpoint'],
  ['BS_OLLAMA_MODEL', 'ollamaModel']
]

function samePath(a: string, b: string): boolean {
  const ra = resolve(a)
  const rb = resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function readValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim()
  return value ? value : undefined
}

function parseBool(raw: string | undefined): boolean | undefined {
  if (!raw) return undefined
  const normalized = raw.toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True when dev runs opt out of the setup values in `.env*` files and inherited default-profile settings. */
export function isCleanProfile(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseBool(readValue(env, 'BS_CLEAN_PROFILE')) === true
}

/** Resolves the primary checkout root when `dir` is a linked git worktree. */
export function resolveGitMainWorktree(dir: string): string | null {
  const dotGit = join(dir, '.git')
  try {
    if (!statSync(dotGit, { throwIfNoEntry: false })?.isFile()) return null
    const raw = readFileSync(dotGit, 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(raw)
    if (!match) return null
    const gitDir = resolve(dir, match[1].trim())
    const commonFile = join(gitDir, 'commondir')
    let commonGitDir: string
    if (statSync(commonFile, { throwIfNoEntry: false })?.isFile()) {
      const rel = readFileSync(commonFile, 'utf8').trim()
      if (!rel) return null
      commonGitDir = resolve(gitDir, rel)
    } else if (basename(dirname(gitDir)) === 'worktrees') {
      commonGitDir = dirname(dirname(gitDir))
    } else {
      return null
    }
    if (basename(commonGitDir) !== '.git') return null
    const mainRoot = dirname(commonGitDir)
    if (samePath(mainRoot, dir) || !existsSync(mainRoot)) return null
    return mainRoot
  } catch {
    return null
  }
}

/**
 * Loads local .env* files from `dir`, then from the primary checkout when `dir` is a linked worktree,
 * into `env` without overwriting keys already set in the shell or in a higher-priority file.
 * A clean profile takes only `BS_USER_DATA` from them, so it never falls back to the real profile.
 */
export function loadDevEnv(dir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = [resolve(dir)]
  const mainWorktree = resolveGitMainWorktree(dir)
  if (mainWorktree && !dirs.some((d) => samePath(d, mainWorktree))) dirs.push(mainWorktree)

  const loaded: string[] = []
  const values: NodeJS.ProcessEnv = {}
  for (const searchDir of dirs) {
    for (const name of DEV_ENV_FILES) {
      const file = join(searchDir, name)
      if (!existsSync(file)) continue
      const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
      const parsed = parseEnv(raw)
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== undefined && !(key in values)) values[key] = value
      }
      loaded.push(file)
    }
  }
  const clean = isCleanProfile({ ...values, ...env })
  for (const [key, value] of Object.entries(values)) {
    if (key in env || (clean && key !== 'BS_USER_DATA' && key !== 'BS_CLEAN_PROFILE')) continue
    env[key] = value
  }
  return loaded
}

/**
 * Default engine resources directory in unpackaged development: prefers a local repo build under
 * `out/runtime/engine/resources`, then falls back to an installed desktop app's resources unless
 * `BS_CLEAN_PROFILE=1` is set.
 */
export function devResourcesDir(appPath: string, env: NodeJS.ProcessEnv = process.env): string {
  const local = join(appPath, 'out/runtime/engine/resources')
  if (existsSync(local) || isCleanProfile(env)) return local
  const installed = env.LOCALAPPDATA
    ? join(env.LOCALAPPDATA, 'Programs', 'hytale-builder-studio', 'resources', 'engine')
    : ''
  return installed && existsSync(installed) ? installed : local
}

/**
 * Reads the default profile's `settings.json` as an initial base when an isolated dev profile
 * (`BS_USER_DATA`) has no settings yet, materializing implicit default folders so they keep
 * pointing at the installed profile's tools and cache instead of the empty test profile.
 */
export function readDevBaseSettings(
  defaultUserData: string,
  currentUserData: string,
  options: { env?: NodeJS.ProcessEnv } = {}
): Record<string, unknown> | null {
  const env = options.env ?? process.env
  if (isCleanProfile(env) || !defaultUserData || !currentUserData) return null
  if (samePath(defaultUserData, currentUserData)) return null

  const settingsFile = join(defaultUserData, 'settings.json')
  if (!existsSync(settingsFile)) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(settingsFile, 'utf8'))
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null

  const next: Record<string, unknown> = { ...parsed }
  // Installing a tool deletes older versions in runtimeHome, so installs stay in the isolated profile.
  if (typeof next.runtimeHome === 'string' && next.runtimeHome.trim() && !next.runtime)
    next.runtime = join(next.runtimeHome, 'current')
  next.runtimeHome = ''
  const implicitDirs: ReadonlyArray<readonly [key: string, subdir: string]> = [
    ['workspace', 'workspace'],
    ['prefabs', 'prefabs'],
    ['runtime', 'runtime/current'],
    ['cache', 'cache']
  ]
  for (const [key, subdir] of implicitDirs) {
    if (typeof next[key] === 'string' && next[key].trim()) continue
    const candidate = join(defaultUserData, subdir)
    if (existsSync(candidate)) next[key] = candidate
  }

  return next
}

/**
 * Applies non-empty `BS_*` development environment variables onto raw settings before Zod parsing.
 * Invalid values are ignored so a typo in `.env` never blocks startup.
 */
export function applyDevEnvSettings(
  base: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base }
  const prevWorkspace = typeof base.workspace === 'string' ? base.workspace.trim() : ''
  const prevAssets = typeof base.assets === 'string' ? base.assets.trim() : ''

  for (const [envKey, settingKey] of STRING_SETTINGS) {
    const value = readValue(env, envKey)
    if (value !== undefined) next[settingKey] = value
  }

  const nextWorkspace = readValue(env, 'BS_WORKSPACE')
  if (nextWorkspace !== undefined && (!prevWorkspace || !samePath(prevWorkspace, nextWorkspace))) {
    // Switching workspace via env should not inherit assets or approval rules tied to the old workspace.
    if (
      readValue(env, 'BS_ASSETS') === undefined &&
      prevWorkspace &&
      prevAssets &&
      isInside(prevWorkspace, prevAssets)
    ) {
      next.assets = ''
    }
    next.agentAllow = {}
  }

  const patchlineRaw = readValue(env, 'BS_PATCHLINE')
  if (patchlineRaw !== undefined) {
    const parsed = HytalePatchlineSchema.safeParse(patchlineRaw)
    if (parsed.success) next.patchline = parsed.data
  }

  const exportModeRaw = readValue(env, 'BS_EXPORT_MODE')
  if (exportModeRaw !== undefined) {
    const parsed = HytaleExportModeSchema.safeParse(exportModeRaw)
    if (parsed.success) next.exportMode = parsed.data
  }

  const extraPacksRaw = readValue(env, 'BS_EXTRA_PACKS')
  if (extraPacksRaw !== undefined) {
    try {
      const parsed = JSON.parse(extraPacksRaw)
      if (Array.isArray(parsed) && parsed.every((p) => typeof p === 'string')) {
        next.extraPacks = parsed.map((p) => p.trim()).filter(Boolean)
      }
    } catch {
      const parts = extraPacksRaw
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean)
      if (parts.length) next.extraPacks = parts
    }
  }

  const providerRaw = readValue(env, 'BS_PROVIDER')
  if (providerRaw !== undefined) {
    const parsed = ProviderSchema.safeParse(providerRaw)
    if (parsed.success) next.provider = parsed.data
  }

  const capRaw = readValue(env, 'BS_VARIANT_CAP')
  if (capRaw !== undefined) {
    const parsed = SettingsSchema.shape.variantCap.safeParse(Number(capRaw))
    if (parsed.success) next.variantCap = parsed.data
  }

  const completed = parseBool(readValue(env, 'BS_SETUP_COMPLETED'))
  const stepRaw = readValue(env, 'BS_SETUP_STEP')
  const step =
    stepRaw !== undefined && (SETUP_STEPS as readonly string[]).includes(stepRaw)
      ? stepRaw
      : undefined
  if (completed !== undefined || step !== undefined) {
    const existingSetup = isRecord(next.setup) ? next.setup : { step: 'welcome', completed: false }
    next.setup = {
      ...existingSetup,
      ...(completed !== undefined ? { completed } : {}),
      ...(step !== undefined
        ? { step }
        : completed !== undefined
          ? { step: completed ? 'verify' : 'welcome' }
          : {})
    }
  }

  const themeRaw = readValue(env, 'BS_THEME')
  const theme =
    themeRaw === 'dark' || themeRaw === 'light' || themeRaw === 'system' ? themeRaw : undefined
  const scaleRaw = readValue(env, 'BS_SCALE')
  const scaleNum = scaleRaw !== undefined ? Number(scaleRaw) : NaN
  const scale =
    Number.isFinite(scaleNum) && scaleNum >= UI_SCALES[0] && scaleNum <= UI_SCALES.at(-1)!
      ? scaleNum
      : undefined
  if (theme !== undefined || scale !== undefined) {
    const existingAppearance = isRecord(next.appearance)
      ? next.appearance
      : { theme: 'dark', scale: 1 }
    next.appearance = {
      ...existingAppearance,
      ...(theme !== undefined ? { theme } : {}),
      ...(scale !== undefined ? { scale } : {})
    }
  }

  return next
}
