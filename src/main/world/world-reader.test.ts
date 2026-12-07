import { existsSync } from 'fs'
import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { zstdCompressSync } from 'zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeHiresChunk, decodeLowresTile, FLAG_WATER, NO_HEIGHT } from '@shared/world-tiles'
import { readBson, readRegionChunk } from './hytale-region'
import { readSiteMeta, saveSiteMeta, updateBuildOrigin } from './site-meta'
import { inspectWorld, readHiresChunk, readLowresTile, resolveRegionDir } from './world-reader'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length) {
    const d = dirs.pop()!
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

// --- a synthetic Hytale save (mirrors the engine's tests/test_savefile.py) ---

const N = 32 * 32 * 32
const le32 = (n: number): Uint8Array => new Uint8Array(new Int32Array([n]).buffer)
const be = (bytes: number, n: number): number[] =>
  Array.from({ length: bytes }, (_, i) => (n >> (8 * (bytes - 1 - i))) & 0xff)
const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

type BsonValue = number | string | Uint8Array | BsonValue[] | { [k: string]: BsonValue }
function bson(doc: { [k: string]: BsonValue } | BsonValue[]): Uint8Array {
  const body = Object.entries(doc).map(([k, v]: [string, BsonValue]) => {
    const key = cat(utf8(k), [0])
    if (typeof v === 'number') return cat([0x10], key, le32(v))
    if (typeof v === 'string') return cat([0x02], key, le32(utf8(v).length + 1), utf8(v), [0])
    if (v instanceof Uint8Array) return cat([0x05], key, le32(v.length), [0], v)
    return cat([Array.isArray(v) ? 0x04 : 0x03], key, bson(v))
  })
  const inner = cat(...body)
  return cat(le32(inner.length + 5), inner, [0])
}

/** Section palette bytes: names[i] has internal id i; ids indexed (y << 10) | (z << 5) | x. */
function section(kind: 1 | 2 | 3, names: string[], ids: Uint8Array, migration = true): Uint8Array {
  const entries = names.map((n, i) =>
    cat(kind === 3 ? be(2, i) : [i], be(2, utf8(n).length), utf8(n), [0, 0])
  )
  let arr: Uint8Array
  if (kind === 1)
    arr = Uint8Array.from({ length: N / 2 }, (_, i) => (ids[2 * i] << 4) | ids[2 * i + 1])
  else if (kind === 2) arr = ids
  else arr = cat(...Array.from(ids, (v) => be(2, v)))
  const head = migration ? be(4, 10) : []
  return cat(head, [kind], be(2, names.length), ...entries, arr, new Uint8Array(13))
}

const idx = (x: number, y: number, z: number): number => (y << 10) | (z << 5) | x

/** Ground y 0..9, a log at y 40 (byte palette), a block at y 70 (short palette), water at y 10 on column (2, 0). */
function chunkDoc(): Uint8Array {
  const ground = new Uint8Array(N).fill(1, 0, 10 * 1024)
  const log = new Uint8Array(N)
  log[idx(3, 8, 4)] = 1
  const tall = new Uint8Array(N)
  tall[idx(5, 6, 6)] = 1
  const water = new Uint8Array(N)
  water[idx(2, 10, 0)] = 1
  const empty = { Components: { Block: { Data: cat(be(4, 10), [0], new Uint8Array(13)) } } }
  return bson({
    Components: {
      ChunkColumn: {
        Sections: [
          {
            Components: {
              Block: { Version: 6, Data: section(1, ['Empty', 'Rock_Stone'], ground) },
              Fluid: { Data: section(1, ['Empty', 'Water_Source'], water, false) }
            }
          },
          { Components: { Block: { Data: section(2, ['Empty', 'Wood_Oak_Trunk'], log) } } },
          { Components: { Block: { Data: section(3, ['Empty', 'Rock_Basalt'], tall) } } },
          ...Array(7).fill(empty)
        ]
      },
      WorldChunk: {}
    }
  })
}

/** Region file bytes holding { blob index: BSON doc }. */
function region(chunks: Record<number, Uint8Array>): Uint8Array {
  const seg = 4096
  const index = new Array(1024).fill(0)
  const blobs: Uint8Array[] = []
  let segs = 0
  for (const [i, doc] of Object.entries(chunks)) {
    const comp = zstdCompressSync(doc)
    const blob = cat(be(4, doc.length), be(4, comp.length), comp)
    const padded = new Uint8Array(Math.ceil(blob.length / seg) * seg)
    padded.set(blob)
    index[Number(i)] = segs + 1
    segs += padded.length / seg
    blobs.push(padded)
  }
  const header = cat(utf8('HytaleIndexedStorage'), be(4, 1), be(4, 1024), be(4, seg))
  return cat(header, ...index.map((v) => be(4, v)), ...blobs)
}

/** A save root whose default world has Hytale chunk (-1, -1) (blocks x, z -32..-1). */
async function makeSave(): Promise<string> {
  const root = join(tmpdir(), `hy-world-test-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  dirs.push(root)
  const save = join(root, 'My Save')
  const world = join(save, 'universe', 'worlds', 'default')
  await mkdir(join(world, 'chunks'), { recursive: true })
  await mkdir(join(save, 'universe', 'players'), { recursive: true })
  await writeFile(join(world, 'chunks', '-1.-1.region.bin'), region({ [31 * 32 + 31]: chunkDoc() }))
  await writeFile(join(world, 'chunks', '0.0.region.bin'), new Uint8Array())
  await writeFile(
    join(world, 'config.json'),
    JSON.stringify({ SpawnProvider: { Id: 'Global', SpawnPoint: { X: 0.5, Y: 200, Z: -3.5 } } })
  )
  const lastPosition = { X: -20.4, Y: 11, Z: -9.9 }
  await writeFile(
    join(save, 'universe', 'players', 'a.json'),
    JSON.stringify({
      Components: {
        Player: {
          PlayerData: { World: 'other', PerWorldData: { default: { LastPosition: lastPosition } } }
        }
      }
    })
  )
  return save
}

describe('Hytale world reader', () => {
  it('reads BSON documents with nested arrays and binary', () => {
    const doc = readBson(bson({ a: 1, s: 'hi', l: [2, { b: new Uint8Array([7, 8]) }] }))
    expect(doc.a).toBe(1)
    expect(doc.s).toBe('hi')
    const list = doc.l as unknown[]
    expect(list[0]).toBe(2)
    expect(Array.from((list[1] as { b: Uint8Array }).b)).toEqual([7, 8])
  })

  it('inspects a save: world name, spawn, player and 512-block tiles', async () => {
    const save = await makeSave()
    const chunks = join(save, 'universe', 'worlds', 'default', 'chunks')
    expect(resolveRegionDir(save, 'overworld')).toBe(chunks)
    expect(resolveRegionDir(save, 'nether')).toBeNull()
    const info = await inspectWorld(save)
    expect(info.name).toBe('My Save / default')
    expect(info.spawn).toEqual([0, 200, -4])
    expect(info.player).toEqual([-21, 11, -10])
    expect(info.dimensions).toEqual(['overworld'])
    expect(info.regions.overworld.map((t) => t.join()).sort()).toEqual([
      '-1,-1',
      '-1,-2',
      '-2,-1',
      '-2,-2'
    ])
    await expect(inspectWorld(join(save, 'nope'))).rejects.toThrow('no chunks')
  })

  it('cuts lowres tiles from a quarter region, with water floors', async () => {
    const save = await makeSave()
    const bytes = await readLowresTile(save, 'overworld', -1, -1, '')
    const tile = decodeLowresTile(bytes!.slice().buffer)
    const cell = (x: number, z: number): number => ((z + 512) / 2) * 256 + (x + 512) / 2
    expect(tile.surfaceY[cell(-32, -32)]).toBe(9)
    expect(tile.palette[tile.topBlock[cell(-32, -32)]]).toBe('Rock_Stone')
    expect(tile.flags[cell(-30, -32)] & FLAG_WATER).toBe(FLAG_WATER)
    expect(tile.surfaceY[cell(-30, -32)]).toBe(10)
    expect(tile.oceanFloorY[cell(-30, -32)]).toBe(9)
    expect(tile.surfaceY[cell(-64, -64)]).toBe(NO_HEIGHT)
    expect(await readLowresTile(save, 'overworld', 0, 0, '')).toBeNull()
    expect(await readLowresTile(save, 'nether', -1, -1, '')).toBeNull()
  })

  it('cuts hires chunks from a quarter Hytale chunk', async () => {
    const save = await makeSave()
    const c = decodeHiresChunk(
      (await readHiresChunk(save, 'overworld', -2, -2, ''))!.slice().buffer
    )
    expect(c.surfaceY[0]).toBe(9)
    expect(c.surfaceY[2]).toBe(10)
    expect(c.minY + c.height - 1).toBe(71) // the short-palette block at (5, 70, 6), plus one
    const at = (x: number, y: number, z: number): string =>
      c.palette[c.blocks[((y - c.minY) * 16 + z) * 16 + x]]
    expect(at(3, 40, 4)).toBe('Wood_Oak_Trunk')
    expect(at(5, 70, 6)).toBe('Rock_Basalt')
    expect(at(2, 10, 0)).toBe('Water_Source')
    const far = decodeHiresChunk(
      (await readHiresChunk(save, 'overworld', -1, -1, ''))!.slice().buffer
    )
    expect(far.minY + far.height - 1).toBe(10) // ground only in the x 16..31 quarter
    expect(far.minY).toBe(3)
    expect(await readHiresChunk(save, 'overworld', 4, 4, '')).toBeNull()
  })

  it('reads a real local Hytale save when present on disk', async () => {
    const world = join(
      'D:\\Games\\Hytale\\UserData\\Saves\\creative 1.0.0',
      'universe',
      'worlds',
      'zone3_taiga1_world'
    )
    if (!existsSync(join(world, 'chunks'))) return
    const info = await inspectWorld(world)
    expect(info.regions.overworld.length).toBeGreaterThan(0)
    const bytes = await readLowresTile(world, 'overworld', 0, 0, '')
    const tile = decodeLowresTile(bytes!.slice().buffer)
    expect(tile.palette.length).toBeGreaterThan(5)
    expect(tile.surfaceY.some((y) => y > 0)).toBe(true)
    expect(await readHiresChunk(world, 'overworld', 0, 0, '')).not.toBeNull()
  })

  it('disk-caches WLO1 lowres tiles, invalidates when region changes, and recovers from corrupt cache files', async () => {
    const save = await makeSave()
    const cacheRoot = join(
      tmpdir(),
      `hy-tile-cache-${Date.now()}-${Math.random().toString(16).slice(2)}`
    )
    dirs.push(cacheRoot)

    const first = await readLowresTile(save, 'overworld', -1, -1, cacheRoot)
    expect(first).not.toBeNull()
    const tile1 = decodeLowresTile(first!.slice().buffer)
    expect(tile1.palette).toContain('Rock_Stone')

    // Second call with the same region mtime/size hits the disk cache and returns identical WLO1 bytes
    const second = await readLowresTile(save, 'overworld', -1, -1, cacheRoot)
    expect(second).toEqual(first)

    // Corrupting the cached file on disk falls back cleanly to re-decoding the region
    const { readdirSync } = await import('fs')
    const tilesRoot = join(cacheRoot, 'world-tiles')
    const [hashDir] = readdirSync(tilesRoot)
    const cachedFile = join(tilesRoot, hashDir, 'overworld', 'r.-1.-1.wlo1')
    expect(existsSync(cachedFile)).toBe(true)
    await writeFile(cachedFile, new Uint8Array([0x00, 0x01, 0x02, 0x03]))
    const recovered = await readLowresTile(save, 'overworld', -1, -1, cacheRoot)
    expect(recovered).toEqual(first)

    // Updating the region file changes its mtime/size and invalidates the cached tile
    const regionFile = join(save, 'universe', 'worlds', 'default', 'chunks', '-1.-1.region.bin')
    const updatedGround = new Uint8Array(N).fill(1, 0, 14 * 1024)
    const updatedDoc = bson({
      Components: {
        ChunkColumn: {
          Sections: [
            {
              Components: {
                Block: { Version: 6, Data: section(1, ['Empty', 'Rock_Basalt'], updatedGround) }
              }
            },
            ...Array(9).fill({
              Components: { Block: { Data: cat(be(4, 10), [0], new Uint8Array(13)) } }
            })
          ]
        },
        WorldChunk: {}
      }
    })
    await writeFile(regionFile, region({ [(31 << 5) | 31]: updatedDoc }))
    const refreshed = await readLowresTile(save, 'overworld', -1, -1, cacheRoot)
    const tile2 = decodeLowresTile(refreshed!.slice().buffer)
    expect(tile2.palette).toContain('Rock_Basalt')
    expect(tile2.palette).not.toContain('Rock_Stone')
  })

  it('rejects malformed BSON, deep nesting, truncated regions, and truncated world tiles', () => {
    // Missing NUL terminator in BSON key (previously caused infinite loop because indexOf returned -1 -> pos = 0)
    const noNulKey = cat(le32(9), [0x10, 0x61, 0x62, 0x63, 0x00])
    expect(() => readBson(noNulKey)).toThrow('unterminated BSON key')

    // Negative string length
    const negString = cat(le32(12), [0x02, 0x61, 0x00], le32(-1), [0x00])
    expect(() => readBson(negString)).toThrow('invalid BSON string length')

    // Negative binary length
    const negBin = cat(le32(13), [0x05, 0x61, 0x00], le32(-5), [0x00, 0x00])
    expect(() => readBson(negBin)).toThrow('invalid BSON binary length')

    // Missing document NUL terminator
    const badTerm = cat(le32(5), [0x01])
    expect(() => readBson(badTerm)).toThrow('unterminated BSON document')

    // Excessive BSON nesting (> 32)
    let nested: Uint8Array = bson({})
    for (let i = 0; i < 35; i++) {
      const inner = cat([0x03], utf8('a'), [0], nested)
      nested = cat(le32(inner.length + 5), inner, [0])
    }
    expect(() => readBson(nested)).toThrow('nesting depth')

    // Truncated region header / bad blob count / out-of-bounds offset / truncated section data
    const badCount = cat(utf8('HytaleIndexedStorage'), be(4, 1), be(4, 999999), be(4, 4096))
    expect(() => readRegionChunk(badCount, 0, 0)).toThrow('blob count')

    const negFirst = cat(utf8('HytaleIndexedStorage'), be(4, 1), be(4, 1), be(4, 4096), be(4, -5))
    expect(() => readRegionChunk(negFirst, 0, 0)).toThrow('segment index')

    // Truncated section cell data inside an otherwise valid region chunk
    const truncSection = bson({
      Components: {
        ChunkColumn: {
          Sections: [
            {
              Components: {
                Block: {
                  Data: cat(
                    be(4, 10),
                    [1],
                    be(2, 1),
                    [1],
                    be(2, 10),
                    utf8('Rock_Stone'),
                    [0, 0],
                    new Uint8Array(10)
                  )
                }
              }
            }
          ]
        }
      }
    })
    expect(() => readRegionChunk(region({ 0: truncSection }), 0, 0)).toThrow('truncated section')

    // World tile decoder bounds & align4 overflow guards
    const badLowres = new ArrayBuffer(24)
    const lv = new DataView(badLowres)
    lv.setUint32(0, 0x314f4c57, true)
    lv.setUint16(12, 2, true)
    lv.setUint16(14, 256, true)
    lv.setUint32(16, 0xfffffff0, true) // previously overflowed align4 bitwise & ~3 to negative
    expect(() => decodeLowresTile(badLowres)).toThrow('Truncated lowres world tile payload')

    const badHires = new ArrayBuffer(24)
    const hv = new DataView(badHires)
    hv.setUint32(0, 0x31494857, true)
    hv.setUint16(14, 64, true)
    hv.setUint32(16, 2, true)
    expect(() => decodeHiresChunk(badHires)).toThrow('Truncated hires world chunk payload')
  })
})

describe('site-meta', () => {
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
