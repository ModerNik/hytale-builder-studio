// Lightweight pure-Node random-access ZIP/ZIP64 reader for large archives (e.g. 3.94 GB Assets.zip)
// and slim Hytale render packs. Indexes only the Central Directory in memory and reads/inflates
// individual entries on demand via byte ranges without loading the archive into RAM.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'fs'
import { resolve } from 'path'
import { inflateRawSync } from 'zlib'

const EOCD_SIG = 0x06054b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const ZIP64_EOCD_SIG = 0x06064b50
const CENTRAL_DIR_SIG = 0x02014b50
const LOCAL_HEADER_SIG = 0x04034b50
const MAX_EOCD_SCAN = 65557 // 22-byte EOCD + 65535-byte max comment
const MAX_CACHED_ARCHIVES = 16
const MAX_CENTRAL_DIR_BYTES = 128 * 1024 * 1024
const DEFAULT_MAX_ENTRY_BYTES = 128 * 1024 * 1024
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

function toSafeZipInt(v: bigint, label: string, zipPath: string): number {
  if (v < 0n || v > MAX_SAFE_BIGINT) {
    throw new Error(`ZIP64 ${label} exceeds safe integer bounds in ${zipPath}`)
  }
  return Number(v)
}

export interface ZipCentralEntry {
  name: string
  method: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

interface CachedIndex {
  size: number
  mtimeMs: number
  entries: Map<string, ZipCentralEntry>
}

const indexCache = new Map<string, CachedIndex>()

function readAt(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, offset + total)
    if (n <= 0) throw new Error(`Unexpected EOF while reading ZIP at offset ${offset + total}`)
    total += n
  }
  return buf
}

function parseZip64Extra(
  extra: Buffer,
  uncompressedSize: number,
  compressedSize: number,
  localHeaderOffset: number,
  zipPath: string
): { uncompressedSize: number; compressedSize: number; localHeaderOffset: number } {
  let off = 0
  while (off + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(off)
    const dataSize = extra.readUInt16LE(off + 2)
    off += 4
    if (off + dataSize > extra.length) break
    if (headerId === 0x0001) {
      let p = off
      let u = uncompressedSize
      let c = compressedSize
      let l = localHeaderOffset
      if (u === 0xffffffff && p + 8 <= off + dataSize) {
        u = toSafeZipInt(extra.readBigUInt64LE(p), 'uncompressed size', zipPath)
        p += 8
      }
      if (c === 0xffffffff && p + 8 <= off + dataSize) {
        c = toSafeZipInt(extra.readBigUInt64LE(p), 'compressed size', zipPath)
        p += 8
      }
      if (l === 0xffffffff && p + 8 <= off + dataSize) {
        l = toSafeZipInt(extra.readBigUInt64LE(p), 'local header offset', zipPath)
      }
      return { uncompressedSize: u, compressedSize: c, localHeaderOffset: l }
    }
    off += dataSize
  }
  return { uncompressedSize, compressedSize, localHeaderOffset }
}

function buildIndex(zipPath: string, fileSize: number): Map<string, ZipCentralEntry> {
  if (fileSize < 22) throw new Error(`Not a valid ZIP archive (too small): ${zipPath}`)
  const fd = openSync(zipPath, 'r')
  try {
    const tailLen = Math.min(fileSize, MAX_EOCD_SCAN)
    const tailStart = fileSize - tailLen
    const tail = readAt(fd, tailStart, tailLen)

    let eocdPos = -1
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        const commentLen = tail.readUInt16LE(i + 20)
        if (i + 22 + commentLen === tailLen) {
          eocdPos = i
          break
        }
      }
    }
    if (eocdPos < 0) throw new Error(`Missing ZIP end-of-central-directory: ${zipPath}`)

    let cdSize = tail.readUInt32LE(eocdPos + 12)
    let cdOffset = tail.readUInt32LE(eocdPos + 16)
    const eocdEntries = tail.readUInt16LE(eocdPos + 10)
    const eocdFileOffset = tailStart + eocdPos

    if (
      (eocdEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
      eocdFileOffset >= 20
    ) {
      const locator = readAt(fd, eocdFileOffset - 20, 20)
      if (locator.readUInt32LE(0) === ZIP64_LOCATOR_SIG) {
        const zip64Offset = toSafeZipInt(locator.readBigUInt64LE(8), 'EOCD offset', zipPath)
        if (zip64Offset < 0 || zip64Offset + 56 > fileSize) {
          throw new Error(`Invalid ZIP64 end-of-central-directory bounds: ${zipPath}`)
        }
        const z64 = readAt(fd, zip64Offset, 56)
        if (z64.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
          throw new Error(`Corrupt ZIP64 end-of-central-directory: ${zipPath}`)
        }
        cdSize = toSafeZipInt(z64.readBigUInt64LE(40), 'central directory size', zipPath)
        cdOffset = toSafeZipInt(z64.readBigUInt64LE(48), 'central directory offset', zipPath)
      }
    }

    if (
      !Number.isSafeInteger(cdOffset) ||
      !Number.isSafeInteger(cdSize) ||
      !Number.isSafeInteger(cdOffset + cdSize) ||
      cdOffset < 0 ||
      cdSize < 0 ||
      cdOffset + cdSize > fileSize
    ) {
      throw new Error(`Invalid ZIP central directory bounds: ${zipPath}`)
    }
    if (cdSize > MAX_CENTRAL_DIR_BYTES) {
      throw new Error(`ZIP central directory exceeds ${MAX_CENTRAL_DIR_BYTES} bytes: ${zipPath}`)
    }

    const cd = readAt(fd, cdOffset, cdSize)
    const entries = new Map<string, ZipCentralEntry>()
    let p = 0
    while (p + 46 <= cd.length) {
      if (cd.readUInt32LE(p) !== CENTRAL_DIR_SIG) break
      const method = cd.readUInt16LE(p + 10)
      let compressedSize = cd.readUInt32LE(p + 20)
      let uncompressedSize = cd.readUInt32LE(p + 24)
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      let localHeaderOffset = cd.readUInt32LE(p + 42)
      const nameStart = p + 46
      const extraStart = nameStart + nameLen
      const next = extraStart + extraLen + commentLen
      if (next > cd.length) break

      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        const parsed = parseZip64Extra(
          cd.subarray(extraStart, extraStart + extraLen),
          uncompressedSize,
          compressedSize,
          localHeaderOffset,
          zipPath
        )
        uncompressedSize = parsed.uncompressedSize
        compressedSize = parsed.compressedSize
        localHeaderOffset = parsed.localHeaderOffset
      }

      if (
        !Number.isSafeInteger(compressedSize) ||
        !Number.isSafeInteger(uncompressedSize) ||
        !Number.isSafeInteger(localHeaderOffset) ||
        compressedSize < 0 ||
        uncompressedSize < 0 ||
        localHeaderOffset < 0 ||
        localHeaderOffset + 30 > fileSize
      ) {
        throw new Error(`Invalid ZIP entry bounds in ${zipPath}`)
      }

      const name = cd
        .subarray(nameStart, extraStart)
        .toString('utf8')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
      if (name && !name.endsWith('/')) {
        entries.set(name, {
          name,
          method,
          compressedSize,
          uncompressedSize,
          localHeaderOffset
        })
      }
      p = next
    }
    return entries
  } finally {
    closeSync(fd)
  }
}

