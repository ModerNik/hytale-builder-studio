import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SettingsSchema } from '@shared/api'
import {
  detected,
  findAssetsZip,
  findAntigravity,
  findClaude,
  findCodex,
  findHytaleHome,
  hytaleInstallations,
  listHytaleModPacks,
  listHytaleWorlds,
  readGradleHytaleHome,
  readPatchlineConfig,
  shimPackage
} from './detect'
import { resolveLocations } from '../app/locations'

let root = ''
const file = (p: string, size = 0): string => {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, Buffer.alloc(size))
  return p
}
const npmShim = (target: string): string =>
  `@ECHO off\r\nGOTO start\r\n:start\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`
const pnpmShim = (target: string): string =>
  `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n)\r\n`
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name)
const platform = `${process.platform}-${process.arch}`
const triple = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'studio detect '))
  for (const [key, dir] of [
    ['PATH', 'path'],
    ['APPDATA', 'roaming'],
    ['LOCALAPPDATA', 'local'],
    ['USERPROFILE', 'home'],
    ['HOME', 'home'],
    ['ProgramFiles', 'programs'],
    ['CLAUDE_CODE_GIT_BASH_PATH', ''],
    ['HYB_HYTALE_HOME', '']
  ])
    vi.stubEnv(key, dir && join(root, dir))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('finds the package an npm or pnpm shim launches', () => {
  const npm = file(join(root, 'npm', 'claude.cmd'))
  writeFileSync(npm, npmShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'))
  expect(shimPackage(npm, '@anthropic-ai/claude-code')).toBe(
    join(root, 'npm', 'node_modules', '@anthropic-ai', 'claude-code')
  )
  const pnpm = file(join(root, 'pnpm', 'codex.CMD'))
  writeFileSync(pnpm, pnpmShim('global\\5\\node_modules\\@openai\\codex\\bin\\codex.js'))
  expect(shimPackage(pnpm, '@openai/codex')).toBe(
    join(root, 'pnpm', 'global', '5', 'node_modules', '@openai', 'codex')
  )
  expect(shimPackage(pnpm, '@anthropic-ai/claude-code')).toBeNull()
})

it('resolves an npm claude.cmd on PATH to the native binary, skipping the install placeholder', () => {
  const prefix = join(root, 'path')
  writeFileSync(
    file(join(prefix, 'claude.cmd')),
    npmShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe')
  )
  const pkg = join(prefix, 'node_modules', '@anthropic-ai', 'claude-code')
  file(join(pkg, 'bin', exe('claude')), 500)
  const native = file(
    join(pkg, 'node_modules', '@anthropic-ai', `claude-code-${platform}`, exe('claude')),
    1_000_001
  )
  expect(findClaude()).toBe(native)
})

it('falls back to the native installer location instead of a guessed path', () => {
  expect(findClaude()).toBeNull()
  const installed = file(join(root, 'home', '.local', 'bin', exe('claude')))
  expect(findClaude()).toBe(installed)
})

it('finds Codex through an npm shim, then the newest Codex app install', () => {
  expect(findCodex()).toBeNull()
  const bin = join(root, 'local', 'OpenAI', 'Codex', 'bin')
  const older = file(join(bin, 'a', exe('codex')))
  const newer = file(join(bin, 'b', exe('codex')))
  file(join(bin, 'c', 'rg.exe'))
  utimesSync(older, new Date(2026, 0, 1), new Date(2026, 0, 1))
  expect(findCodex()).toBe(newer)
  const prefix = join(root, 'path')
  writeFileSync(
    file(join(prefix, 'codex.cmd')),
    npmShim('node_modules\\@openai\\codex\\bin\\codex.js')
  )
  const pkg = join(prefix, 'node_modules', '@openai', 'codex')
  const vendor = join(pkg, 'node_modules', '@openai', `codex-${platform}`, 'vendor', triple)
  const vendored = file(join(vendor, 'bin', exe('codex')))
  expect(findCodex()).toBe(vendored)
})

it('discovers Hytale home, patchline.json, Assets.zip, Saves worlds, Mods packs, and Gradle properties', () => {
  const hyHome = join(root, 'Hytale')
  const relZip = file(join(hyHome, 'install', 'release', 'package', 'game', 'latest', 'Assets.zip'))
  const preZip = file(
    join(hyHome, 'install', 'pre-release', 'package', 'game', 'latest', 'Assets.zip')
  )
  writeFileSync(
    join(hyHome, 'install', 'release', 'package', 'game', 'latest', 'version.txt'),
    '0.7.7\n'
  )
  const userData = join(hyHome, 'UserData')
  writeFileSync(
    join(hyHome, 'patchline.json'),
    JSON.stringify({ patchline: 'pre-release', user_data: userData })
  )
  file(join(userData, 'Saves', 'OrbisWorld', 'config.json'))
  file(join(hyHome, 'data', 'pre-release', 'Saves', 'PreWorld', 'config.json'))
  file(join(userData, 'Mods', 'CustomPrefabs', 'manifest.json'))
  mkdirSync(join(userData, 'Mods', 'LoosePack'), { recursive: true })

  // Gradle hytale_home parsing with Java-escaped backslashes & drive colon
  const escaped = hyHome.replace(/\\/g, '\\\\').replace(':', '\\:')
  writeFileSync(
    file(join(root, 'home', '.gradle', 'gradle.properties')),
    `# comment\nhytale_home=${escaped}\n`
  )
  expect(readGradleHytaleHome(join(root, 'home'))).toBe(hyHome)
  expect(findHytaleHome('', {}, join(root, 'home'))).toBe(hyHome)

  expect(readPatchlineConfig(hyHome)).toEqual({ patchline: 'pre-release', userData })
  expect(hytaleInstallations(hyHome)).toEqual([
    { patchline: 'release', assetsZip: relZip, version: '0.7.7' },
    { patchline: 'pre-release', assetsZip: preZip, version: null }
  ])
  expect(findAssetsZip(hyHome, 'release')).toBe(relZip)
  expect(findAssetsZip(hyHome, 'pre-release')).toBe(preZip)

  const worlds = listHytaleWorlds(hyHome, 'pre-release')
  expect(worlds.map((w) => w.name)).toEqual(['OrbisWorld', 'PreWorld'])
  expect(worlds.find((w) => w.name === 'PreWorld')?.patchline).toBe('pre-release')

  const mods = listHytaleModPacks(hyHome, 'pre-release')
  expect(mods).toEqual([
    {
      name: 'CustomPrefabs',
      path: join(userData, 'Mods', 'CustomPrefabs'),
      hasManifest: true,
      modsDir: join(userData, 'Mods')
    },
    {
      name: 'LoosePack',
      path: join(userData, 'Mods', 'LoosePack'),
      hasManifest: false,
      modsDir: join(userData, 'Mods')
    }
  ])

  const defaults = {
    resources: join(root, 'res'),
    runtime: join(root, 'rt', 'current'),
    cache: join(root, 'cache'),
    prefabs: join(root, 'prefabs'),
    claude: ''
  }
  const s = SettingsSchema.parse({
    workspace: join(root, 'ws'),
    python: 'C:/custom/python.exe',
    hytaleHome: hyHome,
    patchline: 'release',
    claude: ''
  })
  const python = file(join(defaults.runtime, 'python.exe'))
  expect(detected(s, (x) => resolveLocations(x, defaults))).toEqual({
    claude: null,
    codex: null,
    gitBash: null,
    hytaleHome: hyHome,
    patchline: 'pre-release',
    assetsZip: relZip,
    saves: join(userData, 'Saves'),
    mods: join(userData, 'Mods'),
    prefabs: defaults.prefabs,
    python,
    runtimeHome: join(root, 'rt'),
    cache: defaults.cache,
    assets: join(root, 'ws', 'assets')
  })
})

it('detects the real local Hytale install when present on disk', () => {
  const realHome = 'D:\\Games\\Hytale'
  if (!existsSync(join(realHome, 'patchline.json'))) return
  const installs = hytaleInstallations(realHome)
  expect(installs.some((i) => i.patchline === 'release')).toBe(true)
  expect(listHytaleWorlds(realHome, 'release').length).toBeGreaterThan(0)
})

it('detects native and WinGet CLIs without restarting or running command shims', () => {
  file(join(root, 'path', 'agy.cmd'))
  expect(findAntigravity()).toBeNull()
  const links = join(root, 'local', 'Microsoft', 'WinGet', 'Links')
  for (const [name, find] of [
    ['agy', findAntigravity],
    ['claude', findClaude],
    ['codex', findCodex]
  ] as const) {
    const path = file(join(links, exe(name)))
    expect(find()).toBe(path)
  }
  const native = file(join(root, 'path', exe('agy')))
  expect(findAntigravity()).toBe(native)
})

it('resolves WinGet native packages when the link is a command shim', () => {
  const dir = join(root, 'local', 'Microsoft', 'WinGet')
  file(join(dir, 'Links', 'claude.cmd'))
  const native = file(
    join(
      dir,
      'Packages',
      'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe',
      exe('claude')
    )
  )
  expect(findClaude()).toBe(native)
})
