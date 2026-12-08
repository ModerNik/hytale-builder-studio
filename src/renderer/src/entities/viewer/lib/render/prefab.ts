// Hytale prefab volume model and exact `.prefab.json` (v8) / `.lpf` (v22) parsers.
// Verified against SelectionPrefabSerializer.java, BinaryPrefabBufferCodec.java,
// FillerBlockUtil.java, and lib/hyb/prefab_io.py.

export type Vec3 = [number, number, number]

export const EMPTY_BLOCK = 'Empty'

const PREFAB_JSON_VERSION = 8
const LPF_VERSION = 22
const MAX_DIM = 4096
const MAX_CELLS = 64_000_000

// LPF per-block presence bitmask (BinaryPrefabBufferCodec.java:33-38)
const MASK_CHANCE = 1
const MASK_COMPONENTS = 2
const MASK_FLUID = 4
const MASK_SUPPORT = 8
const MASK_FILLER = 16
const MASK_ROTATION = 32

const utf8Decoder = new TextDecoder()

/** A Hytale voxel grid: palette indices in x-fastest, then z, then y order; palette[0] is 'Empty'. */
export interface HytaleVolume {
  min: Vec3 // world position of local cell (0, 0, 0)
  size: Vec3
  anchor: Vec3
  palette: string[]
  blocks: Uint16Array
  rotations: Uint8Array // RotationTuple index 0..63
  fillers: Uint16Array // FillerBlockUtil packed 15-bit signed offset (0 = origin)
  fluidPalette?: string[]
  fluidIds?: Uint8Array
  fluidLevels?: Uint8Array
}

export const isAir = (state: string): boolean => !state || state === EMPTY_BLOCK

/** Allocate an empty HytaleVolume of the given bounds. */
export function createVolume(
  size: Vec3,
  min: Vec3 = [0, 0, 0],
  anchor: Vec3 = [0, 0, 0]
): HytaleVolume {
  const len = size[0] * size[1] * size[2]
  return {
    min: [...min],
    size: [...size],
    anchor: [...anchor],
    palette: [EMPTY_BLOCK],
    blocks: new Uint16Array(len),
    rotations: new Uint8Array(len),
    fillers: new Uint16Array(len)
  }
}

/** Pack signed 5-bit filler offset (dx, dy, dz in -16..15) matching Hytale FillerBlockUtil.pack. */
export function packFiller(dx: number, dy: number, dz: number): number {
  return (dx & 31) | ((dz & 31) << 5) | ((dy & 31) << 10)
}

const sign5 = (n: number): number => (n & 16 ? n - 32 : n)

/** Unpack a 15-bit filler code into signed (dx, dy, dz) offset from origin to filler cell. */
export function unpackFiller(packed: number): Vec3 {
  return [sign5(packed & 31), sign5((packed >>> 10) & 31), sign5((packed >>> 5) & 31)]
}

/** Resolve any cell (world coords) to its multi-block origin cell using FillerBlockUtil semantics. */
export function resolveOrigin(v: HytaleVolume, x: number, y: number, z: number): Vec3 | null {
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return null
  const packed = v.fillers[(ly * v.size[2] + lz) * v.size[0] + lx]
  if (!packed) return [x, y, z]
  const [dx, dy, dz] = unpackFiller(packed)
  return [x - dx, y - dy, z - dz]
}

/** The block id at a world-coordinate cell, or null outside the grid. */
export function blockAt(v: HytaleVolume, x: number, y: number, z: number): string | null {
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return null
  return v.palette[v.blocks[(ly * v.size[2] + lz) * v.size[0] + lx]]
}

/** The fluid id and level at a world-coordinate cell, or null if absent / outside the grid. */
export function fluidAt(
  v: HytaleVolume,
  x: number,
  y: number,
  z: number
): { name: string; level: number } | null {
  if (!v.fluidPalette || !v.fluidIds || !v.fluidLevels) return null
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return null
  const idx = (ly * v.size[2] + lz) * v.size[0] + lx
  const fid = v.fluidIds[idx]
  const level = v.fluidLevels[idx]
  if (!fid || !level) return null
  return { name: v.fluidPalette[fid] ?? EMPTY_BLOCK, level }
}

