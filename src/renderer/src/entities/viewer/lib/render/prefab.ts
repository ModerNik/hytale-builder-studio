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

const MAX_PALETTE = 65535

function growTyped<T extends Int32Array | Uint16Array | Uint8Array>(
  arr: T,
  used: number,
  nextLen: number
): T {
  const next = new (arr.constructor as new (len: number) => T)(nextLen)
  next.set(arr.subarray(0, used))
  return next
}

class BlockAccumulator {
  count = 0
  cap: number
  xs: Int32Array
  ys: Int32Array
  zs: Int32Array
  pids: Uint16Array
  rots: Uint8Array
  fills: Uint16Array
  readonly palette: string[] = [EMPTY_BLOCK]
  readonly palMap = new Map<string, number>([[EMPTY_BLOCK, 0]])
  minX = Infinity
  minY = Infinity
  minZ = Infinity
  maxX = -Infinity
  maxY = -Infinity
  maxZ = -Infinity

  constructor(initialCap = 256) {
    this.cap = Math.max(16, initialCap)
    this.xs = new Int32Array(this.cap)
    this.ys = new Int32Array(this.cap)
    this.zs = new Int32Array(this.cap)
    this.pids = new Uint16Array(this.cap)
    this.rots = new Uint8Array(this.cap)
    this.fills = new Uint16Array(this.cap)
  }

  intern(name: string): number {
    let pid = this.palMap.get(name)
    if (pid === undefined) {
      if (this.palette.length >= MAX_PALETTE) {
        throw new Error(`Prefab palette exceeds ${MAX_PALETTE} distinct block states`)
      }
      pid = this.palette.length
      this.palette.push(name)
      this.palMap.set(name, pid)
    }
    return pid
  }

  push(x: number, y: number, z: number, pid: number, rot: number, fill: number): void {
    const i = this.count
    if (i >= this.cap) {
      const next = this.cap * 2
      this.xs = growTyped(this.xs, i, next)
      this.ys = growTyped(this.ys, i, next)
      this.zs = growTyped(this.zs, i, next)
      this.pids = growTyped(this.pids, i, next)
      this.rots = growTyped(this.rots, i, next)
      this.fills = growTyped(this.fills, i, next)
      this.cap = next
    }
    this.xs[i] = x
    this.ys[i] = y
    this.zs[i] = z
    this.pids[i] = pid
    this.rots[i] = rot
    this.fills[i] = fill
    this.count = i + 1
    if (x < this.minX) this.minX = x
    if (y < this.minY) this.minY = y
    if (z < this.minZ) this.minZ = z
    if (x > this.maxX) this.maxX = x
    if (y > this.maxY) this.maxY = y
    if (z > this.maxZ) this.maxZ = z
  }
}

class FluidAccumulator {
  count = 0
  cap = 0
  xs = new Int32Array(0)
  ys = new Int32Array(0)
  zs = new Int32Array(0)
  fids = new Uint8Array(0)
  levels = new Uint8Array(0)
  readonly palette: string[] = [EMPTY_BLOCK]
  readonly palMap = new Map<string, number>([[EMPTY_BLOCK, 0]])
  minX = Infinity
  minY = Infinity
  minZ = Infinity
  maxX = -Infinity
  maxY = -Infinity
  maxZ = -Infinity

  intern(name: string): number {
    let fid = this.palMap.get(name)
    if (fid === undefined) {
      fid = this.palette.length
      this.palette.push(name)
      this.palMap.set(name, fid)
    }
    return fid
  }

