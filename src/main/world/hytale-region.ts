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
const MAX_BLOB_COUNT = 4096
const MAX_SEGMENT_SIZE = 1024 * 1024
const MAX_DECOMPRESSED_CHUNK_BYTES = 32 * 1024 * 1024
const MAX_BSON_DEPTH = 32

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
  if (count <= 0 || count > MAX_BLOB_COUNT) throw new Error(`invalid region blob count ${count}`)
  if (segment <= 0 || segment > MAX_SEGMENT_SIZE)
    throw new Error(`invalid region segment size ${segment}`)
  const headerEnd = 32 + count * 4
  if (headerEnd > region.byteLength) throw new Error('truncated region header')
  const idx = ((cz & 31) << 5) | (cx & 31)
  if (idx >= count) return null
  const first = view.getInt32(32 + idx * 4)
  if (first === 0) return null
  if (first < 0) throw new Error(`invalid region segment index ${first}`)
  const off = headerEnd + (first - 1) * segment
  if (!Number.isSafeInteger(off) || off < headerEnd || off + 8 > region.byteLength) {
    throw new Error('chunk offset out of bounds')
  }
  const rawLen = view.getInt32(off)
  const comp = view.getInt32(off + 4)
  if (rawLen < 0 || rawLen > MAX_DECOMPRESSED_CHUNK_BYTES) {
    throw new Error(`invalid chunk raw length ${rawLen}`)
  }
  if (comp <= 0 || !Number.isSafeInteger(off + 8 + comp) || off + 8 + comp > region.byteLength) {
    throw new Error('chunk compressed payload out of bounds')
  }
  const raw = zstdDecompressSync(region.subarray(off + 8, off + 8 + comp), {
    maxOutputLength: MAX_DECOMPRESSED_CHUNK_BYTES
  })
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
  if (pos + 2 > data.byteLength) throw new Error('truncated section palette header')
  const n = view.getUint16(pos)
  pos += 2
  const names = [AIR]
  const lut = new Uint16Array(kind === 3 ? 65536 : 256)
  const decoder = new TextDecoder()
  const idBytes = kind === 3 ? 2 : 1
  for (let e = 0; e < n; e++) {
    if (pos + idBytes + 2 > data.byteLength) throw new Error('truncated section palette entry')
    const iid = kind === 3 ? view.getUint16(pos) : data[pos]
    pos += idBytes
    const len = view.getUint16(pos)
    if (pos + 2 + len + 2 > data.byteLength) throw new Error('truncated section palette name')
    const name = decoder.decode(data.subarray(pos + 2, pos + 2 + len))
    pos += 2 + len + 2 // key, then the u16 count
    if (name !== AIR) {
      lut[iid] = names.length
      names.push(name)
    }
  }
  if (names.length === 1) return null
  const cellBytes = kind === 1 ? SECTION_CELLS / 2 : kind === 2 ? SECTION_CELLS : SECTION_CELLS * 2
  if (pos + cellBytes > data.byteLength) throw new Error('truncated section cell data')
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
  const doc = (start: number, array: boolean, depth: number): [Bson | unknown[], number] => {
    if (depth > MAX_BSON_DEPTH) throw new Error('BSON nesting depth exceeded')
    if (start < 0 || start + 5 > buf.byteLength) throw new Error('truncated BSON document')
    const size = view.getInt32(start, true)
    if (size < 5 || start + size > buf.byteLength) throw new Error('truncated BSON document')
    const end = start + size
    const limit = end - 1
    if (buf[limit] !== 0) throw new Error('unterminated BSON document')
    let pos = start + 4
    const out: Bson = {}
    const list: unknown[] = []
    while (pos < limit) {
      const type = buf[pos++]
      const nul = buf.indexOf(0, pos)
      if (nul < 0 || nul >= limit) throw new Error('unterminated BSON key')
      const key = decoder.decode(buf.subarray(pos, nul))
      pos = nul + 1
      let val: unknown
      switch (type) {
        case 0x01:
          if (pos + 8 > limit) throw new Error('truncated BSON double')
          val = view.getFloat64(pos, true)
          pos += 8
          break
        case 0x02: {
          if (pos + 4 > limit) throw new Error('truncated BSON string')
          const len = view.getInt32(pos, true)
          if (len < 1 || pos + 4 + len > limit) throw new Error('invalid BSON string length')
          val = decoder.decode(buf.subarray(pos + 4, pos + 3 + len))
          pos += 4 + len
          break
        }
        case 0x03:
        case 0x04:
          ;[val, pos] = doc(pos, type === 0x04, depth + 1)
          if (pos > limit) throw new Error('truncated BSON nested document')
          break
        case 0x05: {
          if (pos + 5 > limit) throw new Error('truncated BSON binary')
          const len = view.getInt32(pos, true)
          if (len < 0 || pos + 5 + len > limit) throw new Error('invalid BSON binary length')
          val = buf.subarray(pos + 5, pos + 5 + len)
          pos += 5 + len
          break
        }
        case 0x07:
          if (pos + 12 > limit) throw new Error('truncated BSON ObjectId')
          pos += 12
          break
        case 0x08:
          if (pos + 1 > limit) throw new Error('truncated BSON boolean')
          val = buf[pos++] !== 0
          break
        case 0x0a:
          val = null
          break
        case 0x10:
          if (pos + 4 > limit) throw new Error('truncated BSON int32')
          val = view.getInt32(pos, true)
          pos += 4
          break
        case 0x09:
        case 0x11:
        case 0x12:
          if (pos + 8 > limit) throw new Error('truncated BSON int64')
          val = Number(view.getBigInt64(pos, true))
          pos += 8
          break
        case 0x13:
          if (pos + 16 > limit) throw new Error('truncated BSON decimal128')
          pos += 16
          break
        default:
          throw new Error(`unsupported BSON type 0x${type.toString(16)}`)
      }
      if (array) list.push(val)
      else
        Object.defineProperty(out, key, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true
        })
    }
    if (pos !== limit) throw new Error('malformed BSON document length')
    return [array ? list : out, end]
  }
  return doc(0, false, 0)[0] as Bson
}
