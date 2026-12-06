// Read-only decoder for Hytale world saves: `chunks/<rx>.<rz>.region.bin` (Hytale 0.7.7 IndexedStorageFile).
// Header: "HytaleIndexedStorage", BE i32 version 1, blob count (1024), segment size (4096); then blob count BE
// i32 first-segment numbers (1-based, 0 = no chunk). A blob is BE i32 raw length, i32 compressed length and one
// Zstd frame holding a BSON chunk. A region is 32x32 chunks of 32x32 blocks; a chunk is 10 sections of 32 (y 0..319)
// at Components.ChunkColumn.Sections[i].Components.{Block,Fluid}.Data. Mirrors the engine's hyb/savefile.py.
import { zstdDecompressSync } from 'zlib'

export const CHUNK = 32
export const SECTIONS = 10
export const HEIGHT = CHUNK * SECTIONS
export const REGION_BLOCKS = 32 * CHUNK
export const AIR = 'Empty'
const SECTION_CELLS = CHUNK * CHUNK * CHUNK
const MAGIC = 'HytaleIndexedStorage'

/** One decoded section palette: `ids` index into `names` ((y << 10) | (z << 5) | x), null = all `names[0]`. */
export interface SectionData {
  names: string[]
  ids: Uint16Array | null
}

/** A decoded chunk column: block and fluid sections bottom to top (null = empty section). */
export interface HytaleChunk {
  blocks: (SectionData | null)[]
  fluids: (SectionData | null)[]
}

/** The block name at chunk-local (x, y, z); `Empty` for air or out of range. */
export function blockAt(chunk: HytaleChunk, x: number, y: number, z: number): string {
  return cellAt(chunk.blocks, x, y, z)
}

/** The fluid name at chunk-local (x, y, z); `Empty` where there is none. */
export function fluidAt(chunk: HytaleChunk, x: number, y: number, z: number): string {
  return cellAt(chunk.fluids, x, y, z)
}

function cellAt(sections: (SectionData | null)[], x: number, y: number, z: number): string {
  if (y < 0 || y >= HEIGHT) return AIR
  const sec = sections[y >> 5]
  if (!sec) return AIR
  return sec.names[sec.ids ? sec.ids[((y & 31) << 10) | (z << 5) | x] : 0]
}

/** Whether section `i` of a chunk holds any block or fluid (cheap skip for column scans). */
export function sectionFilled(chunk: HytaleChunk, i: number): boolean {
  return !!(chunk.blocks[i] || chunk.fluids[i])
}

/** Chunk (cx, cz) decoded from a region file's bytes, or null when the chunk is absent. */
export function readRegionChunk(region: Uint8Array, cx: number, cz: number): HytaleChunk | null {
  const view = new DataView(region.buffer, region.byteOffset, region.byteLength)
  if (region.byteLength < 32 || String.fromCharCode(...region.subarray(0, 20)) !== MAGIC) {
    throw new Error('not a Hytale region file (bad magic)')
  }
  const version = view.getInt32(20)
  if (version !== 1) throw new Error(`unsupported region file version ${version}`)
  const count = view.getInt32(24)
  const segment = view.getInt32(28)
  const idx = ((cz & 31) << 5) | (cx & 31)
  if (idx >= count) return null
  const first = view.getInt32(32 + idx * 4)
  if (first === 0) return null
  const off = 32 + count * 4 + (first - 1) * segment
  const comp = view.getInt32(off + 4)
  const raw = zstdDecompressSync(region.subarray(off + 8, off + 8 + comp))
  return decodeChunk(readBson(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)))
}

type Bson = { [key: string]: unknown }

