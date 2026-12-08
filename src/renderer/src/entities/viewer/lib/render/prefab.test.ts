import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { inflateSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  EMPTY_BLOCK,
  blockAt,
  createVolume,
  fluidAt,
  grow,
  isAir,
  packFiller,
  readPrefab,
  resolveOrigin,
  setBlock,
  unpackFiller,
  type HytaleVolume
} from './prefab'

/** Build a valid big-endian Hytale `.lpf` v22 binary buffer matching BinaryPrefabBufferCodec.java. */
function buildTestLpf(spec: {
  anchor: [number, number, number]
  blockIdVersion?: number
  blocks: {
    x: number
    y: number
    z: number
    name: string
    rotation?: number
    filler?: number
    support?: number
    chance?: number
    componentsBsonLen?: number
    fluid?: { name: string; level: number }
  }[]
  columnEntityBsonLens?: { rx: number; rz: number; lens: number[] }[]
}): Uint8Array {
  const enc = new TextEncoder()
  const parts: number[] = []
  const pushU8 = (v: number): void => {
    parts.push(v & 0xff)
  }
  const pushU16 = (v: number): void => {
    parts.push((v >>> 8) & 0xff, v & 0xff)
  }
  const pushI16 = (v: number): void => pushU16(v & 0xffff)
  const pushI32 = (v: number): void => {
    parts.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff)
  }
  const pushF32 = (v: number): void => {
    const ab = new ArrayBuffer(4)
    new DataView(ab).setFloat32(0, v, false)
    for (const b of new Uint8Array(ab)) parts.push(b)
  }
  const pushUtf = (s: string): void => {
    const bytes = enc.encode(s)
    pushU16(bytes.length)
    for (const b of bytes) parts.push(b)
  }

  const blockNames: string[] = []
  const blockIds = new Map<string, number>()
  const fluidNames: string[] = []
  const fluidIds = new Map<string, number>()

  for (const b of spec.blocks) {
    if (!blockIds.has(b.name)) {
      blockIds.set(b.name, blockNames.length)
      blockNames.push(b.name)
    }
    if (b.fluid && !fluidIds.has(b.fluid.name)) {
      fluidIds.set(b.fluid.name, fluidNames.length + 1)
      fluidNames.push(b.fluid.name)
    }
  }

  const [ax, ay, az] = spec.anchor
  // Header: u16 version (22), i16 blockIdVersion, i32 anchorX/Y/Z
  pushU16(22)
  pushI16(spec.blockIdVersion ?? 11)
  pushI32(ax)
  pushI32(ay)
  pushI32(az)

  // Block palette
  pushI32(blockNames.length)
  for (const name of blockNames) {
    pushI32(blockIds.get(name)!)
    pushUtf(name)
  }

  // Fluid palette
  pushI32(fluidNames.length)
  for (const name of fluidNames) {
    pushI32(fluidIds.get(name)!)
    pushUtf(name)
  }

  // Group into anchor-relative columns
  const cols = new Map<string, { rx: number; rz: number; items: typeof spec.blocks }>()
  for (const b of spec.blocks) {
    const rx = b.x - ax
    const rz = b.z - az
    const key = `${rx},${rz}`
    let col = cols.get(key)
    if (!col) {
      col = { rx, rz, items: [] }
      cols.set(key, col)
    }
    col.items.push(b)
  }
  for (const ent of spec.columnEntityBsonLens ?? []) {
    const key = `${ent.rx},${ent.rz}`
    if (!cols.has(key)) cols.set(key, { rx: ent.rx, rz: ent.rz, items: [] })
  }

  pushI32(cols.size)
  for (const col of cols.values()) {
    const packedXZ = ((col.rx & 0xffff) << 16) | (col.rz & 0xffff)
    pushI32(packedXZ)
    pushI32(col.items.length)
    for (const b of col.items) {
      const ry = b.y - ay
      const bid = blockIds.get(b.name)!
      let mask = 0
      if (b.chance !== undefined) mask |= 1
      if (b.componentsBsonLen !== undefined) mask |= 2
      if (b.fluid) mask |= 4
      if (b.support) mask |= 8
      if (b.filler) mask |= 16
      if (b.rotation) mask |= 32
      pushI16(ry)
      pushI32(bid)
      pushU8(mask)
      if (mask & 1) pushF32(b.chance!)
      if (mask & 2) {
        pushU16(b.componentsBsonLen!)
        for (let i = 0; i < b.componentsBsonLen!; i++) pushU8(0)
      }
      if (mask & 8) pushU8(b.support!)
      if (mask & 16) pushU16(b.filler!)
      if (mask & 32) pushU8(b.rotation!)
      if (mask & 4) {
        pushI32(fluidIds.get(b.fluid!.name)!)
        pushU8(b.fluid!.level)
      }
    }
    const ent = spec.columnEntityBsonLens?.find((e) => e.rx === col.rx && e.rz === col.rz)
    const lens = ent?.lens ?? []
    pushU16(lens.length)
    for (const len of lens) {
      pushU16(len)
      for (let i = 0; i < len; i++) pushU8(0)
    }
  }
  return new Uint8Array(parts)
}

