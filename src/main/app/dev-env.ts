// Development-only .env loader and settings overrides; never active in packaged builds.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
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
export const DEV_ENV_FILES = [
  '.env.development.local',
  '.env.development',
  '.env.local',
  '.env'
] as const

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
  ['BS_SCHEMATICS', 'prefabs'],
  ['BS_EXPORT_WORLD', 'exportWorld'],
  ['BS_EXPORT_ASSET_PACK', 'exportAssetPack'],
  ['BS_EXPORT_MODS_DIR', 'exportModsDir'],
  ['BS_CLAUDE', 'claude'],
  ['BS_CODEX', 'codex'],
  ['BS_GIT_BASH', 'gitBash'],
  ['BS_OLLAMA_ENDPOINT', 'ollamaEndpoint'],
  ['BS_OLLAMA_MODEL', 'ollamaModel']
]

/**
 * Loads local .env* files from `dir` into `env` without overwriting keys already set in the shell
 * or in a higher-priority file.
 */
export function loadDevEnv(dir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = []
  for (const name of DEV_ENV_FILES) {
    const file = join(dir, name)
    if (!existsSync(file)) continue
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const parsed = parseEnv(raw)
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== undefined && !(key in env)) env[key] = value
    }
    loaded.push(file)
  }
  return loaded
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

/**
 * Applies non-empty `BS_*` development environment variables onto raw settings before Zod parsing.
 * Invalid values are ignored so a typo in `.env` never blocks startup.
 */
export function applyDevEnvSettings(
  base: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base }

  for (const [envKey, settingKey] of STRING_SETTINGS) {
    const value = readValue(env, envKey)
    if (value !== undefined) next[settingKey] = value
  }
  // BS_PREFABS takes precedence over legacy BS_SCHEMATICS when both are present
  const prefabs = readValue(env, 'BS_PREFABS')
  if (prefabs !== undefined) next.prefabs = prefabs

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
