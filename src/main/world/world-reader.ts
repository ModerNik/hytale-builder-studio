// Read-only Hytale world save inspector and dual-LOD binary tile extractor.
// A world is `Saves/<Save>/universe/worlds/<world>` (a save root means its `default` world). Hytale regions are
// 1024 blocks and chunks 32, but the renderer's WLO1/WHI1 tiles stay Minecraft-sized (512-block tiles,
// 16-block chunks), so each tile is cut from a quarter of a Hytale region and each hires chunk from a quarter
// of a Hytale chunk. Region files are read whole in one go and never written.
import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises'
import { basename, dirname, join } from 'path'
import type { WorldDimension, WorldInfo } from '@shared/api'
import {
  encodeHiresChunk,
  encodeLowresTile,
  FLAG_LAVA,
  FLAG_WATER,
  isValidLowresTileBytes,
  LOWRES_CELLS,
  LOWRES_GRID,
  LOWRES_STEP,
  NO_HEIGHT
} from '@shared/world-tiles'
import {
  AIR,
  blockAt,
  CHUNK,
  fluidAt,
  HEIGHT,
  readRegionChunk,
  sectionFilled,
  type HytaleChunk
} from './hytale-region'

const REGION_RE = /^(-?\d+)\.(-?\d+)\.region\.bin$/
const TILE = 512 // renderer tile (WLO1) side in blocks
const SUB = 16 // renderer chunk (WHI1) side in blocks
const MAX_BAND = 192

/** The world folder holding `chunks/`: the path itself, or a save root's `universe/worlds/default`. */
export function worldDir(worldPath: string): string | null {
  for (const w of [worldPath, join(worldPath, 'universe', 'worlds', 'default')]) {
    if (existsSync(join(w, 'chunks'))) return w
  }
  return null
}

/** The world's `chunks/` folder; Hytale worlds have no nether/end dimensions. */
export function resolveRegionDir(worldPath: string, dim: WorldDimension): string | null {
  if (dim !== 'overworld') return null
  const w = worldDir(worldPath)
  return w ? join(w, 'chunks') : null
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function xyz(p: unknown): [number, number, number] | null {
  const o = p as { X?: unknown; Y?: unknown; Z?: unknown } | null | undefined
  if (typeof o?.X !== 'number' || typeof o.Y !== 'number' || typeof o.Z !== 'number') return null
  return [Math.floor(o.X), Math.floor(o.Y), Math.floor(o.Z)]
}

/** The last position of the first player who was in this world (`universe/players/<uuid>.json`). */
async function playerPosition(world: string): Promise<[number, number, number] | null> {
  const players = join(dirname(dirname(world)), 'players')
  const files = await readdir(players).catch(() => [] as string[])
  for (const f of files.filter((f) => f.endsWith('.json')).sort()) {
    const doc = await readJson(join(players, f))
    const comps = doc?.Components as Record<string, Record<string, unknown>> | undefined
    const data = comps?.Player?.PlayerData as
      { World?: unknown; PerWorldData?: Record<string, { LastPosition?: unknown }> } | undefined
    const last = xyz(data?.PerWorldData?.[basename(world)]?.LastPosition)
    if (last) return last
    if (data?.World === basename(world)) {
      const pos = xyz((comps?.Transform as { Position?: unknown } | undefined)?.Position)
      if (pos) return pos
    }
  }
  return null
}

/** Name, spawn, player position and renderer tiles (512-block units) of a Hytale world. */
export async function inspectWorld(worldPath: string): Promise<WorldInfo> {
  const world = worldDir(worldPath)
  if (!world) throw new Error(`Not a Hytale world folder (no chunks/): ${worldPath}`)
  const tiles: [number, number][] = []
  for (const f of await readdir(join(world, 'chunks'))) {
    const m = REGION_RE.exec(f)
    if (!m || !(await stat(join(world, 'chunks', f))).size) continue
    const rx = Number(m[1])
    const rz = Number(m[2])
    for (const [dx, dz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1]
    ])
      tiles.push([rx * 2 + dx, rz * 2 + dz])
  }
  const config = await readJson(join(world, 'config.json'))
  const spawn = xyz((config?.SpawnProvider as { SpawnPoint?: unknown } | undefined)?.SpawnPoint)
  const player = await playerPosition(world)
  const save = basename(dirname(dirname(dirname(world))))
  return {
    name: basename(dirname(world)) === 'worlds' ? `${save} / ${basename(world)}` : basename(world),
    path: worldPath,
    dataVersion: null,
    spawn,
    player,
    playerDimension: player ? 'overworld' : null,
    dimensions: ['overworld'],
    regions: { overworld: tiles, nether: [], end: [] }
  }
}

