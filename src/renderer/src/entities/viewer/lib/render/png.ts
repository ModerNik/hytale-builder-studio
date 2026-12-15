// Minimal dependency-free pure-TS PNG decoder (using fflate.unzlibSync) used as a fallback
// when browser ImageBitmap / OffscreenCanvas APIs are unavailable (e.g. headless Node / Vitest).
import { unzlibSync } from 'fflate'

export interface DecodedPng {
  width: number
  height: number
  data: Uint8Array // RGBA, 4 bytes per pixel
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilter(
  raw: Uint8Array,
  offset: number,
  height: number,
  bpp: number,
  stride: number
): { pixels: Uint8Array; nextOffset: number } {
  const out = new Uint8Array(height * stride)
  let pos = offset
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const rowStart = y * stride
    const prevStart = (y - 1) * stride
    for (let i = 0; i < stride; i++) {
      const x = raw[pos++]
      const a = i >= bpp ? out[rowStart + i - bpp] : 0
      const b = y > 0 ? out[prevStart + i] : 0
      const c = y > 0 && i >= bpp ? out[prevStart + i - bpp] : 0
      let v = x
      if (filter === 1) v = x + a
      else if (filter === 2) v = x + b
      else if (filter === 3) v = x + ((a + b) >>> 1)
      else if (filter === 4) v = x + paeth(a, b, c)
      out[rowStart + i] = v & 0xff
    }
  }
  return { pixels: out, nextOffset: pos }
}

function readSample(
  row: Uint8Array,
  rowOffset: number,
  bitDepth: number,
  sampleIndex: number
): number {
  if (bitDepth === 8) return row[rowOffset + sampleIndex]
  if (bitDepth === 16) return row[rowOffset + sampleIndex * 2] // high byte
  const perByte = 8 / bitDepth
  const byte = row[rowOffset + Math.floor(sampleIndex / perByte)]
  const shift = 8 - bitDepth * ((sampleIndex % perByte) + 1)
  return (byte >>> shift) & ((1 << bitDepth) - 1)
}

function writeRgbaPixel(
  dst: Uint8Array,
  dstIdx: number,
  row: Uint8Array,
  rowOffset: number,
  px: number,
  colorType: number,
  bitDepth: number,
  palette: Uint8Array | null,
  trns: Uint8Array | null
): void {
  const scale = bitDepth < 8 ? 255 / ((1 << bitDepth) - 1) : 1
  if (colorType === 6) {
    // RGBA
    dst[dstIdx] = readSample(row, rowOffset, bitDepth, px * 4)
    dst[dstIdx + 1] = readSample(row, rowOffset, bitDepth, px * 4 + 1)
    dst[dstIdx + 2] = readSample(row, rowOffset, bitDepth, px * 4 + 2)
    dst[dstIdx + 3] = readSample(row, rowOffset, bitDepth, px * 4 + 3)
  } else if (colorType === 2) {
    // RGB
    const r = readSample(row, rowOffset, bitDepth, px * 3)
    const g = readSample(row, rowOffset, bitDepth, px * 3 + 1)
    const b = readSample(row, rowOffset, bitDepth, px * 3 + 2)
    let a = 255
    if (trns && trns.length >= 6) {
      const tr = bitDepth === 16 ? trns[0] : trns[1]
      const tg = bitDepth === 16 ? trns[2] : trns[3]
      const tb = bitDepth === 16 ? trns[4] : trns[5]
      if (r === tr && g === tg && b === tb) a = 0
    }
    dst[dstIdx] = r
    dst[dstIdx + 1] = g
    dst[dstIdx + 2] = b
    dst[dstIdx + 3] = a
  } else if (colorType === 3) {
    // Indexed palette
    const idx = readSample(row, rowOffset, bitDepth, px)
    if (palette && idx * 3 + 2 < palette.length) {
      dst[dstIdx] = palette[idx * 3]
      dst[dstIdx + 1] = palette[idx * 3 + 1]
      dst[dstIdx + 2] = palette[idx * 3 + 2]
      dst[dstIdx + 3] = trns && idx < trns.length ? trns[idx] : 255
    } else {
      dst[dstIdx + 3] = 255
    }
  } else if (colorType === 4) {
    // Grayscale + Alpha
    const g = readSample(row, rowOffset, bitDepth, px * 2)
    const a = readSample(row, rowOffset, bitDepth, px * 2 + 1)
    dst[dstIdx] = g
    dst[dstIdx + 1] = g
    dst[dstIdx + 2] = g
    dst[dstIdx + 3] = a
  } else if (colorType === 0) {
    // Grayscale
    const rawVal = readSample(row, rowOffset, bitDepth, px)
    const g = Math.round(rawVal * scale)
    let a = 255
    if (trns && trns.length >= 2) {
      const tg = bitDepth === 16 ? trns[0] : trns[1]
      if (rawVal === tg) a = 0
    }
    dst[dstIdx] = g
    dst[dstIdx + 1] = g
    dst[dstIdx + 2] = g
    dst[dstIdx + 3] = a
  }
}

