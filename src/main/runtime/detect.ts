// What each empty settings path field resolves to on this machine. File checks only; nothing is started.
import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from 'fs'
import { homedir } from 'os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'path'
import type {
  Detected,
  HytaleInstallation,
  HytaleModPackTarget,
  HytalePatchline,
  HytaleWorldTarget,
  Settings
} from '@shared/api'
import { DEFAULT_HYTALE_PATCHLINE, HYTALE_PATCHLINES, isHytalePatchline } from '@shared/hytale'
import { installedGit } from './runtime'
import { readZipEntry } from './zip-reader'

const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name)
const usable = (p: string | undefined | false): p is string => !!p && isAbsolute(p) && existsSync(p)
const pathDirs = (): string[] =>
  (process.env.PATH ?? '').split(delimiter).map((d) => d.replace(/^"|"$/g, ''))

const packages: Record<string, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex'
}

/** The package folder an npm (`%dp0%\…`) or pnpm (`%~dp0\…`) .cmd shim launches. */
export function shimPackage(shim: string, pkg: string): string | null {
  const marker = `node_modules\\${pkg.replace('/', '\\')}`
  let text: string
  try {
    text = readFileSync(shim, 'utf8')
  } catch {
    return null
  }
  for (const [, target] of text.matchAll(/"%~?dp0%?\\([^"]+)"/g)) {
    const at = target.indexOf(marker)
    if (at >= 0) return join(dirname(shim), target.slice(0, at + marker.length))
  }
  return null
}

/** PATH entries first (what a terminal runs), then the npm shim a PATH entry holds. */
// WinGet can create a .cmd shim instead of a native link. Resolve only known package binaries.
function wingetBinary(name: string): string | undefined {
  const local = process.env.LOCALAPPDATA
  if (!local) return
  const id =
    name === 'agy'
      ? 'Google.AntigravityCLI'
      : name === 'claude'
        ? 'Anthropic.ClaudeCode'
        : 'OpenAI.Codex'
  const dir = join(
    local,
    'Microsoft',
    'WinGet',
    'Packages',
    id + '_Microsoft.Winget.Source_8wekyb3d8bbwe'
  )
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const names = [exe(name)]
  if (name === 'codex') names.push(exe('codex-' + arch + '-pc-windows-msvc'))
  if (name === 'agy') names.push(exe('cli_windows_' + (process.arch === 'arm64' ? 'arm64' : 'x64')))
  return names.map((file) => join(dir, file)).find(usable)
}
function cliDirs(name: string): string[] {
  const local = process.env.LOCALAPPDATA
  return [
    ...pathDirs(),
    ...(local
      ? [
          join(local, 'Microsoft', 'WinGet', 'Links'),
          ...(name === 'codex' ? [join(local, 'Programs', 'OpenAI', 'Codex', 'bin')] : [])
        ]
      : [])
  ]
}

export function findAntigravity(): string | null {
  const local = process.env.LOCALAPPDATA
  return (
    [
      ...cliDirs('agy').map((dir) => join(dir, exe('agy'))),
      local && join(local, 'agy', 'bin', exe('agy')),
      join(homedir(), '.local', 'bin', exe('agy')),
      wingetBinary('agy')
    ].find(usable) ?? null
  )
}

function onPath(name: string, fromPackage: (pkg: string) => string | undefined): string | null {
  for (const dir of cliDirs(name)) {
    const file = join(dir, exe(name))
    if (usable(file)) return file
    const shim = join(dir, `${name}.cmd`)
    const pkg = isAbsolute(shim) && existsSync(shim) && shimPackage(shim, packages[name])
    const found = pkg && fromPackage(pkg)
    if (found) return found
  }
  return wingetBinary(name) ?? null
}
const npmPackage = (name: string): string =>
  join(process.env.APPDATA ?? '', 'npm', 'node_modules', packages[name])

/** claude-code's bin/claude.exe is a 500-byte placeholder until its postinstall copies the native binary in. */
const npmClaude = (pkg: string): string | undefined =>
  [
    join(pkg, 'bin', exe('claude')),
    join(
      pkg,
      'node_modules',
      '@anthropic-ai',
      `claude-code-${process.platform}-${process.arch}`,
      exe('claude')
    )
  ].find((p) => usable(p) && statSync(p).size > 1_000_000)