describe('HytaleVolume helpers', () => {
  const box = (): HytaleVolume => {
    const v = createVolume([2, 1, 2], [10, 60, -5], [0, 0, 0])
    setBlock(v, 10, 60, -5, 'Rock_Stone')
    setBlock(v, 11, 60, -4, 'Rock_Stone')
    return v
  }

  it('treats Empty and blank strings as air', () => {
    expect(isAir(EMPTY_BLOCK)).toBe(true)
    expect(isAir('')).toBe(true)
    expect(isAir('Rock_Stone')).toBe(false)
  })

  it('sets cells, adds new blocks to the palette, tracks rotation/filler, and keeps Empty at 0', () => {
    const v = box()
    expect(setBlock(v, 11, 60, -5, 'Wood_Oak_Stairs', 3, 0)).toBe(true)
    expect(v.palette).toEqual(['Empty', 'Rock_Stone', 'Wood_Oak_Stairs'])
    expect(v.rotations[1]).toBe(3)
    expect(setBlock(v, 10, 60, -4, 'Rock_Stone')).toBe(true)
    expect(setBlock(v, 10, 60, -5, 'Empty')).toBe(true)
    expect([...v.blocks]).toEqual([0, 2, 1, 1])
    expect(v.palette).toHaveLength(3)
    expect(setBlock(v, 12, 60, -5, 'Rock_Stone')).toBe(false)
    expect(blockAt(v, 12, 60, -5)).toBeNull()
  })

  it('grows around new cells with a margin and preserves blocks, rotations, and fillers', () => {
    const v = box()
    const filler = packFiller(1, 0, 0)
    setBlock(v, 11, 60, -5, 'Furniture_Door', 2, filler)
    const g = grow(v, [[13, 59, -5]], 1)
    expect(g.min).toEqual([10, 58, -6])
    expect(g.size).toEqual([5, 3, 3])
    expect(g.palette).toBe(v.palette)
    expect(blockAt(g, 10, 60, -5)).toBe('Rock_Stone')
    expect(blockAt(g, 11, 60, -5)).toBe('Furniture_Door')
    expect(resolveOrigin(g, 11, 60, -5)).toEqual([10, 60, -5])
    expect(blockAt(g, 13, 59, -5)).toBe('Empty')
    expect(setBlock(g, 13, 59, -5, 'Rock_Stone')).toBe(true)
  })

  it('grows across large cell batches without call-stack overflow and enforces MAX_DIM / MAX_CELLS', () => {
    const v = createVolume([2, 2, 2], [0, 0, 0])
    const many: [number, number, number][] = []
    for (let i = 0; i < 150_000; i++) many.push([i % 10, (i >>> 4) % 10, (i >>> 8) % 10])
    const g = grow(v, many, 1)
    expect(g.size).toEqual([12, 12, 12])
    expect(() => grow(v, [[5000, 0, 0]], 0)).toThrow(/exceed safety limit/)
  })

  it('packs and unpacks signed 5-bit FillerBlockUtil offsets cleanly', () => {
    for (const vec of [
      [0, 0, 0],
      [1, 2, -1],
      [-16, 15, -8],
      [15, -16, 15]
    ] as const) {
      expect(unpackFiller(packFiller(vec[0], vec[1], vec[2]))).toEqual([...vec])
    }
  })
})