const ADAM7: readonly [number, number, number, number][] = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2]
]

/** Decode a PNG byte buffer into RGBA8 pixels. */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 33) throw new Error('Truncated PNG')
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) throw new Error('Invalid PNG signature')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatParts: Uint8Array[] = []
  let idatTotal = 0

  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = view.getUint32(pos, false)
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > bytes.length) break
    if (type === 'IHDR') {
      width = view.getUint32(dataStart, false)
      height = view.getUint32(dataStart + 4, false)
      bitDepth = bytes[dataStart + 8]
      colorType = bytes[dataStart + 9]
      interlace = bytes[dataStart + 12]
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd)
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataStart, dataEnd)
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataEnd))
      idatTotal += len
    } else if (type === 'IEND') {
      break
    }
    pos = dataEnd + 4
  }

  if (!width || !height) throw new Error('PNG missing IHDR')
  const channels =
    colorType === 6
      ? 4
      : colorType === 2
        ? 3
        : colorType === 4
          ? 2
          : colorType === 0 || colorType === 3
            ? 1
            : 0
  if (!channels) throw new Error(`Unsupported PNG color type: ${colorType}`)

  const idat = new Uint8Array(idatTotal)
  let idatPos = 0
  for (const part of idatParts) {
    idat.set(part, idatPos)
    idatPos += part.length
  }
  const raw = unzlibSync(idat)
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8))
  const rgba = new Uint8Array(width * height * 4)

  if (interlace === 0) {
    const stride = Math.ceil((width * channels * bitDepth) / 8)
    const { pixels } = unfilter(raw, 0, height, bpp, stride)
    for (let y = 0; y < height; y++) {
      const rowOffset = y * stride
      for (let x = 0; x < width; x++) {
        writeRgbaPixel(
          rgba,
          (y * width + x) * 4,
          pixels,
          rowOffset,
          x,
          colorType,
          bitDepth,
          palette,
          trns
        )
      }
    }
  } else if (interlace === 1) {
    let rawPos = 0
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = Math.ceil((width - x0) / dx)
      const ph = Math.ceil((height - y0) / dy)
      if (pw <= 0 || ph <= 0) continue
      const stride = Math.ceil((pw * channels * bitDepth) / 8)
      const { pixels, nextOffset } = unfilter(raw, rawPos, ph, bpp, stride)
      rawPos = nextOffset
      for (let py = 0; py < ph; py++) {
        const rowOffset = py * stride
        const wy = y0 + py * dy
        for (let px = 0; px < pw; px++) {
          const wx = x0 + px * dx
          writeRgbaPixel(
            rgba,
            (wy * width + wx) * 4,
            pixels,
            rowOffset,
            px,
            colorType,
            bitDepth,
            palette,
            trns
          )
        }
      }
    }
  } else {
    throw new Error(`Unsupported PNG interlace method: ${interlace}`)
  }

  return { width, height, data: rgba }
}