/** Claude Code's native executable; npm .cmd shims resolve to the binary the SDK can spawn without a shell. */
export function findClaude(): string | null {
  const local = process.env.LOCALAPPDATA
  return (
    onPath('claude', npmClaude) ??
    [
      join(homedir(), '.local', 'bin', exe('claude')),
      npmClaude(npmPackage('claude')),
      local && join(local, 'Programs', 'claude', exe('claude'))
    ].find(usable) ??
    null
  )
}

/** The codex.exe the npm package vendors through its per-platform optional dependency. */
const npmCodex = (pkg: string): string | undefined => {
  const triple = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
  const platform = join('@openai', `codex-${process.platform}-${process.arch}`, 'vendor', triple)
  return [
    join(pkg, 'node_modules', platform, 'bin', exe('codex')),
    join(dirname(dirname(pkg)), platform, 'bin', exe('codex')), // hoisted next to @openai/codex
    join(pkg, 'vendor', triple, 'codex', exe('codex')) // older packages vendored it directly
  ].find(usable)
}

/** The Codex desktop installer keeps versions in hash-named folders; some hold only helpers like rg.exe. */
function installedCodex(): string | undefined {
  const local = process.env.LOCALAPPDATA
  if (!local) return undefined
  const bin = join(local, 'OpenAI', 'Codex', 'bin')
  let dirs: string[]
  try {
    dirs = readdirSync(bin)
  } catch {
    return undefined
  }
  return dirs
    .map((d) => join(bin, d, exe('codex')))
    .filter(usable)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}

export function findCodex(): string | null {
  return onPath('codex', npmCodex) ?? npmCodex(npmPackage('codex')) ?? installedCodex() ?? null
}

/** Git for Windows' bash.exe. MinGit is deliberately not treated as Git Bash. */
export function findGitBash(managedGit = ''): string | null {
  if (process.platform !== 'win32') return null
  const git = installedGit(managedGit)
  return (
    [
      process.env.CLAUDE_CODE_GIT_BASH_PATH,
      git && join(dirname(git), '../bin/bash.exe'),
      process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git/bin/bash.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs/Git/bin/bash.exe')
    ].find(usable) ?? null
  )
}

export interface PatchlineConfig {
  patchline?: HytalePatchline
  userData?: string
}

/** Reads `hytale_home` from `~/.gradle/gradle.properties`, matching `tools/hytale_pack.py`. */
export function readGradleHytaleHome(home = homedir()): string | null {
  const props = join(home, '.gradle', 'gradle.properties')
  let text: string
  try {
    text = readFileSync(props, 'utf8')
  } catch {
    return null
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const m = /^hytale_home\s*[=:]\s*(.+)$/.exec(line)
    if (!m) continue
    const unescaped = m[1].trim().replace(/\\\\/g, '\\').replace(/\\:/g, ':')
    const expanded = unescaped.startsWith('~/') ? join(home, unescaped.slice(2)) : unescaped
    if (existsSync(expanded)) {
      try {
        if (statSync(expanded).isDirectory()) return resolve(expanded)
      } catch {
        // ignore unreadable candidate
      }
    }
  }
  return null
}

function looksLikeHytaleHome(dir: string): boolean {
  try {
    if (!statSync(dir).isDirectory()) return false
  } catch {
    return false
  }
  return existsSync(join(dir, 'install')) || existsSync(join(dir, 'patchline.json'))
}