// Region file bytes, newest last, kept under a byte budget; keyed by path and invalidated by mtime/size.
const REGION_BUDGET = 64 * 1024 * 1024
const regionCache = new Map<string, { stamp: string; bytes: Uint8Array }>()

async function loadRegion(
  world: string,
  rx: number,
  rz: number
): Promise<{ stamp: string; bytes: Uint8Array } | null> {
  const path = join(world, 'chunks', `${rx}.${rz}.region.bin`)
  const st = await stat(path).catch(() => null)
  if (!st?.size) return null
  const stamp = `${st.mtimeMs}:${st.size}`
  const hit = regionCache.get(path)
  if (hit?.stamp === stamp) {
    regionCache.delete(path)
    regionCache.set(path, hit)
    return hit
  }
  const entry = { stamp, bytes: new Uint8Array(await readFile(path)) }
  regionCache.set(path, entry)
  let total = 0
  for (const v of regionCache.values()) total += v.bytes.byteLength
  for (const [k, v] of regionCache) {
    if (total <= REGION_BUDGET || k === path) break
    total -= v.bytes.byteLength
    regionCache.delete(k)
  }
  return entry
}

/** Chunk (cx, cz), or null when absent or unreadable (a chunk torn by a live write reads as missing). */
function chunkOf(region: Uint8Array, cx: number, cz: number): HytaleChunk | null {
  try {
    return readRegionChunk(region, cx, cz)
  } catch {
    return null
  }
}

// Decoded chunks for hires requests: one Hytale chunk serves four renderer chunks.
const CHUNK_CACHE = 16
const chunkCache = new Map<string, HytaleChunk | null>()

async function loadChunk(world: string, cx: number, cz: number): Promise<HytaleChunk | null> {
  const region = await loadRegion(world, cx >> 5, cz >> 5)
  if (!region) return null
  const key = `${world}|${cx}|${cz}|${region.stamp}`
  if (chunkCache.has(key)) {
    const hit = chunkCache.get(key)!
    chunkCache.delete(key)
    chunkCache.set(key, hit)
    return hit
  }
  const chunk = chunkOf(region.bytes, cx, cz)
  chunkCache.set(key, chunk)
  if (chunkCache.size > CHUNK_CACHE) chunkCache.delete(chunkCache.keys().next().value!)
  return chunk
}

interface Column {
  y: number
  name: string
  fluid: boolean
  floorY: number
  floorName: string
}

/** Top block or fluid of a chunk column, and for fluids the first block under them. */
function scanColumn(chunk: HytaleChunk, x: number, z: number): Column | null {
  let top: Column | null = null
  for (let s = HEIGHT / CHUNK - 1; s >= 0; s--) {
    if (!sectionFilled(chunk, s)) continue
    for (let y = s * CHUNK + CHUNK - 1; y >= s * CHUNK; y--) {
      const block = blockAt(chunk, x, y, z)
      if (block !== AIR) {
        if (top) return { ...top, floorY: y, floorName: block }
        return { y, name: block, fluid: false, floorY: y, floorName: block }
      }
      if (!top) {
        const fluid = fluidAt(chunk, x, y, z)
        if (fluid !== AIR) top = { y, name: fluid, fluid: true, floorY: y, floorName: fluid }
      }
    }
  }
  return top
}

const isWater = (name: string): boolean => name.startsWith('Water')
const isLava = (name: string): boolean => name.startsWith('Lava')