function decodeChunk(doc: Bson): HytaleChunk {
  const column = (doc.Components as Bson | undefined)?.ChunkColumn as Bson | undefined
  const sections = (column?.Sections as Bson[] | undefined) ?? []
  const blocks: (SectionData | null)[] = []
  const fluids: (SectionData | null)[] = []
  for (let i = 0; i < SECTIONS; i++) {
    const comps = (sections[i]?.Components as Bson | undefined) ?? {}
    blocks.push(sectionData((comps.Block as Bson | undefined)?.Data, 4))
    fluids.push(sectionData((comps.Fluid as Bson | undefined)?.Data, 0))
  }
  return { blocks, fluids }
}

/** A section palette (block data starts after an i32 migration version: skip = 4). */
function sectionData(data: unknown, skip: number): SectionData | null {
  if (!(data instanceof Uint8Array) || data.byteLength <= skip) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let pos = skip
  const kind = data[pos++]
  if (kind === 0) return null
  if (kind < 1 || kind > 3) throw new Error(`unknown section palette type ${kind}`)
  const n = view.getUint16(pos)
  pos += 2
  const names = [AIR]
  const lut = new Uint16Array(kind === 3 ? 65536 : 256)
  const decoder = new TextDecoder()
  for (let e = 0; e < n; e++) {
    const iid = kind === 3 ? view.getUint16(pos) : data[pos]
    pos += kind === 3 ? 2 : 1
    const len = view.getUint16(pos)
    const name = decoder.decode(data.subarray(pos + 2, pos + 2 + len))
    pos += 2 + len + 2 // key, then the u16 count
    if (name !== AIR) {
      lut[iid] = names.length
      names.push(name)
    }
  }
  if (names.length === 1) return null
  const ids = new Uint16Array(SECTION_CELLS)
  if (kind === 1) {
    for (let i = 0; i < SECTION_CELLS / 2; i++) {
      const b = data[pos + i]
      ids[2 * i] = lut[b >> 4]
      ids[2 * i + 1] = lut[b & 15]
    }
  } else if (kind === 2) {
    for (let i = 0; i < SECTION_CELLS; i++) ids[i] = lut[data[pos + i]]
  } else {
    for (let i = 0; i < SECTION_CELLS; i++) ids[i] = lut[view.getUint16(pos + i * 2)]
  }
  return { names, ids }
}

/** Minimal BSON reader: documents, arrays, binary (as Uint8Array views), strings and scalars. */
export function readBson(buf: Uint8Array): Bson {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const decoder = new TextDecoder()
  const doc = (start: number, array: boolean): [Bson | unknown[], number] => {
    const end = start + view.getInt32(start, true)
    if (end > buf.byteLength) throw new Error('truncated BSON document')
    let pos = start + 4
    const out: Bson = {}
    const list: unknown[] = []
    while (pos < end - 1) {
      const type = buf[pos++]
      const nul = buf.indexOf(0, pos)
      const key = decoder.decode(buf.subarray(pos, nul))
      pos = nul + 1
      let val: unknown
      switch (type) {
        case 0x01:
          val = view.getFloat64(pos, true)
          pos += 8
          break
        case 0x02: {
          const len = view.getInt32(pos, true)
          val = decoder.decode(buf.subarray(pos + 4, pos + 3 + len))
          pos += 4 + len
          break
        }
        case 0x03:
        case 0x04:
          ;[val, pos] = doc(pos, type === 0x04)
          break
        case 0x05: {
          const len = view.getInt32(pos, true)
          val = buf.subarray(pos + 5, pos + 5 + len)
          pos += 5 + len
          break
        }
        case 0x07:
          pos += 12
          break
        case 0x08:
          val = buf[pos++] !== 0
          break
        case 0x0a:
          val = null
          break
        case 0x10:
          val = view.getInt32(pos, true)
          pos += 4
          break
        case 0x09:
        case 0x11:
        case 0x12:
          val = Number(view.getBigInt64(pos, true))
          pos += 8
          break
        case 0x13:
          pos += 16
          break
        default:
          throw new Error(`unsupported BSON type 0x${type.toString(16)}`)
      }
      if (array) list.push(val)
      else out[key] = val
    }
    return [array ? list : out, end]
  }
  return doc(0, false)[0] as Bson
}
