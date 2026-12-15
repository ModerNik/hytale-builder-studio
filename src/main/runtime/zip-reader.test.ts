import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { clearZipCache, hasZipEntry, listZipEntries, readZipEntry } from './zip-reader'

const temps: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'hy-zip-'))
  temps.push(d)
  return d
}

afterEach(() => {
  clearZipCache()
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true })
})

describe('zip-reader', () => {
  it('reads stored and deflated entries, lists entries, and invalidates cache on file updates', () => {
    const dir = tempDir()
    const zipPath = join(dir, 'sample.zip')
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const jsonBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, blocks: { Rock_Stone: {} } }))

    const archive = zipSync({
      'catalog.json': [jsonBytes, { level: 6 }],
      'Common/Icons/ItemsGenerated/Rock_Stone.png': [pngBytes, { level: 0 }]
    })
    writeFileSync(zipPath, archive)

    expect(listZipEntries(zipPath).sort()).toEqual([
      'Common/Icons/ItemsGenerated/Rock_Stone.png',
      'catalog.json'
    ])
    expect(hasZipEntry(zipPath, 'catalog.json')).toBe(true)
    expect(hasZipEntry(zipPath, 'missing.txt')).toBe(false)
    expect(readZipEntry(zipPath, 'catalog.json')?.toString('utf8')).toBe(jsonBytes.toString('utf8'))
    expect(
      Array.from(readZipEntry(zipPath, 'Common/Icons/ItemsGenerated/Rock_Stone.png')!)
    ).toEqual(Array.from(pngBytes))
    expect(readZipEntry(zipPath, 'does/not/exist')).toBeNull()

    // Rewrite archive with different size -> cache must refresh automatically
    const updated = zipSync({
      'catalog.json': [Buffer.from('{"updated":true}'), { level: 6 }],
      'extra.txt': [Buffer.from('hello hytale world'), { level: 0 }]
    })
    writeFileSync(zipPath, updated)
    expect(readZipEntry(zipPath, 'extra.txt')?.toString('utf8')).toBe('hello hytale world')
    expect(readZipEntry(zipPath, 'Common/Icons/ItemsGenerated/Rock_Stone.png')).toBeNull()
  })

  it('reads manifest.json and a real item icon PNG from local Hytale Assets.zip when installed', () => {
    const assetsZip = 'D:\\Games\\Hytale\\install\\release\\package\\game\\latest\\Assets.zip'
    if (!existsSync(assetsZip)) return

    const manifest = readZipEntry(assetsZip, 'manifest.json')
    expect(manifest).not.toBeNull()
    expect(JSON.parse(manifest!.toString('utf8'))).toMatchObject({
      Group: 'Hytale',
      Name: 'Hytale'
    })

    const icon = readZipEntry(assetsZip, 'Common/Icons/ItemsGenerated/Rock_Stone.png')
    expect(icon).not.toBeNull()
    // Valid PNG magic signature
    expect(icon!.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  })

  it('enforces entry decompression size limits even when ZIP header lies about uncompressedSize', () => {
    const dir = tempDir()
    const zipPath = join(dir, 'bomb.zip')
    const big = Buffer.alloc(64 * 1024, 0x41)
    const archive = Buffer.from(zipSync({ 'payload.txt': [big, { level: 9 }] }))

    // First verify normal limit check
    writeFileSync(zipPath, archive)
    expect(() => readZipEntry(zipPath, 'payload.txt', 1024)).toThrow('exceeds 1024 byte limit')

    // Now tamper with the Central Directory uncompressedSize field to claim only 16 bytes
    clearZipCache()
    const cdSig = Buffer.from([0x50, 0x4b, 0x01, 0x02])
    const cdPos = archive.indexOf(cdSig)
    expect(cdPos).toBeGreaterThanOrEqual(0)
    archive.writeUInt32LE(16, cdPos + 24)
    writeFileSync(zipPath, archive)
    expect(() => readZipEntry(zipPath, 'payload.txt', 1024)).toThrow()
  })

  it('rejects corrupt ZIP64 locator offsets out of bounds', () => {
    const dir = tempDir()
    const zipPath = join(dir, 'bad-z64.zip')
    const buf = Buffer.alloc(42)
    // Fake ZIP64 locator at offset 0 pointing to offset 0x0010_0000_0000_0000 (past EOF)
    buf.writeUInt32LE(0x07064b50, 0)
    buf.writeBigUInt64LE(0x0000001000000000n, 8)
    // EOCD at offset 20 with sentinel 0xffffffff cdOffset/cdSize
    buf.writeUInt32LE(0x06054b50, 20)
    buf.writeUInt16LE(0xffff, 30)
    buf.writeUInt32LE(0xffffffff, 32)
    buf.writeUInt32LE(0xffffffff, 36)
    writeFileSync(zipPath, buf)
    expect(() => listZipEntries(zipPath)).toThrow('ZIP64')
  })
})