function getIndex(zipPath: string): Map<string, ZipCentralEntry> {
  const full = resolve(zipPath)
  const st = statSync(full)
  const cached = indexCache.get(full)
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    // Refresh LRU order
    indexCache.delete(full)
    indexCache.set(full, cached)
    return cached.entries
  }
  const entries = buildIndex(full, st.size)
  indexCache.set(full, { size: st.size, mtimeMs: st.mtimeMs, entries })
  if (indexCache.size > MAX_CACHED_ARCHIVES) {
    indexCache.delete(indexCache.keys().next().value!)
  }
  return entries
}

export function clearZipCache(): void {
  indexCache.clear()
}

export function listZipEntries(zipPath: string): string[] {
  return [...getIndex(zipPath).keys()]
}

export function hasZipEntry(zipPath: string, entryName: string): boolean {
  const norm = entryName.replace(/\\/g, '/').replace(/^\/+/, '')
  return getIndex(zipPath).has(norm)
}

/** Reads and decompresses a single entry from `zipPath`, or returns null when absent. */
export function readZipEntry(
  zipPath: string,
  entryName: string,
  maxBytes = DEFAULT_MAX_ENTRY_BYTES
): Buffer | null {
  const norm = entryName.replace(/\\/g, '/').replace(/^\/+/, '')
  const entry = getIndex(zipPath).get(norm)
  if (!entry) return null

  const fd = openSync(resolve(zipPath), 'r')
  try {
    const fileSize = fstatSync(fd).size
    if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > fileSize) {
      throw new Error(`ZIP entry local header out of bounds for ${entry.name} in ${zipPath}`)
    }
    const lh = readAt(fd, entry.localHeaderOffset, 30)
    if (lh.readUInt32LE(0) !== LOCAL_HEADER_SIG) {
      throw new Error(`Invalid ZIP local header for ${entry.name} in ${zipPath}`)
    }
    const nameLen = lh.readUInt16LE(26)
    const extraLen = lh.readUInt16LE(28)
    const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen
    if (
      !Number.isSafeInteger(dataOffset) ||
      !Number.isSafeInteger(dataOffset + entry.compressedSize) ||
      dataOffset < 0 ||
      entry.compressedSize < 0 ||
      dataOffset + entry.compressedSize > fileSize
    ) {
      throw new Error(`ZIP entry data out of bounds for ${entry.name} in ${zipPath}`)
    }
    if (entry.method === 0) {
      if (entry.compressedSize > maxBytes) {
        throw new Error(`ZIP entry exceeds ${maxBytes} byte limit: ${entry.name}`)
      }
      return entry.compressedSize > 0
        ? readAt(fd, dataOffset, entry.compressedSize)
        : Buffer.alloc(0)
    }
    if (entry.method === 8) {
      if (entry.uncompressedSize > maxBytes || entry.compressedSize > maxBytes + 65536) {
        throw new Error(`ZIP entry exceeds ${maxBytes} byte limit: ${entry.name}`)
      }
      const raw =
        entry.compressedSize > 0 ? readAt(fd, dataOffset, entry.compressedSize) : Buffer.alloc(0)
      return inflateRawSync(raw, { maxOutputLength: maxBytes })
    }
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`)
  } finally {
    closeSync(fd)
  }
}
