import { createHash } from 'crypto'
import { statSync } from 'fs'
import { delimiter, dirname, join, resolve } from 'path'
import { isValidAssetPackName, type HytaleExportDestination, type Settings } from '@shared/api'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { findCachedPack } from '../runtime/blocks'
import { under } from '../workspace/paths'

export function fileRevision(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false })
  return createHash('sha256')
    .update(JSON.stringify([path, stat?.size, stat?.mtimeMs]))
    .digest('hex')
    .slice(0, 16)
}

export interface LocationDefaults {
  workspace?: string
  prefabs?: string
  hytaleHome?: string
  assetsZip?: string
  modsDir?: string
  resources: string
  runtime: string
  cache: string
  claude: string
}

/** Resolves the configured default export destination from `Settings`. */
export function configuredExportDestination(s: Settings): HytaleExportDestination | null {
  if (s.exportMode === 'world') {
    const worldPath = s.exportWorld.trim()
    return worldPath ? { mode: 'world', worldPath } : null
  }
  if (s.exportMode === 'asset-pack') {
    const modsDir = s.exportModsDir.trim()
    const packName = s.exportAssetPack.trim()
    return modsDir && isValidAssetPackName(packName) && under(modsDir, packName)
      ? { mode: 'asset-pack', modsDir, packName }
      : null
  }
  const dir = s.prefabs.trim()
  return dir ? { mode: 'folder', dir } : null
}

/** Effective target directory passed to `HYB_PREFABS` (and `HYB_SCHEMATICS` fallback). */
export function resolveActiveExportDir(s: Settings): string {
  if (s.exportMode === 'world' && s.exportWorld.trim()) {
    return join(s.exportWorld.trim(), 'prefabs')
  }
  if (s.exportMode === 'asset-pack' && s.exportModsDir.trim() && s.exportAssetPack.trim()) {
    const modsDir = s.exportModsDir.trim()
    const packName = s.exportAssetPack.trim()
    const packRoot = isValidAssetPackName(packName) ? under(modsDir, packName) : null
    if (!packRoot) return ''
    return join(packRoot, 'Server', 'Prefabs')
  }
  return s.prefabs
}

export function resolveLocations(s: Settings, defaults: LocationDefaults): Settings {
  const workspace =
    s.workspace || defaults.workspace ? resolve(s.workspace || defaults.workspace!) : ''
  const runtime = resolve(
    s.runtime || (s.runtimeHome ? join(s.runtimeHome, 'current') : defaults.runtime)
  )
  const cache = resolve(s.cache || defaults.cache)
  const patchline = s.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const hytaleHome = s.hytaleHome
    ? resolve(workspace || '.', s.hytaleHome)
    : defaults.hytaleHome || ''
  const assetsZip = s.assetsZip ? resolve(workspace || '.', s.assetsZip) : defaults.assetsZip || ''
  const extraPacks = (s.extraPacks ?? [])
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => resolve(workspace || '.', p))
  const explicitPack = s.pack ? resolve(workspace || '.', s.pack) : ''
  const cachedPack = explicitPack || findCachedPack(cache, patchline) || ''
  const prefabs = s.prefabs ? resolve(workspace || '.', s.prefabs) : defaults.prefabs || ''
  const exportModsDir = s.exportModsDir
    ? resolve(workspace || '.', s.exportModsDir)
    : defaults.modsDir || ''
  const exportWorld = s.exportWorld ? resolve(workspace || '.', s.exportWorld) : ''

  return {
    ...s,
    workspace,
    resources: resolve(s.resources || defaults.resources),
    runtime,
    runtimeHome: resolve(s.runtimeHome || dirname(defaults.runtime)),
    cache,
    assets: s.assets
      ? resolve(workspace || '.', s.assets)
      : workspace
        ? join(workspace, 'assets')
        : '',
    python: s.python
      ? /[\\/]/.test(s.python)
        ? resolve(workspace || '.', s.python)
        : s.python
      : join(runtime, 'python.exe'),
    hytaleHome,
    patchline,
    assetsZip,
    extraPacks,
    pack: cachedPack,
    saves: s.saves ? resolve(workspace || '.', s.saves) : '',
    exportWorld,
    exportModsDir,
    prefabs,
    claude: s.claude || defaults.claude
  }
}

/** One environment for jobs, bridge and agent-launched commands. Never inherit a checkout's PYTHONPATH. */
export function runtimeEnv(s: Settings): NodeJS.ProcessEnv {
  const prefabsDir = resolveActiveExportDir(s)
  return {
    ...process.env,
    PYTHONHOME: '',
    PYTHONNOUSERSITE: '1',
    PATH: s.git
      ? [process.env.PATH, join(s.git, '..')].filter(Boolean).join(delimiter)
      : process.env.PATH,
    PLAYWRIGHT_BROWSERS_PATH: s.browser || join(s.cache, 'browsers'),
    PYTHONPATH: s.workspace,
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONDONTWRITEBYTECODE: '1',
    HYB_EVENTS: '1',
    HYB_WORKSPACE: s.workspace,
    HYB_RESOURCES: s.resources,
    HYB_RUNTIME: s.runtime,
    HYB_CACHE: s.cache,
    HYB_ASSETS: s.assets,
    HYB_HYTALE_HOME: s.hytaleHome,
    HYB_PATCHLINE: s.patchline,
    HYB_EXTRA_PACKS: s.extraPacks.length ? JSON.stringify(s.extraPacks) : '',
    HYB_PACK: s.pack,
    HYB_PYTHON: s.python,
    HYB_PREFABS: prefabsDir,
    HYB_SCHEMATICS: prefabsDir
  }
}