/** Full Hytale cell data at a single voxel coordinate. */
export interface VolumeCell {
  name: string
  rot: number
  filler: number
  fluid: { name: string; level: number } | null
}

/** The full block + rotation + filler + fluid data at a world-coordinate cell, or null outside the grid. */
export function cellAt(v: HytaleVolume, x: number, y: number, z: number): VolumeCell | null {
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return null
  const idx = (ly * v.size[2] + lz) * v.size[0] + lx
  const pid = v.blocks[idx]
  const name = v.palette[pid] ?? EMPTY_BLOCK
  const rot = pid === 0 ? 0 : v.rotations[idx] & 63
  const filler = pid === 0 ? 0 : v.fillers[idx] & 0x7fff
  let fluid: { name: string; level: number } | null = null
  if (v.fluidPalette && v.fluidIds && v.fluidLevels) {
    const fid = v.fluidIds[idx]
    const level = v.fluidLevels[idx]
    if (fid && level) {
      fluid = { name: v.fluidPalette[fid] ?? EMPTY_BLOCK, level }
    }
  }
  return { name, rot, filler, fluid }
}

/** Set or clear the fluid at a world-coordinate cell; false outside the grid. */
export function setFluid(
  v: HytaleVolume,
  x: number,
  y: number,
  z: number,
  fluidName: string | null,
  level = 0
): boolean {
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return false
  const idx = (ly * v.size[2] + lz) * v.size[0] + lx
  const empty = !fluidName || isAir(fluidName) || level <= 0
  if (empty) {
    if (v.fluidIds && v.fluidLevels) {
      v.fluidIds[idx] = 0
      v.fluidLevels[idx] = 0
    }
    return true
  }
  if (!v.fluidPalette || !v.fluidIds || !v.fluidLevels) {
    const len = v.size[0] * v.size[1] * v.size[2]
    v.fluidPalette = [EMPTY_BLOCK]
    v.fluidIds = new Uint8Array(len)
    v.fluidLevels = new Uint8Array(len)
  }
  let fid = v.fluidPalette.indexOf(fluidName)
  if (fid < 0) fid = v.fluidPalette.push(fluidName) - 1
  v.fluidIds[idx] = fid & 0xff
  v.fluidLevels[idx] = Math.max(1, Math.min(8, Math.trunc(level))) & 0xff
  return true
}

/** Set a cell (world coordinates) to `state` (with optional rotation/filler); false outside the grid. */
export function setBlock(
  v: HytaleVolume,
  x: number,
  y: number,
  z: number,
  state: string,
  rotation = 0,
  filler = 0
): boolean {
  const [lx, ly, lz] = [x - v.min[0], y - v.min[1], z - v.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= v.size[0] || ly >= v.size[1] || lz >= v.size[2])
    return false
  let p = isAir(state) ? 0 : v.palette.indexOf(state)
  if (p < 0) p = v.palette.push(state) - 1
  const idx = (ly * v.size[2] + lz) * v.size[0] + lx
  v.blocks[idx] = p
  v.rotations[idx] = p === 0 ? 0 : rotation & 63
  v.fillers[idx] = p === 0 ? 0 : filler & 0x7fff
  return true
}

/** A copy of `v` grown to hold every cell in `cells` with `margin` cells of Empty around them; the palette
 *  is shared, so its indices stay the same. */
