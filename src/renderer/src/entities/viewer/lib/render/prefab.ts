// Hytale prefab volume model (.prefab.json v8 / .lpf v22).
// Full binary/JSON parsers are implemented in Session 5; this module holds the canonical
// HytaleVolume data structure and grid/filler helpers shared across the viewer and renderer.

export type Vec3 = [number, number, number]

export const EMPTY_BLOCK = 'Empty'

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
  const hi0 = v.min.map((m, i) => m + v.size[i] - 1)
  const min = v.min.map((m, i) => Math.min(m, ...cells.map((c) => c[i] - margin))) as Vec3
  const max = hi0.map((h, i) => Math.max(h, ...cells.map((c) => c[i] + margin)))
  const size = max.map((h, i) => h - min[i] + 1) as Vec3
  const len = size[0] * size[1] * size[2]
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

/** Parse a Hytale `.prefab.json` (v8) or `.lpf` (v22) file into a HytaleVolume. */
export async function readPrefab(_buf: ArrayBuffer | Uint8Array): Promise<HytaleVolume> {
  void _buf
  throw new Error('Hytale prefab parser (.prefab.json / .lpf) is implemented in Session 5')
}