  push(x: number, y: number, z: number, fid: number, level: number): void {
    const i = this.count
    if (i >= this.cap) {
      const next = this.cap === 0 ? 64 : this.cap * 2
      this.xs = growTyped(this.xs, i, next)
      this.ys = growTyped(this.ys, i, next)
      this.zs = growTyped(this.zs, i, next)
      this.fids = growTyped(this.fids, i, next)
      this.levels = growTyped(this.levels, i, next)
      this.cap = next
    }
    this.xs[i] = x
    this.ys[i] = y
    this.zs[i] = z
    this.fids[i] = fid & 0xff
    this.levels[i] = level & 0xff
    this.count = i + 1
    if (x < this.minX) this.minX = x
    if (y < this.minY) this.minY = y
    if (z < this.minZ) this.minZ = z
    if (x > this.maxX) this.maxX = x
    if (y > this.maxY) this.maxY = y
    if (z > this.maxZ) this.maxZ = z
  }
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

function finalizeVolume(
  anchor: Vec3,
  bAcc: BlockAccumulator,
  fAcc: FluidAccumulator
): HytaleVolume {
  if (!bAcc.count && !fAcc.count) {
    return createVolume([1, 1, 1], anchor, anchor)
  }

  const minX = Math.min(bAcc.minX, fAcc.minX)
  const minY = Math.min(bAcc.minY, fAcc.minY)
  const minZ = Math.min(bAcc.minZ, fAcc.minZ)
  const maxX = Math.max(bAcc.maxX, fAcc.maxX)
  const maxY = Math.max(bAcc.maxY, fAcc.maxY)
  const maxZ = Math.max(bAcc.maxZ, fAcc.maxZ)

  const sx = maxX - minX + 1
  const sy = maxY - minY + 1
  const sz = maxZ - minZ + 1
  const len = sx * sy * sz
  if (
    sx > MAX_DIM ||
    sy > MAX_DIM ||
    sz > MAX_DIM ||
    !Number.isSafeInteger(len) ||
    len > MAX_CELLS
  ) {
    throw new Error(
      `Prefab bounds (${sx}x${sy}x${sz}) exceed safety limit (${MAX_DIM}/axis, ${MAX_CELLS} cells)`
    )
  }

  const blocks = new Uint16Array(len)
  const rotations = new Uint8Array(len)
  const fillers = new Uint16Array(len)
  const { xs, ys, zs, pids, rots, fills, count } = bAcc
  for (let i = 0; i < count; i++) {
    const idx = ((ys[i] - minY) * sz + (zs[i] - minZ)) * sx + (xs[i] - minX)
    const pid = pids[i]
    blocks[idx] = pid
    rotations[idx] = pid === 0 ? 0 : rots[i]
    fillers[idx] = pid === 0 ? 0 : fills[i]
  }

  const vol: HytaleVolume = {
    min: [minX, minY, minZ],
    size: [sx, sy, sz],
    anchor: [...anchor],
    palette: bAcc.palette,
    blocks,
    rotations,
    fillers
  }

  if (fAcc.count) {
    const fluidIds = new Uint8Array(len)
    const fluidLevels = new Uint8Array(len)
    const { xs: fxs, ys: fys, zs: fzs, fids, levels, count: fCount } = fAcc
    for (let i = 0; i < fCount; i++) {
      const idx = ((fys[i] - minY) * sz + (fzs[i] - minZ)) * sx + (fxs[i] - minX)
      fluidIds[idx] = fids[i]
      fluidLevels[idx] = levels[i]
    }
    vol.fluidPalette = fAcc.palette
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

  const bAcc = new BlockAccumulator(Math.min(rawBlocks.length, 65536))
  for (let i = 0; i < rawBlocks.length; i++) {
    const entry = rawBlocks[i]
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
    if (isAir(name)) continue
    const pid = bAcc.intern(name)
    const rotation = typeof b.rotation === 'number' ? b.rotation & 63 : 0
    const filler = typeof b.filler === 'number' ? b.filler & 0x7fff : 0
    bAcc.push(Math.trunc(x), Math.trunc(y), Math.trunc(z), pid, rotation, filler)
  }

  const fAcc = new FluidAccumulator()
  for (let i = 0; i < rawFluids.length; i++) {
    const entry = rawFluids[i]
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
    fAcc.push(Math.trunc(x), Math.trunc(y), Math.trunc(z), fAcc.intern(name), level)
  }

  return finalizeVolume([ax, ay, az], bAcc, fAcc)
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

  const bAcc = new BlockAccumulator(Math.min(Math.max(colCount * 4, 256), 65536))
  const fAcc = new FluidAccumulator()
  const bidToPid = new Map<number, number>()
  const fidToVolFid = new Map<number, number>()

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

      let pid = bidToPid.get(bid)
      if (pid === undefined) {
        const bname = blockPalette.get(bid)
        if (bname === undefined) throw new Error(`Unknown LPF block palette id: ${bid}`)
        pid = isAir(bname) ? 0 : bAcc.intern(bname)
        bidToPid.set(bid, pid)
      }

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
        let volFid = fidToVolFid.get(fid)
        if (volFid === undefined) {
          const fname = fluidPalette.get(fid)
          if (fname === undefined) throw new Error(`Unknown LPF fluid palette id: ${fid}`)
          volFid = isAir(fname) ? 0 : fAcc.intern(fname)
          fidToVolFid.set(fid, volFid)
        }
        if (volFid !== 0 && level > 0) {
          fAcc.push(gx, gy, gz, volFid, level)
        }
      }

      if (pid !== 0) {
        bAcc.push(gx, gy, gz, pid, rotation, filler)
      }
    }

    if (offset + 2 > bytes.length) throw new Error('Truncated LPF entity count')
    const entCount = view.getUint16(offset, false)
    offset += 2
    for (let e = 0; e < entCount; e++) {
      offset = skipBsonStream(bytes, view, offset)
    }
  }

  return finalizeVolume([ax, ay, az], bAcc, fAcc)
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