describe('readPrefab (.prefab.json v8 & .lpf v22)', () => {
  it('parses .prefab.json v8 with rotations, fillers, fluids, negative coords, and chance prefixes', async () => {
    const fillerUp = packFiller(0, 1, 0)
    const json = JSON.stringify({
      version: 8,
      blockIdVersion: 11,
      anchorX: -2,
      anchorY: 0,
      anchorZ: -1,
      blocks: [
        { x: -2, y: 0, z: -1, name: 'Rock_Stone' },
        { x: -1, y: 0, z: -1, name: '75%Wood_Softwood_Stairs', rotation: 2 },
        { x: 0, y: 0, z: 0, name: 'Furniture_Crude_Door', rotation: 1 },
        { x: 0, y: 1, z: 0, name: 'Furniture_Crude_Door', rotation: 1, filler: fillerUp }
      ],
      fluids: [
        { x: -2, y: 1, z: -1, name: 'Water_Source', level: 8 },
        { x: -1, y: 0, z: -1, name: 'Water', level: 5 }
      ]
    })
    // Prepend UTF-8 BOM to verify BOM stripping
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(json)])
    const vol = await readPrefab(bytes)

    expect(vol.anchor).toEqual([-2, 0, -1])
    expect(vol.min).toEqual([-2, 0, -1])
    expect(vol.size).toEqual([3, 2, 2])
    expect(blockAt(vol, -2, 0, -1)).toBe('Rock_Stone')
    expect(blockAt(vol, -1, 0, -1)).toBe('Wood_Softwood_Stairs')
    expect(blockAt(vol, 0, 1, 0)).toBe('Furniture_Crude_Door')
    expect(resolveOrigin(vol, 0, 1, 0)).toEqual([0, 0, 0])
    expect(fluidAt(vol, -2, 1, -1)).toEqual({ name: 'Water_Source', level: 8 })
    expect(fluidAt(vol, -1, 0, -1)).toEqual({ name: 'Water', level: 5 })
    expect(fluidAt(vol, 0, 0, 0)).toBeNull()
  })

  it('parses .lpf v22 binary with exact parity to .prefab.json (including BSON skipping & fluid carriers)', async () => {
    const fillerUp = packFiller(0, 1, 0)
    const lpf = buildTestLpf({
      anchor: [-2, 4, -3],
      blocks: [
        { x: -2, y: 4, z: -3, name: 'Rock_Stone', support: 3, componentsBsonLen: 12 },
        {
          x: -1,
          y: 4,
          z: -3,
          name: 'Wood_Softwood_Stairs',
          rotation: 17,
          chance: 0.5,
          fluid: { name: 'Water', level: 4 }
        },
        { x: 0, y: 4, z: -2, name: 'Furniture_Crude_Door', rotation: 3 },
        { x: 0, y: 5, z: -2, name: 'Furniture_Crude_Door', rotation: 3, filler: fillerUp },
        // Fluid-only Empty carrier cell
        { x: -2, y: 5, z: -3, name: 'Empty', fluid: { name: 'Water_Source', level: 8 } }
      ],
      columnEntityBsonLens: [{ rx: 0, rz: 0, lens: [8, 16] }]
    })

    const vol = await readPrefab(lpf)
    expect(vol.anchor).toEqual([-2, 4, -3])
    expect(vol.min).toEqual([-2, 4, -3])
    expect(vol.size).toEqual([3, 2, 2])
    expect(blockAt(vol, -2, 4, -3)).toBe('Rock_Stone')
    expect(blockAt(vol, -1, 4, -3)).toBe('Wood_Softwood_Stairs')
    const stairIdx = (0 * 2 + 0) * 3 + 1
    expect(vol.rotations[stairIdx]).toBe(17)
    expect(blockAt(vol, -2, 5, -3)).toBe('Empty')
    expect(fluidAt(vol, -2, 5, -3)).toEqual({ name: 'Water_Source', level: 8 })
    expect(fluidAt(vol, -1, 4, -3)).toEqual({ name: 'Water', level: 4 })
    expect(resolveOrigin(vol, 0, 5, -2)).toEqual([0, 4, -2])
  })

  it('rejects empty, unsupported versions, and unrecognized binary inputs', async () => {
    await expect(readPrefab(new Uint8Array())).rejects.toThrow('Empty prefab buffer')
    await expect(
      readPrefab(
        new TextEncoder().encode(JSON.stringify({ version: 7, anchorX: 0, anchorY: 0, anchorZ: 0 }))
      )
    ).rejects.toThrow('Unsupported .prefab.json version')
    await expect(readPrefab(new Uint8Array([0x00, 0x15, 0x00, 0x00]))).rejects.toThrow(
      'Unrecognized prefab format'
    )
  })

  const assetsZip = 'D:/Games/Hytale/install/release/package/game/latest/Assets.zip'
  describe.skipIf(!existsSync(assetsZip))('vanilla Assets.zip .prefab.json corpus', () => {
    it('parses 50 real vanilla .prefab.json files cleanly from Assets.zip', async () => {
      const fd = openSync(assetsZip, 'r')
      try {
        const fileSize = statSync(assetsZip).size
        // Locate End of Central Directory (EOCD) in the last 66 KiB
        const tailLen = Math.min(fileSize, 66_000)
        const tail = Buffer.alloc(tailLen)
        readSync(fd, tail, 0, tailLen, fileSize - tailLen)
        let eocd = -1
        for (let i = tailLen - 22; i >= 0; i--) {
          if (tail.readUInt32LE(i) === 0x06054b50) {
            eocd = i
            break
          }
        }
        expect(eocd).toBeGreaterThanOrEqual(0)
        const cdSize = tail.readUInt32LE(eocd + 12)
        const cdOffset = tail.readUInt32LE(eocd + 16)
        // Support ZIP64 EOCD locator when cdOffset === 0xffffffff
        let realCdOffset = cdOffset
        let realCdSize = cdSize
        if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
          const loc = eocd - 20
          expect(tail.readUInt32LE(loc)).toBe(0x07064b50)
          const zip64Off = Number(tail.readBigUInt64LE(loc + 8))
          const z64 = Buffer.alloc(56)
          readSync(fd, z64, 0, 56, zip64Off)
          realCdSize = Number(z64.readBigUInt64LE(40))
          realCdOffset = Number(z64.readBigUInt64LE(48))
        }

        const cd = Buffer.alloc(realCdSize)
        readSync(fd, cd, 0, realCdSize, realCdOffset)
        const entries: {
          name: string
          method: number
          compSize: number
          localOffset: number
        }[] = []
        let pos = 0
        while (pos + 46 <= cd.length) {
          if (cd.readUInt32LE(pos) !== 0x02014b50) break
          const method = cd.readUInt16LE(pos + 10)
          let compSize = cd.readUInt32LE(pos + 20)
          const uncompSize = cd.readUInt32LE(pos + 24)
          const nameLen = cd.readUInt16LE(pos + 28)
          const extraLen = cd.readUInt16LE(pos + 30)
          const commentLen = cd.readUInt16LE(pos + 32)
          let localOffset = cd.readUInt32LE(pos + 42)
          const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')

          if (localOffset === 0xffffffff || compSize === 0xffffffff) {
            let ep = pos + 46 + nameLen
            const end = ep + extraLen
            while (ep + 4 <= end) {
              const eid = cd.readUInt16LE(ep)
              const esz = cd.readUInt16LE(ep + 2)
              if (eid === 0x0001) {
                let f = ep + 4
                if (uncompSize === 0xffffffff) f += 8
                if (compSize === 0xffffffff) {
                  compSize = Number(cd.readBigUInt64LE(f))
                  f += 8
                }
                if (localOffset === 0xffffffff) {
                  localOffset = Number(cd.readBigUInt64LE(f))
                }
                break
              }
              ep += 4 + esz
            }
          }
          if (name.startsWith('Server/Prefabs/') && name.endsWith('.prefab.json')) {
            entries.push({ name, method, compSize, localOffset })
          }
          pos += 46 + nameLen + extraLen + commentLen
        }

        expect(entries.length).toBeGreaterThan(1000)
        // Sample 50 evenly spaced vanilla prefabs across the archive
        const step = Math.floor(entries.length / 50)
        let parsedCount = 0
        for (let i = 0; i < entries.length && parsedCount < 50; i += step) {
          const e = entries[i]
          const lfh = Buffer.alloc(30)
          readSync(fd, lfh, 0, 30, e.localOffset)
          const lNameLen = lfh.readUInt16LE(26)
          const lExtraLen = lfh.readUInt16LE(28)
          const dataStart = e.localOffset + 30 + lNameLen + lExtraLen
          const comp = Buffer.alloc(e.compSize)
          readSync(fd, comp, 0, e.compSize, dataStart)
          const raw = e.method === 0 ? new Uint8Array(comp) : inflateSync(new Uint8Array(comp))
          const vol = await readPrefab(raw)
          expect(vol.size[0]).toBeGreaterThan(0)
          expect(vol.size[1]).toBeGreaterThan(0)
          expect(vol.size[2]).toBeGreaterThan(0)
          parsedCount++
        }
        expect(parsedCount).toBe(50)
      } finally {
        closeSync(fd)
      }
    }, 30_000)
  })
})