// On-disk lowres tile cache: 20-byte header ("HYC1" + f64 region mtimeMs + f64 region size) + raw WLO1 bytes.
const CACHE_MAGIC = [0x48, 0x59, 0x43, 0x31] as const // "HYC1"
const WLO1_MAGIC = [0x57, 0x4c, 0x4f, 0x31] as const // "WLO1"
const CACHE_HEADER_BYTES = 20

function lowresCachePath(
  cacheRoot: string,
  world: string,
  dim: WorldDimension,
  rx: number,
  rz: number
): string {
  const hash = createHash('sha1').update(world.toLowerCase()).digest('hex').slice(0, 12)
  return join(cacheRoot, 'world-tiles', hash, dim, `r.${rx}.${rz}.wlo1`)
}

async function readCachedLowres(
  file: string,
  mtimeMs: number,
  size: number
): Promise<Uint8Array | null> {
  try {
    const raw = await readFile(file)
    if (raw.byteLength <= CACHE_HEADER_BYTES + 4) return null
    for (let i = 0; i < 4; i++) if (raw[i] !== CACHE_MAGIC[i]) return null
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    if (view.getFloat64(4, true) !== mtimeMs || view.getFloat64(12, true) !== size) return null
    const payload = new Uint8Array(
      raw.buffer,
      raw.byteOffset + CACHE_HEADER_BYTES,
      raw.byteLength - CACHE_HEADER_BYTES
    )
    for (let i = 0; i < 4; i++) if (payload[i] !== WLO1_MAGIC[i]) return null
    if (!isValidLowresTileBytes(payload)) return null
    return payload
  } catch {
    return null
  }
}

async function writeCachedLowres(
  file: string,
  mtimeMs: number,
  size: number,
  payload: Uint8Array
): Promise<void> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
  try {
    await mkdir(dirname(file), { recursive: true })
    const buf = new Uint8Array(CACHE_HEADER_BYTES + payload.byteLength)
    buf.set(CACHE_MAGIC, 0)
    const view = new DataView(buf.buffer)
    view.setFloat64(4, mtimeMs, true)
    view.setFloat64(12, size, true)
    buf.set(payload, CACHE_HEADER_BYTES)
    await writeFile(tmp, buf)
    await rename(tmp, file)
  } catch {
    await unlink(tmp).catch(() => {})
  }
}

/** A 512x512-block LOD-1 tile (WLO1): a quarter of Hytale region (rx >> 1, rz >> 1), disk-cached when cacheRoot is set. */
export async function readLowresTile(
  worldPath: string,
  dim: WorldDimension,
  rx: number,
  rz: number,
  cacheRoot: string
): Promise<Uint8Array | null> {
  const world = dim === 'overworld' ? worldDir(worldPath) : null
  if (!world) return null
  const regionX = rx >> 1
  const regionZ = rz >> 1
  const regionPath = join(world, 'chunks', `${regionX}.${regionZ}.region.bin`)
  const st = await stat(regionPath).catch(() => null)
  if (!st?.size) return null

  const cacheFile = cacheRoot ? lowresCachePath(cacheRoot, world, dim, rx, rz) : null
  if (cacheFile) {
    const cached = await readCachedLowres(cacheFile, st.mtimeMs, st.size)
    if (cached) return cached
  }

  const region = await loadRegion(world, regionX, regionZ)
  if (!region) return null

  const surfaceY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
  const oceanFloorY = new Int16Array(LOWRES_CELLS).fill(NO_HEIGHT)
  const topBlock = new Uint16Array(LOWRES_CELLS)
  const flags = new Uint8Array(LOWRES_CELLS)
  const palette = [AIR]
  const palMap = new Map([[AIR, 0]])
  const intern = (name: string): number => {
    let id = palMap.get(name)
    if (id === undefined) {
      id = palette.length
      palette.push(name)
      palMap.set(name, id)
    }
    return id
  }

  const per = TILE / CHUNK // Hytale chunks per tile side
  let any = false
  for (let lcz = 0; lcz < per; lcz++) {
    for (let lcx = 0; lcx < per; lcx++) {
      const chunk = chunkOf(region.bytes, rx * per + lcx, rz * per + lcz)
      if (!chunk) continue
      for (let dz = 0; dz < CHUNK; dz += LOWRES_STEP) {
        for (let dx = 0; dx < CHUNK; dx += LOWRES_STEP) {
          const col = scanColumn(chunk, dx, dz)
          if (!col) continue
          const cell =
            ((lcz * CHUNK + dz) / LOWRES_STEP) * LOWRES_GRID + (lcx * CHUNK + dx) / LOWRES_STEP
          surfaceY[cell] = col.y
          if (col.fluid && isWater(col.name)) {
            flags[cell] = FLAG_WATER
            oceanFloorY[cell] = col.floorName === col.name ? Math.max(0, col.y - 4) : col.floorY
            topBlock[cell] = intern(col.floorName === col.name ? 'Soil_Sand' : col.floorName)
          } else {
            if (isLava(col.name)) flags[cell] = FLAG_LAVA
            oceanFloorY[cell] = col.y
            topBlock[cell] = intern(col.name)
          }
          any = true
        }
      }
    }
  }
  if (!any) return null
  const encoded = encodeLowresTile({
    rx,
    rz,
    step: LOWRES_STEP,
    grid: LOWRES_GRID,
    palette,
    surfaceY,
    oceanFloorY,
    topBlock,
    flags
  })
  if (cacheFile) {
    const [mtimeStr, sizeStr] = region.stamp.split(':')
    await writeCachedLowres(cacheFile, Number(mtimeStr), Number(sizeStr), encoded)
  }
  return encoded
}