export function grow(v: HytaleVolume, cells: Vec3[], margin = 16): HytaleVolume {
  let minX = v.min[0]
  let minY = v.min[1]
  let minZ = v.min[2]
  let maxX = v.min[0] + v.size[0] - 1
  let maxY = v.min[1] + v.size[1] - 1
  let maxZ = v.min[2] + v.size[2] - 1
  for (let i = 0; i < cells.length; i++) {
    const [cx, cy, cz] = cells[i]
    if (cx - margin < minX) minX = cx - margin
    if (cy - margin < minY) minY = cy - margin
    if (cz - margin < minZ) minZ = cz - margin
    if (cx + margin > maxX) maxX = cx + margin
    if (cy + margin > maxY) maxY = cy + margin
    if (cz + margin > maxZ) maxZ = cz + margin
  }
  const min: Vec3 = [minX, minY, minZ]
  const size: Vec3 = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1]
  const len = size[0] * size[1] * size[2]
  if (
    size[0] > MAX_DIM ||
    size[1] > MAX_DIM ||
    size[2] > MAX_DIM ||
    !Number.isSafeInteger(len) ||
    len > MAX_CELLS
  ) {
    throw new Error(
      `Prefab bounds (${size[0]}x${size[1]}x${size[2]}) exceed safety limit (${MAX_DIM}/axis, ${MAX_CELLS} cells)`
    )
  }
  const blocks = new Uint16Array(len)
  const rotations = new Uint8Array(len)
  const fillers = new Uint16Array(len)
  const hasFluids = Boolean(v.fluidIds && v.fluidLevels)
  const fluidIds = hasFluids ? new Uint8Array(len) : undefined
  const fluidLevels = hasFluids ? new Uint8Array(len) : undefined
  const [ox, oy, oz] = v.min.map((m, i) => m - min[i])
  for (let y = 0; y < v.size[1]; y++) {
    for (let z = 0; z < v.size[2]; z++) {
      const from = (y * v.size[2] + z) * v.size[0]
      const to = ((y + oy) * size[2] + z + oz) * size[0] + ox
      blocks.set(v.blocks.subarray(from, from + v.size[0]), to)
      rotations.set(v.rotations.subarray(from, from + v.size[0]), to)
      fillers.set(v.fillers.subarray(from, from + v.size[0]), to)
      if (fluidIds && fluidLevels && v.fluidIds && v.fluidLevels) {
        fluidIds.set(v.fluidIds.subarray(from, from + v.size[0]), to)
        fluidLevels.set(v.fluidLevels.subarray(from, from + v.size[0]), to)
      }
    }
  }
  return {
    min,
    size,
    anchor: [...v.anchor],
    palette: v.palette,
    blocks,
    rotations,
    fillers,
    ...(v.fluidPalette ? { fluidPalette: v.fluidPalette } : {}),
    ...(fluidIds ? { fluidIds } : {}),
    ...(fluidLevels ? { fluidLevels } : {})
  }
}

interface ParsedBlock {
  x: number
  y: number
  z: number
  name: string
  rotation: number
  filler: number
}

interface ParsedFluid {
  x: number
  y: number
  z: number
  name: string
  level: number
}

function stripChancePrefix(rawName: string): string {
  const pct = rawName.indexOf('%')
  if (pct === -1) return rawName
  const prefix = rawName.slice(0, pct)
  const num = Number(prefix)
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new Error(`Invalid chance percentage in block name: ${rawName}`)
  }
  return rawName.slice(pct + 1)
}

