import { spawnSync } from 'child_process'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { canonicalPath, under, writeAtomic } from './paths'

const root = resolve('/repo')

describe('under', () => {
  it('serves files inside the root', () => {
    expect(under(root, 'builds/x/out/sheet.png')).toBe(
      join(root, 'builds', 'x', 'out', 'sheet.png')
    )
    expect(under(root, 'builds\\x\\a.prefab.json')).toBe(join(root, 'builds', 'x', 'a.prefab.json'))
  })

  it('refuses anything that leaves it', () => {
    for (const bad of [
      '..',
      '../secret',
      'builds/../../x',
      'builds/..\\..\\x',
      '/etc/passwd',
      'C:/Windows/win.ini',
      'c:x',
      ''
    ])
      expect(under(root, bad), bad).toBeNull()
    expect(under('', 'a')).toBeNull()
  })
})

describe('writeAtomic', () => {
  it('writes atomically using unique temp filenames and leaves no temp artifacts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-atomic-'))
    try {
      const target = join(dir, 'data.json')
      writeAtomic(target, '{"v":1}')
      writeAtomic(target, '{"v":2}')
      expect(readFileSync(target, 'utf8')).toBe('{"v":2}')
      expect(readdirSync(dir)).toEqual(['data.json'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

it.skipIf(process.platform !== 'win32')(
  'canonicalizes Windows short-path ancestors, including missing children',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio short paths '))
    try {
      const result = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${dir}") do @echo %~sI`], {
        encoding: 'utf8',
        windowsVerbatimArguments: true
      })
      expect(result.status).toBe(0)
      const short = result.stdout.trim()
      const expected = realpathSync.native(dir)
      expect(canonicalPath(short)).toBe(expected)
      expect(canonicalPath(join(short, 'missing', 'workspace'))).toBe(
        join(expected, 'missing', 'workspace')
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
