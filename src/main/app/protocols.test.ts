import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_LINTER_SETTINGS, type Settings } from '@shared/api'
import { fileRevision } from './locations'
import {
  clearIconCache,
  handleColorsRequest,
  handleIconRequest,
  normalizeIconEntry,
  resolvePackRequest
} from './protocols'
import { clearZipCache } from '../runtime/zip-reader'

const temps: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'hy-proto-'))
  temps.push(d)
  return d
}

const baseSettings = (overrides: Partial<Settings> = {}): Settings => ({
  version: 2,
  workspace: '',
  setup: { step: 'verify', completed: true },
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
  patchline: 'release',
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
  claudeAuth: 'apiKey',
  codex: '',
  gitBash: '',
  ollamaEndpoint: 'http://127.0.0.1:11434',
  ollamaModel: '',
  agentAllow: {},
  variantCap: 3,
  appearance: { theme: 'dark', scale: 1 },
  linter: DEFAULT_LINTER_SETTINGS,
  shortcuts: {},
  ...overrides
})

afterEach(() => {
  clearIconCache()
  clearZipCache()
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('hypack:// protocol helpers', () => {
  it('normalizes icon entries and rejects path traversal', () => {
    expect(normalizeIconEntry('/Rock_Stone.png')).toBe('Common/Icons/ItemsGenerated/Rock_Stone.png')
    expect(normalizeIconEntry('/Rock_Stone')).toBe('Common/Icons/ItemsGenerated/Rock_Stone.png')
    expect(normalizeIconEntry('/Icons/ItemsGenerated/Wood_Oak_Planks.png')).toBe(
      'Common/Icons/ItemsGenerated/Wood_Oak_Planks.png'
    )
    expect(normalizeIconEntry('/../secret.png')).toBeNull()
    expect(normalizeIconEntry('/C:/Windows/win.ini')).toBeNull()
    expect(normalizeIconEntry('/')).toBeNull()
  })

  it('serves hypack://pack/ only when filename and file revision match', () => {
    const dir = tempDir()
    const packsDir = join(dir, 'packs')
    mkdirSync(packsDir, { recursive: true })
    const packZip = join(packsDir, 'vanilla-release-abc123.zip')
    writeFileSync(packZip, zipSync({ 'catalog.json': Buffer.from('{}') }))
    const rev = fileRevision(packZip)

    const s = baseSettings({ cache: dir, pack: packZip })
    expect(
      resolvePackRequest(new URL(`hypack://pack/vanilla-release-abc123.zip?v=${rev}`), s)
    ).toBe(packZip)
    expect(
      resolvePackRequest(new URL('hypack://pack/vanilla-release-abc123.zip?v=wrongrev'), s)
    ).toBeNull()
    expect(resolvePackRequest(new URL(`hypack://pack/../outside.zip?v=${rev}`), s)).toBeNull()
  })

  it('serves hypack://icon/ with extraPacks override priority over vanilla Assets.zip', async () => {
    const dir = tempDir()
    const vanillaPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1, 1, 1])
    const modZipPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2, 2, 2, 2])
    const modDirPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3, 3])

    const assetsZip = join(dir, 'Assets.zip')
    writeFileSync(
      assetsZip,
      zipSync({
        'Common/Icons/ItemsGenerated/Rock_Stone.png': [vanillaPng, { level: 0 }],
        'Common/Icons/ItemsGenerated/Wood_Oak.png': [vanillaPng, { level: 0 }]
      })
    )
    const modZip = join(dir, 'ModA.zip')
    writeFileSync(
      modZip,
      zipSync({
        'Common/Icons/ItemsGenerated/Rock_Stone.png': [modZipPng, { level: 0 }]
      })
    )
    const modDir = join(dir, 'ModB')
    mkdirSync(join(modDir, 'Common', 'Icons', 'ItemsGenerated'), { recursive: true })
    writeFileSync(join(modDir, 'Common', 'Icons', 'ItemsGenerated', 'Rock_Stone.png'), modDirPng)

    // ModB is last in extraPacks -> highest priority for Rock_Stone, vanilla serves Wood_Oak
    const s = baseSettings({ assetsZip, extraPacks: [modZip, modDir] })

    const r1 = handleIconRequest(new URL('hypack://icon/Rock_Stone.png'), s)
    expect(r1.status).toBe(200)
    expect(r1.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await r1.arrayBuffer())).toEqual(modDirPng)

    const r2 = handleIconRequest(new URL('hypack://icon/Wood_Oak.png'), s)
    expect(r2.status).toBe(200)
    expect(Buffer.from(await r2.arrayBuffer())).toEqual(vanillaPng)

    const r3 = handleIconRequest(new URL('hypack://icon/Does_Not_Exist.png'), s)
    expect(r3.status).toBe(404)

    const r4 = handleIconRequest(new URL('hypack://icon/..%2Fsecret.png'), s)
    expect(r4.status).toBe(403)
  })

  it('streams a real PNG icon from local Hytale Assets.zip when installed', async () => {
    const assetsZip = 'D:\\Games\\Hytale\\install\\release\\package\\game\\latest\\Assets.zip'
    if (!existsSync(assetsZip)) return
    const res = handleIconRequest(
      new URL('hypack://icon/Rock_Stone.png'),
      baseSettings({ assetsZip })
    )
    expect(res.status).toBe(200)
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  })

  it('serves hypack://colors/<patchline>.json from the cached slim pack zip', async () => {
    const dir = tempDir()
    const packsDir = join(dir, 'packs')
    mkdirSync(packsDir, { recursive: true })
    const packZip = join(packsDir, 'vanilla-release-deadbeef1234.zip')
    const payload = { colors: { Rock_Stone: [0.4, 0.4, 0.42] } }
    writeFileSync(packZip, zipSync({ 'block_colors.json': Buffer.from(JSON.stringify(payload)) }))
    const s = baseSettings({ cache: dir })
    const ok = handleColorsRequest(new URL('hypack://colors/release.json'), s)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('application/json')
    expect(await ok.json()).toEqual(payload)

    const bad = handleColorsRequest(new URL('hypack://colors/../secret.json'), s)
    expect(bad.status).toBe(403)
  })
})