/** Auto-discovers the local Hytale installation root (`install/` or `patchline.json`). */
export function findHytaleHome(
  explicit = '',
  env: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string | null {
  const candidates = [
    explicit.trim(),
    env.HYB_HYTALE_HOME?.trim() ?? '',
    readGradleHytaleHome(home) ?? '',
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Hytale') : '',
    env.APPDATA ? join(env.APPDATA, 'Hytale') : '',
    'D:/Games/Hytale',
    'C:/Games/Hytale',
    join(home, 'Hytale')
  ].filter(Boolean)

  const seen = new Set<string>()
  for (const cand of candidates) {
    const full = resolve(cand)
    const key = full.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (looksLikeHytaleHome(full)) return full
  }
  return null
}

/** Reads `<hytaleHome>/patchline.json` (e.g. `{ "patchline": "release", "user_data": "D:\\Games\\Hytale\\UserData" }`). */
export function readPatchlineConfig(hytaleHome: string | null): PatchlineConfig {
  if (!hytaleHome) return {}
  try {
    const raw = JSON.parse(readFileSync(join(hytaleHome, 'patchline.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const pl = typeof raw.patchline === 'string' ? raw.patchline.trim() : ''
    const userData = typeof raw.user_data === 'string' ? raw.user_data.trim() : ''
    return {
      patchline: isHytalePatchline(pl) ? pl : undefined,
      userData: userData || undefined
    }
  } catch {
    return {}
  }
}

export function detectPatchline(hytaleHome: string | null): HytalePatchline {
  return readPatchlineConfig(hytaleHome).patchline ?? DEFAULT_HYTALE_PATCHLINE
}

function readAssetsVersion(assetsZip: string): string | null {
  const versionFile = join(dirname(assetsZip), 'version.txt')
  try {
    const text = readFileSync(versionFile, 'utf8').trim()
    if (text) return text
  } catch {
    // fall back to Assets.zip manifest.json
  }
  try {
    const raw = readZipEntry(assetsZip, 'manifest.json')
    if (raw) {
      const mf = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      const ver = mf.Version ?? mf.version
      if (typeof ver === 'string' && ver.trim()) return ver.trim()
    }
  } catch {
    // manifest may not carry a Version field (vanilla Assets.zip only has Group/Name)
  }
  return null
}

export function assetsZipPath(hytaleHome: string, patchline: HytalePatchline): string {
  return join(hytaleHome, 'install', patchline, 'package', 'game', 'latest', 'Assets.zip')
}

/** Finds `Assets.zip` from an explicit override or `<hytaleHome>/install/<patchline>/package/game/latest/Assets.zip`. */
export function findAssetsZip(
  hytaleHome: string | null,
  patchline?: HytalePatchline,
  explicitAssetsZip = ''
): string | null {
  const direct = explicitAssetsZip.trim()
  if (direct && existsSync(direct)) {
    try {
      if (statSync(direct).isFile()) return resolve(direct)
    } catch {
      // fall through
    }
  }
  if (!hytaleHome) return null
  const primary = patchline ?? detectPatchline(hytaleHome)
  const candidates: HytalePatchline[] = patchline
    ? [primary]
    : [primary, ...HYTALE_PATCHLINES.filter((p) => p !== primary)]
  for (const pl of candidates) {
    const cand = assetsZipPath(hytaleHome, pl)
    if (existsSync(cand)) return cand
  }
  return null
}

/** Lists installed Hytale patchlines (`release`, `pre-release`) whose `Assets.zip` exists on disk. */
export function hytaleInstallations(hytaleHome = findHytaleHome()): HytaleInstallation[] {
  if (!hytaleHome) return []
  const out: HytaleInstallation[] = []
  for (const patchline of HYTALE_PATCHLINES) {
    const assetsZip = assetsZipPath(hytaleHome, patchline)
    if (existsSync(assetsZip)) {
      out.push({ patchline, assetsZip, version: readAssetsVersion(assetsZip) })
    }
  }
  return out
}

function existingDirs(candidates: (string | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const cand of candidates) {
    if (!cand) continue
    const full = resolve(cand)
    const key = full.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    try {
      if (statSync(full).isDirectory()) out.push(full)
    } catch {
      // missing or unreadable
    }
  }
  return out
}

/** Hytale `Saves/` roots in priority order: custom override, `patchline.json` user_data, `UserData/Saves`, `data/<patchline>/Saves`. */
export function hytaleSavesDirs(
  hytaleHome: string | null,
  patchline: HytalePatchline = DEFAULT_HYTALE_PATCHLINE,
  customSaves = ''
): string[] {
  const cfg = readPatchlineConfig(hytaleHome)
  const otherPatchlines = HYTALE_PATCHLINES.filter((p) => p !== patchline)
  return existingDirs([
    customSaves.trim() || undefined,
    cfg.userData ? join(cfg.userData, 'Saves') : undefined,
    hytaleHome ? join(hytaleHome, 'UserData', 'Saves') : undefined,
    hytaleHome ? join(hytaleHome, 'data', patchline, 'Saves') : undefined,
    ...otherPatchlines.map((p) => (hytaleHome ? join(hytaleHome, 'data', p, 'Saves') : undefined))
  ])
}

export function isHytaleWorldDir(dir: string): boolean {
  return existsSync(join(dir, 'config.json')) || existsSync(join(dir, 'universe'))
}

function patchlineForDir(
  dir: string,
  activePatchline: HytalePatchline
): HytalePatchline | 'custom' {
  const lower = dir.replace(/\\/g, '/').toLowerCase()
  if (lower.includes('/data/pre-release/')) return 'pre-release'
  if (lower.includes('/data/release/')) return 'release'
  if (lower.includes('/userdata/')) return activePatchline
  return 'custom'
}

/** Lists local Hytale world save folders across all detected `Saves/` directories. */
export function listHytaleWorlds(
  hytaleHome: string | null,
  patchline: HytalePatchline = DEFAULT_HYTALE_PATCHLINE,
  customSaves = ''
): HytaleWorldTarget[] {
  const active = readPatchlineConfig(hytaleHome).patchline ?? patchline
  const dirs = hytaleSavesDirs(hytaleHome, patchline, customSaves)
  const seen = new Set<string>()
  const out: HytaleWorldTarget[] = []
  for (const root of dirs) {
    const sourcePatchline = patchlineForDir(root, active)
    let entries: Dirent[]
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const worldPath = join(root, entry.name)
      const key = worldPath.toLowerCase()
      if (seen.has(key) || !isHytaleWorldDir(worldPath)) continue
      seen.add(key)
      out.push({ name: entry.name, path: worldPath, patchline: sourcePatchline })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Hytale `Mods/` roots in priority order: custom override, `patchline.json` user_data, `UserData/Mods`, `data/<patchline>/Mods`. */
export function hytaleModsDirs(
  hytaleHome: string | null,
  patchline: HytalePatchline = DEFAULT_HYTALE_PATCHLINE,
  customModsDir = ''
): string[] {
  const cfg = readPatchlineConfig(hytaleHome)
  const otherPatchlines = HYTALE_PATCHLINES.filter((p) => p !== patchline)
  return existingDirs([
    customModsDir.trim() || undefined,
    cfg.userData ? join(cfg.userData, 'Mods') : undefined,
    hytaleHome ? join(hytaleHome, 'UserData', 'Mods') : undefined,
    hytaleHome ? join(hytaleHome, 'data', patchline, 'Mods') : undefined,
    ...otherPatchlines.map((p) => (hytaleHome ? join(hytaleHome, 'data', p, 'Mods') : undefined))
  ])
}

/** Lists existing custom Asset Pack folders inside detected Hytale `Mods/` directories. */
export function listHytaleModPacks(
  hytaleHome: string | null,
  patchline: HytalePatchline = DEFAULT_HYTALE_PATCHLINE,
  customModsDir = ''
): HytaleModPackTarget[] {
  const dirs = hytaleModsDirs(hytaleHome, patchline, customModsDir)
  const seen = new Set<string>()
  const out: HytaleModPackTarget[] = []
  for (const modsDir of dirs) {
    let entries: Dirent[]
    try {
      entries = readdirSync(modsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const full = join(modsDir, entry.name)
      const key = full.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        name: entry.name,
        path: full,
        hasManifest: existsSync(join(full, 'manifest.json')),
        modsDir
      })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** `resolve` fills defaults the way the app does; only fields the user left empty are detected. */
export function detected(s: Settings, resolveSettings: (s: Settings) => Settings): Detected {
  const r = resolveSettings({
    ...s,
    python: '',
    runtimeHome: '',
    cache: '',
    assets: '',
    prefabs: ''
  })
  const hytaleHome = findHytaleHome(s.hytaleHome)
  const patchline = detectPatchline(hytaleHome)
  const assetsZip = findAssetsZip(hytaleHome, s.patchline || patchline, s.assetsZip)
  const saves = hytaleSavesDirs(hytaleHome, s.patchline || patchline, s.saves)[0] ?? null
  const mods = hytaleModsDirs(hytaleHome, s.patchline || patchline, s.exportModsDir)[0] ?? null
  return {
    claude: findClaude(),
    codex: findCodex(),
    gitBash: findGitBash(s.git),
    hytaleHome,
    patchline,
    assetsZip,
    saves,
    mods,
    prefabs: r.prefabs || null,
    python: usable(r.python) ? r.python : null,
    runtimeHome: r.runtimeHome,
    cache: r.cache,
    assets: r.assets || null
  }
}