function buildVolume(
  anchor: Vec3,
  parsedBlocks: ParsedBlock[],
  parsedFluids: ParsedFluid[]
): HytaleVolume {
  if (!parsedBlocks.length && !parsedFluids.length) {
    return createVolume([1, 1, 1], anchor, anchor)
  }

  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  for (const b of parsedBlocks) {
    if (b.x < minX) minX = b.x
    if (b.y < minY) minY = b.y
    if (b.z < minZ) minZ = b.z
    if (b.x > maxX) maxX = b.x
    if (b.y > maxY) maxY = b.y
    if (b.z > maxZ) maxZ = b.z
  }
  for (const f of parsedFluids) {
    if (f.x < minX) minX = f.x
    if (f.y < minY) minY = f.y
    if (f.z < minZ) minZ = f.z
    if (f.x > maxX) maxX = f.x
    if (f.y > maxY) maxY = f.y
    if (f.z > maxZ) maxZ = f.z
  }

  const sx = maxX - minX + 1
  const sy = maxY - minY + 1
  const sz = maxZ - minZ + 1
  if (sx > MAX_DIM || sy > MAX_DIM || sz > MAX_DIM || sx * sy * sz > MAX_CELLS) {
    throw new Error(
      `Prefab bounds (${sx}x${sy}x${sz}) exceed safety limit (${MAX_DIM}/axis, ${MAX_CELLS} cells)`
    )
  }

  const len = sx * sy * sz
  const palette = [EMPTY_BLOCK]
  const palMap = new Map<string, number>([[EMPTY_BLOCK, 0]])
  const blocks = new Uint16Array(len)
  const rotations = new Uint8Array(len)
  const fillers = new Uint16Array(len)

  for (const b of parsedBlocks) {
    const lx = b.x - minX
    const ly = b.y - minY
    const lz = b.z - minZ
    const idx = (ly * sz + lz) * sx + lx
    let pid = palMap.get(b.name)
    if (pid === undefined) {
      pid = palette.length
      palette.push(b.name)
      palMap.set(b.name, pid)
    }
    blocks[idx] = pid
    rotations[idx] = pid === 0 ? 0 : b.rotation & 63
    fillers[idx] = pid === 0 ? 0 : b.filler & 0x7fff
  }

  const vol: HytaleVolume = {
    min: [minX, minY, minZ],
    size: [sx, sy, sz],
    anchor: [...anchor],
    palette,
    blocks,
    rotations,
    fillers
  }

  if (parsedFluids.length) {
    const fluidPalette = [EMPTY_BLOCK]
    const fluidMap = new Map<string, number>([[EMPTY_BLOCK, 0]])
    const fluidIds = new Uint8Array(len)
    const fluidLevels = new Uint8Array(len)
    for (const f of parsedFluids) {
      const lx = f.x - minX
      const ly = f.y - minY
      const lz = f.z - minZ
      const idx = (ly * sz + lz) * sx + lx
      let fid = fluidMap.get(f.name)
      if (fid === undefined) {
        fid = fluidPalette.length
        fluidPalette.push(f.name)
        fluidMap.set(f.name, fid)
      }
      fluidIds[idx] = fid & 0xff
      fluidLevels[idx] = f.level & 0xff
    }
    vol.fluidPalette = fluidPalette
    vol.fluidIds = fluidIds
    vol.fluidLevels = fluidLevels
  }

  return vol
}

