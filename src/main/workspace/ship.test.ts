import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendDesignEntry, statusBlock } from './review'
import {
  commitBuild,
  ensureAssetPackManifest,
  finalizeStaged,
  resolveExportDestination,
  validateExportDir,
  formatResultsTable
} from './ship'

const temps: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'studio-ship-'))
  temps.push(d)
  return d
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('finalizeStaged', () => {
  it('copies the staged prefab to the same sub path, refuses anything outside staging', () => {
    const staging = tmp()
    const target = tmp()
    mkdirSync(join(staging, 'OrbisTavern'))
    writeFileSync(join(staging, 'OrbisTavern', 'tavern.prefab.json'), '{"version":8}')
    const dest = finalizeStaged(join(staging, 'OrbisTavern', 'tavern.prefab.json'), staging, target)
    expect(dest).toBe(join(target, 'OrbisTavern', 'tavern.prefab.json'))
    expect(readFileSync(dest, 'utf8')).toBe('{"version":8}')
    const outside = join(tmp(), 'evil.prefab.json')
    writeFileSync(outside, 'y')
    expect(() => finalizeStaged(outside, staging, target)).toThrow(/not a staged final/)
  })

  it.each([
    ['keep.prefab.json', 'keep.lpf'],
    ['keep.lpf', 'keep.prefab.json']
  ])('exporting %s replaces an older %s only when asked, and no other file', (name, older) => {
    const staging = tmp()
    const target = tmp()
    writeFileSync(join(staging, name), 'new')
    writeFileSync(join(target, older), 'old')
    writeFileSync(join(target, 'keep_v2.lpf'), 'other build')
    finalizeStaged(join(staging, name), staging, target)
    expect(existsSync(join(target, older))).toBe(true)
    finalizeStaged(join(staging, name), staging, target, true)
    expect(existsSync(join(target, older))).toBe(false)
    expect(readFileSync(join(target, name), 'utf8')).toBe('new')
    expect(existsSync(join(target, 'keep_v2.lpf'))).toBe(true)
  })
})

describe('validateExportDir', () => {
  it('accepts an existing writable absolute folder and rejects empty, relative, missing or file paths', async () => {
    const dir = tmp()
    await expect(validateExportDir(dir)).resolves.toBe(dir)
    const file = join(dir, 'not-a-dir.txt')
    writeFileSync(file, 'x')
    await expect(validateExportDir('')).rejects.toThrow(/Choose an export/)
    await expect(validateExportDir('   ')).rejects.toThrow(/Choose an export/)
    await expect(validateExportDir('relative/path')).rejects.toThrow(/absolute path/)
    await expect(validateExportDir(file)).rejects.toThrow(/not a folder/)
    await expect(validateExportDir(join(dir, 'missing'))).rejects.toThrow(/not a folder/)
  })
})

describe('resolveExportDestination', () => {
  it('exports into a Hytale World Save prefabs/ folder', async () => {
    const worldDir = tmp()
    writeFileSync(join(worldDir, 'config.json'), '{}')
    const resolved = await resolveExportDestination({ mode: 'world', worldPath: worldDir })
    expect(resolved.targetRoot).toBe(join(worldDir, 'prefabs'))
    expect(existsSync(resolved.targetRoot)).toBe(true)

    const staging = tmp()
    mkdirSync(join(staging, 'Keep'))
    writeFileSync(join(staging, 'Keep', 'keep.prefab.json'), '{}')
    const out = finalizeStaged(
      join(staging, 'Keep', 'keep.prefab.json'),
      staging,
      resolved.targetRoot
    )
    expect(out).toBe(join(worldDir, 'prefabs', 'Keep', 'keep.prefab.json'))
  })

  it('exports into a Custom Asset Pack under Mods/<Pack>/Server/Prefabs/ and auto-creates manifest.json without overwriting', async () => {
    const modsDir = tmp()
    const first = await resolveExportDestination({
      mode: 'asset-pack',
      modsDir,
      packName: 'MyOrbisPrefabs'
    })
    expect(first.targetRoot).toBe(join(modsDir, 'MyOrbisPrefabs', 'Server', 'Prefabs'))
    expect(first.manifestPath).toBe(join(modsDir, 'MyOrbisPrefabs', 'manifest.json'))
    expect(existsSync(first.targetRoot)).toBe(true)
    const manifest = JSON.parse(readFileSync(first.manifestPath!, 'utf8'))
    expect(manifest).toMatchObject({
      Group: 'BuilderStudio',
      Name: 'MyOrbisPrefabs',
      Version: '1.0.0',
      IncludesAssetPack: true
    })

    // Existing custom manifest.json must be preserved untouched
    writeFileSync(first.manifestPath!, JSON.stringify({ Group: 'Custom', Name: 'KeepMe' }))
    await ensureAssetPackManifest(join(modsDir, 'MyOrbisPrefabs'), 'MyOrbisPrefabs')
    expect(JSON.parse(readFileSync(first.manifestPath!, 'utf8'))).toEqual({
      Group: 'Custom',
      Name: 'KeepMe'
    })

    // Unsafe pack names rejected
    await expect(
      resolveExportDestination({ mode: 'asset-pack', modsDir, packName: '../escape' })
    ).rejects.toThrow(/Asset pack name/)
  })

  it('exports into a plain Custom folder', async () => {
    const dir = tmp()
    const resolved = await resolveExportDestination({ mode: 'folder', dir })
    expect(resolved.targetRoot).toBe(dir)
  })
})

describe('formatResultsTable and commitBuild', () => {
  it('adds the table to the log, commits builds/<name> only, and is a no-op when clean', async () => {
    const repo = tmp()
    const g = (...a: string[]): string => execFileSync('git', a, { cwd: repo, encoding: 'utf8' })
    g('init', '-q')
    g('config', 'user.email', 't@t')
    g('config', 'user.name', 't')
    const dir = join(repo, 'builds', 'b')
    mkdirSync(dir, { recursive: true })
    const md = '# B\n\n## Status\n- s\n\n## Process log\n### Round 1: q (d)\n- x\n'
    writeFileSync(join(dir, 'DESIGN.md'), md)
    writeFileSync(join(repo, 'other.txt'), 'unrelated')
    const table = formatResultsTable('Shipped b (2026-10-27)', [['Format', '.prefab.json']])
    await appendDesignEntry(repo, 'b', table)
    const out = readFileSync(join(dir, 'DESIGN.md'), 'utf8')
    expect(statusBlock(out)).toBe(statusBlock(md))
    expect(out).toContain(
      '- x\n\n### Shipped b (2026-10-27)\n\n| Check | Result |\n| --- | --- |\n| Format | .prefab.json |\n'
    )

    const first = await commitBuild(repo, 'b', 'ship b')
    expect(first.committed).toBe(true)
    expect(g('show', '--name-only', '--format=%s', 'HEAD').trim().split('\n')).toEqual([
      'ship b',
      '',
      'builds/b/DESIGN.md'
    ])
    expect(g('status', '--porcelain')).toContain('?? other.txt')
    expect(existsSync(join(repo, 'other.txt'))).toBe(true)

    const second = await commitBuild(repo, 'b', 'ship b')
    expect(second.committed).toBe(false)
    expect(second.output).toMatch(/Nothing to commit/i)
  })
})
