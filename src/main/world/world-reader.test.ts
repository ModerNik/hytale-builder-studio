import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { ENABLE_HYTALE_WORLD_SITE } from '@shared/features'
import { readSiteMeta, saveSiteMeta, updateBuildOrigin } from './site-meta'
import { inspectWorld, readHiresChunk, readLowresTile, resolveRegionDir } from './world-reader'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length) {
    const d = dirs.pop()!
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

describe('world-reader stub & site-meta', () => {
  it('keeps Site world-map feature-gated until Session 10 and stubs world-reader cleanly', async () => {
    expect(ENABLE_HYTALE_WORLD_SITE).toBe(false)
    expect(resolveRegionDir('/tmp/world', 'overworld')).toBeNull()
    await expect(inspectWorld('/tmp/world')).rejects.toThrow('Session 10')
    expect(await readLowresTile('/tmp/world', 'overworld', 0, 0, '/tmp/cache')).toBeNull()
    expect(await readHiresChunk('/tmp/world', 'overworld', 0, 0, '/tmp/cache')).toBeNull()
  })

  it('persists site.json and updates top-level ORIGIN in build.py while keeping inline comments', async () => {
    const ws = join(tmpdir(), `bs-meta-test-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    dirs.push(ws)
    await mkdir(join(ws, 'builds', 'keep'), { recursive: true })
    await writeFile(
      join(ws, 'builds', 'keep', 'build.py'),
      'FINAL_SUB = "Keep"\nORIGIN = (0, 0, 0)  # paste origin\nSIZE = (32, 24, 32)\n',
      'utf8'
    )

    const placement = {
      version: 1 as const,
      world: 'C:\\saves\\MyWorld',
      dimension: 'overworld' as const,
      mode: 'build' as const,
      box: [100, -50, 131, -19] as [number, number, number, number],
      areaBox: [90, -60, 140, -10] as [number, number, number, number],
      origin: [100, 69, -50] as [number, number, number],
      rotation: 90 as const,
      margin: 48,
      cameraMode: 'iso' as const,
      lighting: 'game' as const,
      clipY: 12,
      ground: { min: 65, max: 71, median: 68 }
    }
    await saveSiteMeta(ws, 'keep', placement)
    expect(await readSiteMeta(ws, 'keep')).toEqual(placement)

    const updated = await updateBuildOrigin(ws, 'keep', [100, 69, -50])
    expect(updated).toBe(true)
    const src = await readFile(join(ws, 'builds', 'keep', 'build.py'), 'utf8')
    expect(src).toContain('ORIGIN = (100, 69, -50)  # paste origin')
  })

  it('allows world:// and hypack:// fetches in the renderer Content-Security-Policy', async () => {
    const html = await readFile(join(process.cwd(), 'src', 'renderer', 'index.html'), 'utf8')
    const csp = /http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/s.exec(html)?.[1]
    expect(csp).toBeTruthy()
    const connectSrc = /connect-src\s+([^;]+)/.exec(csp!)?.[1] ?? ''
    expect(connectSrc).toContain('world:')
    expect(connectSrc).toContain('build:')
    expect(connectSrc).toContain('hypack:')
    expect(connectSrc).not.toContain('mcpack:')
  })
})