function parsePrefabJson(bytes: Uint8Array): HytaleVolume {
  const start =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  let doc: unknown
  try {
    doc = JSON.parse(utf8Decoder.decode(bytes.subarray(start)))
  } catch (err) {
    throw new Error(`Malformed .prefab.json: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err
    })
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('Prefab JSON root must be an object')
  }
  const obj = doc as Record<string, unknown>
  if (obj.version !== PREFAB_JSON_VERSION) {
    throw new Error(
      `Unsupported .prefab.json version: ${String(obj.version)} (expected ${PREFAB_JSON_VERSION})`
    )
  }
  const ax = obj.anchorX
  const ay = obj.anchorY
  const az = obj.anchorZ
  if (
    typeof ax !== 'number' ||
    !Number.isInteger(ax) ||
    typeof ay !== 'number' ||
    !Number.isInteger(ay) ||
    typeof az !== 'number' ||
    !Number.isInteger(az)
  ) {
    throw new Error('Missing or invalid anchor coordinates in .prefab.json')
  }

  const rawBlocks = obj.blocks ?? []
  const rawFluids = obj.fluids ?? []
  if (!Array.isArray(rawBlocks) || !Array.isArray(rawFluids)) {
    throw new Error('Prefab blocks and fluids must be arrays')
  }

  const parsedBlocks: ParsedBlock[] = []
  for (const entry of rawBlocks) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid block entry in .prefab.json')
    const b = entry as Record<string, unknown>
    const x = b.x
    const y = b.y
    const z = b.z
    const rawName = b.name
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      typeof rawName !== 'string' ||
      !rawName
    ) {
      throw new Error('Block entry missing x/y/z/name in .prefab.json')
    }
    const name = stripChancePrefix(rawName)
    const rotation = typeof b.rotation === 'number' ? b.rotation & 63 : 0
    const filler = typeof b.filler === 'number' ? b.filler & 0x7fff : 0
    if (isAir(name)) continue
    parsedBlocks.push({
      x: Math.trunc(x),
      y: Math.trunc(y),
      z: Math.trunc(z),
      name,
      rotation,
      filler
    })
  }

  const parsedFluids: ParsedFluid[] = []
  for (const entry of rawFluids) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid fluid entry in .prefab.json')
    const f = entry as Record<string, unknown>
    const x = f.x
    const y = f.y
    const z = f.z
    const name = f.name
    const level = typeof f.level === 'number' ? Math.trunc(f.level) : 0
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      typeof name !== 'string' ||
      !name
    ) {
      throw new Error('Fluid entry missing x/y/z/name in .prefab.json')
    }
    if (isAir(name) || level <= 0) continue
    parsedFluids.push({ x: Math.trunc(x), y: Math.trunc(y), z: Math.trunc(z), name, level })
  }

  return buildVolume([ax, ay, az], parsedBlocks, parsedFluids)
}

function readUtf(
  bytes: Uint8Array,
  view: DataView,
  offset: number
): { value: string; next: number } {
  if (offset + 2 > bytes.length) throw new Error('Truncated LPF UTF string length')
  const len = view.getUint16(offset, false)
  const start = offset + 2
  const end = start + len
  if (end > bytes.length) throw new Error('Truncated LPF UTF string payload')
  return { value: utf8Decoder.decode(bytes.subarray(start, end)), next: end }
}

function skipBsonStream(bytes: Uint8Array, view: DataView, offset: number): number {
  if (offset + 2 > bytes.length) throw new Error('Truncated LPF BSON stream length')
  const len = view.getUint16(offset, false)
  const next = offset + 2 + len
  if (next > bytes.length) throw new Error(`Truncated LPF BSON stream payload (${len} bytes)`)
  return next
}

function parseLpf(bytes: Uint8Array): HytaleVolume {
  if (bytes.length < 16) throw new Error('Truncated LPF header')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(0, false)
  if (version !== LPF_VERSION) {
    throw new Error(`Unsupported LPF version: ${version} (expected ${LPF_VERSION})`)
  }
  const ax = view.getInt32(4, false)
  const ay = view.getInt32(8, false)
  const az = view.getInt32(12, false)
  let offset = 16

  // Block palette
  if (offset + 4 > bytes.length) throw new Error('Truncated LPF block palette count')
  const blockCount = view.getInt32(offset, false)
  offset += 4
  if (blockCount < 0 || blockCount > 1_000_000) {
    throw new Error(`Invalid LPF block palette count: ${blockCount}`)
  }
  const blockPalette = new Map<number, string>()
  for (let i = 0; i < blockCount; i++) {
    if (offset + 4 > bytes.length) throw new Error('Truncated LPF block palette entry')
    const id = view.getInt32(offset, false)
    offset += 4
    const str = readUtf(bytes, view, offset)
    blockPalette.set(id, str.value)
    offset = str.next
  }

  // Fluid palette
  if (offset + 4 > bytes.length) throw new Error('Truncated LPF fluid palette count')
  const fluidCount = view.getInt32(offset, false)
  offset += 4
  if (fluidCount < 0 || fluidCount > 100_000) {
    throw new Error(`Invalid LPF fluid palette count: ${fluidCount}`)
  }
  const fluidPalette = new Map<number, string>()
  for (let i = 0; i < fluidCount; i++) {
    if (offset + 4 > bytes.length) throw new Error('Truncated LPF fluid palette entry')
    const id = view.getInt32(offset, false)
    offset += 4
    const str = readUtf(bytes, view, offset)
    fluidPalette.set(id, str.value)
    offset = str.next
  }

  // Columns
  if (offset + 4 > bytes.length) throw new Error('Truncated LPF column count')
  const colCount = view.getInt32(offset, false)
  offset += 4
  if (colCount < 0 || colCount > MAX_CELLS) {
    throw new Error(`Invalid LPF column count: ${colCount}`)
  }

  const parsedBlocks: ParsedBlock[] = []
  const parsedFluids: ParsedFluid[] = []

  for (let c = 0; c < colCount; c++) {
    if (offset + 8 > bytes.length) throw new Error('Truncated LPF column header')
    const packedXZ = view.getInt32(offset, false)
    const blkCount = view.getInt32(offset + 4, false)
    offset += 8
    if (blkCount < 0 || blkCount > MAX_CELLS) {
      throw new Error(`Invalid LPF column block count: ${blkCount}`)
    }
    const rx = packedXZ >> 16
    const rz = (packedXZ << 16) >> 16
    const gx = rx + ax
    const gz = rz + az

    for (let b = 0; b < blkCount; b++) {
      if (offset + 7 > bytes.length) throw new Error('Truncated LPF block entry')
      const ry = view.getInt16(offset, false)
      const bid = view.getInt32(offset + 2, false)
      const mask = bytes[offset + 6]
      offset += 7
      const gy = ry + ay
      const bname = blockPalette.get(bid)
      if (bname === undefined) throw new Error(`Unknown LPF block palette id: ${bid}`)

      if (mask & MASK_CHANCE) {
        if (offset + 4 > bytes.length) throw new Error('Truncated LPF block chance')
        offset += 4
      }
      if (mask & MASK_COMPONENTS) {
        offset = skipBsonStream(bytes, view, offset)
      }
      if (mask & MASK_SUPPORT) {
        if (offset + 1 > bytes.length) throw new Error('Truncated LPF block support')
        offset += 1
      }
      let filler = 0
      if (mask & MASK_FILLER) {
        if (offset + 2 > bytes.length) throw new Error('Truncated LPF block filler')
        filler = view.getUint16(offset, false) & 0x7fff
        offset += 2
      }
      let rotation = 0
      if (mask & MASK_ROTATION) {
        if (offset + 1 > bytes.length) throw new Error('Truncated LPF block rotation')
        rotation = bytes[offset] & 63
        offset += 1
      }
      if (mask & MASK_FLUID) {
        if (offset + 5 > bytes.length) throw new Error('Truncated LPF fluid entry')
        const fid = view.getInt32(offset, false)
        const level = view.getInt8(offset + 4)
        offset += 5
        const fname = fluidPalette.get(fid)
        if (fname === undefined) throw new Error(`Unknown LPF fluid palette id: ${fid}`)
        if (!isAir(fname) && level > 0) {
          parsedFluids.push({ x: gx, y: gy, z: gz, name: fname, level })
        }
      }

      if (!isAir(bname)) {
        parsedBlocks.push({ x: gx, y: gy, z: gz, name: bname, rotation, filler })
      }
    }

    if (offset + 2 > bytes.length) throw new Error('Truncated LPF entity count')
    const entCount = view.getUint16(offset, false)
    offset += 2
    for (let e = 0; e < entCount; e++) {
      offset = skipBsonStream(bytes, view, offset)
    }
  }

  return buildVolume([ax, ay, az], parsedBlocks, parsedFluids)
}

function isLikelyJson(bytes: Uint8Array): boolean {
  let i = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)
  ) {
    i++
  }
  return i < bytes.length && bytes[i] === 0x7b // '{'
}

/** Parse a Hytale `.prefab.json` (v8) or `.lpf` (v22) file into a HytaleVolume. */
export async function readPrefab(buf: ArrayBuffer | Uint8Array): Promise<HytaleVolume> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  if (!bytes.length) throw new Error('Empty prefab buffer')
  if (isLikelyJson(bytes)) return parsePrefabJson(bytes)
  if (bytes.length >= 2) {
    const ver = (bytes[0] << 8) | bytes[1]
    if (ver === LPF_VERSION) return parseLpf(bytes)
  }
  throw new Error('Unrecognized prefab format (expected .prefab.json v8 or .lpf v22)')
}