/** A 16x16 LOD-0 chunk (WHI1): a quarter of Hytale chunk (cx >> 1, cz >> 1), cut to its visible band. */
export async function readHiresChunk(
  worldPath: string,
  dim: WorldDimension,
  cx: number,
  cz: number,
  _cacheRoot: string
): Promise<Uint8Array | null> {
  void _cacheRoot
  const world = dim === 'overworld' ? worldDir(worldPath) : null
  if (!world) return null
  const chunk = await loadChunk(world, cx >> 1, cz >> 1)
  if (!chunk) return null
  const ox = (cx & 1) * SUB
  const oz = (cz & 1) * SUB

  const surfaceY = new Int16Array(SUB * SUB).fill(NO_HEIGHT)
  let lo = HEIGHT
  let hi = -1
  for (let lz = 0; lz < SUB; lz++) {
    for (let lx = 0; lx < SUB; lx++) {
      const col = scanColumn(chunk, ox + lx, oz + lz)
      if (!col) continue
      surfaceY[lz * SUB + lx] = col.y
      hi = Math.max(hi, col.y)
      lo = Math.min(lo, col.floorY)
    }
  }
  if (hi < 0) return null
  // Skirt below the lowest surface/seabed for cliffs and overhangs, trimmed to keep underground quads down
  const maxY = Math.min(HEIGHT - 1, hi + 1)
  const height = Math.min(MAX_BAND, maxY - Math.max(0, lo - 6) + 1)
  const minY = maxY - height + 1

  const palette = [AIR]
  const palMap = new Map([[AIR, 0]])
  const blocks = new Uint16Array(SUB * height * SUB)
  for (let y = minY; y <= maxY; y++) {
    if (!sectionFilled(chunk, y >> 5)) continue
    for (let lz = 0; lz < SUB; lz++) {
      for (let lx = 0; lx < SUB; lx++) {
        let name = blockAt(chunk, ox + lx, y, oz + lz)
        if (name === AIR) name = fluidAt(chunk, ox + lx, y, oz + lz)
        if (name === AIR) continue
        let id = palMap.get(name)
        if (id === undefined) {
          id = palette.length
          palette.push(name)
          palMap.set(name, id)
        }
        blocks[((y - minY) * SUB + lz) * SUB + lx] = id
      }
    }
  }
  return encodeHiresChunk({ cx, cz, minY, height, palette, surfaceY, blocks })
}
