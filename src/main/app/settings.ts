// App settings and resolved locations; the workspace contains user data only.
import { app } from 'electron'
import { existsSync, readFileSync, renameSync } from 'fs'
import { join } from 'path'
import {
  DEFAULT_LINTER_SETTINGS,
  SettingsSchema,
  type HytalePatchline,
  type PathCheck,
  type Settings
} from '@shared/api'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { applyDevEnvSettings, devResourcesDir, readDevBaseSettings } from './dev-env'
import { resolveLocations, runtimeEnv } from './locations'
import { writeAtomic } from '../workspace/paths'
import { projectPatchline } from '../workspace/projects'
import { findAssetsZip, findClaude, findHytaleHome, hytaleModsDirs } from '../runtime/detect'

const file = (): string => join(app.getPath('userData'), 'settings.json')

const EMPTY: Settings = {
  version: 2,
  workspace: '',
  setup: { step: 'welcome', completed: false },
  saves: '',
  resources: '',
  runtime: '',
  runtimeHome: '',
  previousRuntime: '',
  browser: '',
  git: '',
  cache: '',
  assets: '',
  importSource: '',
  python: '',
  hytaleHome: '',
  patchline: DEFAULT_HYTALE_PATCHLINE,
  assetsZip: '',
  extraPacks: [],
  pack: '',
  exportMode: 'folder',
  exportWorld: '',
  exportAssetPack: '',
  exportModsDir: '',
  prefabs: '',
  claude: '',
  provider: 'claude',
  codex: '',
  gitBash: '',
  ollamaEndpoint: 'http://127.0.0.1:11434',
  ollamaModel: '',
  agentAllow: {},
  variantCap: 3,
  appearance: { theme: 'dark', scale: 1 },
  linter: DEFAULT_LINTER_SETTINGS,
  shortcuts: {}
}
let current: Settings | undefined
let devBaseUserData = ''

/** Development-only default userData captured before `BS_USER_DATA` redirects it. */
export function setDevBaseUserData(dir: string): void {
  devBaseUserData = dir
}

function backupCorruptSettings(settingsPath: string): void {
  try {
    const bak = `${settingsPath}.corrupt-${Date.now()}.bak`
    renameSync(settingsPath, bak)
    console.error(`Corrupt settings.json backed up to ${bak}; using defaults`)
  } catch {
    // ignore backup failure and still recover with defaults
  }
}

export function getSettings(): Settings {
  if (!current) {
    const settingsPath = file()
    let raw: Record<string, unknown> = { ...EMPTY }
    try {
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = { ...EMPTY, ...(parsed as Record<string, unknown>) }
      } else {
        backupCorruptSettings(settingsPath)
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (e instanceof SyntaxError) backupCorruptSettings(settingsPath)
        else throw e
      } else if (!app.isPackaged && devBaseUserData) {
        raw = { ...EMPTY, ...readDevBaseSettings(devBaseUserData, app.getPath('userData')) }
      }
    }
    if (!app.isPackaged) raw = applyDevEnvSettings(raw)
    // Older or hand-edited files keep every valid field; invalid ones use defaults in memory only.
    const r = SettingsSchema.safeParse(raw)
    if (r.success) {
      current = r.data
    } else {
      const cleaned = {
        ...raw,
        ...Object.fromEntries(
          r.error.issues
            .filter((i) => i.path.length > 0)
            .map((i) => [i.path[0], EMPTY[i.path[0] as keyof Settings]])
        )
      }
      const retry = SettingsSchema.safeParse(cleaned)
      current = retry.success ? retry.data : SettingsSchema.parse(EMPTY)
    }
  }
  return current
}

export function setSettings(s: Settings): Settings {
  const next = SettingsSchema.parse(s)
  writeAtomic(file(), JSON.stringify(next, null, 2))
  return (current = next)
}

// shortcut: a PATH scan costs ~4 ms and resolved() runs on every IPC call, so the result lives 5 s; a new install shows up within that.
let claude = { at: 0, path: '' }
export function resetClaudeDetection(): void {
  claude.at = 0
}
const detectedClaude = (): string => {
  if (Date.now() - claude.at > 5000) claude = { at: Date.now(), path: findClaude() ?? '' }
  return claude.path
}

let hytaleHomeCache = { at: 0, key: '', path: '' }
const detectedHytaleHome = (explicit = ''): string => {
  if (explicit) return explicit
  if (Date.now() - hytaleHomeCache.at > 5000 || hytaleHomeCache.key !== explicit) {
    hytaleHomeCache = { at: Date.now(), key: explicit, path: findHytaleHome() ?? '' }
  }
  return hytaleHomeCache.path
}

const assetsZipCache = new Map<string, { at: number; path: string }>()
const detectedAssetsZip = (home: string, patchline: HytalePatchline): string => {
  const key = `${home}|${patchline}`
  let hit = assetsZipCache.get(key)
  if (!hit || Date.now() - hit.at > 5000) {
    hit = { at: Date.now(), path: findAssetsZip(home || null, patchline) ?? '' }
    assetsZipCache.set(key, hit)
  }
  return hit.path
}

const modsDirCache = new Map<string, { at: number; path: string }>()
const detectedModsDir = (home: string, patchline: HytalePatchline): string => {
  const key = `${home}|${patchline}`
  let hit = modsDirCache.get(key)
  if (!hit || Date.now() - hit.at > 5000) {
    hit = { at: Date.now(), path: hytaleModsDirs(home || null, patchline)[0] ?? '' }
    modsDirCache.set(key, hit)
  }
  return hit.path
}

/** Fast cache-directory lookup without probing Hytale or Claude paths (used on hot world:// tile fetches). */
export function cacheDir(): string {
  return getSettings().cache || join(app.getPath('userData'), 'cache')
}

/** Installed resources are outside ASAR so Python and the local screenshot server can read them. */
export function resolved(s = getSettings(), patchline: HytalePatchline = s.patchline): Settings {
  const home = detectedHytaleHome(s.hytaleHome)
  return resolveLocations(
    { ...s, patchline },
    {
      workspace: join(app.getPath('userData'), 'workspace'),
      prefabs: join(app.getPath('userData'), 'prefabs'),
      hytaleHome: home,
      assetsZip: s.assetsZip ? '' : detectedAssetsZip(home, patchline),
      modsDir: s.exportModsDir ? '' : detectedModsDir(home, patchline),
      resources: app.isPackaged
        ? join(process.resourcesPath, 'engine')
        : process.env['VITEST']
          ? join(app.getAppPath(), 'out/runtime/engine/resources')
          : devResourcesDir(app.getAppPath()),
      runtime: join(app.getPath('userData'), 'runtime', 'current'),
      cache: join(app.getPath('userData'), 'cache'),
      claude: s.claude ? '' : detectedClaude()
    }
  )
}

export function checkPaths(): PathCheck[] {
  const r = resolved()
  return (
    [
      'workspace',
      'resources',
      'runtime',
      'runtimeHome',
      'cache',
      'assets',
      'python',
      'hytaleHome',
      'assetsZip',
      'prefabs',
      'saves',
      'exportWorld',
      'exportModsDir',
      'claude',
      'pack'
    ] as const
  ).map((name) => ({ name, path: r[name], ok: !!r[name] && existsSync(r[name]) }))
}

export function pythonEnv(s = resolved()): NodeJS.ProcessEnv {
  return runtimeEnv(s)
}

export function projectSettings(name: string): Settings {
  return resolved(getSettings(), projectPatchline(resolved().workspace, name))
}
