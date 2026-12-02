// Canonical compact cell-state encoding bridging Editor Layer strings and Section 2.3 edits.json v1.
// Verified: zero Hytale block or fluid IDs contain '@', ',', '=', or ':'.
import { splitStateBlockId, unpackRotation } from './hytale-math'

export const EMPTY_BLOCK = 'Empty'

export interface EditFluid {
  name: string
  level: number
}

export interface EditState {
  name: string
  rot?: number
  filler?: number
  support?: number
  fluid?: EditFluid | null
}

const LEGACY_AIR_RE = /^minecraft:(?:cave_|void_)?air$/

/** True when a block id represents an empty/air block. */
export function isEmptyBlockName(name: string | null | undefined): boolean {
  return !name || name === EMPTY_BLOCK || LEGACY_AIR_RE.test(name)
}

/** True when an encoded cell state has neither a solid block nor a non-empty fluid. */
export function isAirCell(encoded: string | null | undefined): boolean {
  if (!encoded) return true
  const s = parseCellState(encoded)
  return isEmptyBlockName(s.name) && (!s.fluid || isEmptyBlockName(s.fluid.name) || s.fluid.level <= 0)
}

/** Format a structured Hytale EditState into a canonical compact string (null for bare Empty). */
export function formatCellState(state: EditState): string | null {
  const emptyBlock = isEmptyBlockName(state.name)
  const name = emptyBlock ? EMPTY_BLOCK : state.name
  const rot = emptyBlock ? 0 : (state.rot ?? 0) & 63
  const filler = emptyBlock ? 0 : (state.filler ?? 0) & 0xffff
  const support = emptyBlock ? 0 : (state.support ?? 0) & 15
  const fluid =
    state.fluid && !isEmptyBlockName(state.fluid.name) && state.fluid.level > 0
      ? { name: state.fluid.name, level: Math.max(0, Math.min(8, Math.trunc(state.fluid.level))) }
      : state.fluid && isEmptyBlockName(state.fluid.name)
        ? { name: EMPTY_BLOCK, level: 0 }
        : null

  if (emptyBlock && !fluid) return null

  const parts: string[] = []
  if (rot !== 0) parts.push(`r=${rot}`)
  if (filler !== 0) parts.push(`f=${filler}`)
  if (support !== 0) parts.push(`s=${support}`)
  if (fluid) parts.push(`fl=${fluid.name}:${fluid.level}`)

  return parts.length ? `${name}@${parts.join(',')}` : name
}

/** Parse an encoded cell-state string (or null/undefined) into a normalized EditState. */
export function parseCellState(encoded: string | null | undefined): EditState {
  if (!encoded) return { name: EMPTY_BLOCK }
  const at = encoded.indexOf('@')
  const rawName = at < 0 ? encoded : encoded.slice(0, at)
  const name = isEmptyBlockName(rawName) ? EMPTY_BLOCK : rawName
  if (at < 0) return { name }

  let rot = 0
  let filler = 0
  let support = 0
  let fluid: EditFluid | null = null

  for (const part of encoded.slice(at + 1).split(',')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const k = part.slice(0, eq)
    const v = part.slice(eq + 1)
    if (k === 'r') {
      const n = Number(v)
      if (Number.isInteger(n) && n >= 0 && n < 64) rot = n
    } else if (k === 'f') {
      const n = Number(v)
      if (Number.isInteger(n) && n >= 0 && n <= 0xffff) filler = n
    } else if (k === 's') {
      const n = Number(v)
      if (Number.isInteger(n) && n >= 0 && n <= 15) support = n
    } else if (k === 'fl') {
      const colon = v.lastIndexOf(':')
      if (colon > 0) {
        const fname = v.slice(0, colon)
        const lvl = Number(v.slice(colon + 1))
        if (fname && Number.isInteger(lvl) && lvl >= 0 && lvl <= 8) {
          fluid = { name: fname, level: lvl }
        }
      }
    }
  }

  const out: EditState = { name }
  if (name !== EMPTY_BLOCK) {
    if (rot !== 0) out.rot = rot
    if (filler !== 0) out.filler = filler
    if (support !== 0) out.support = support
  }
  if (fluid) out.fluid = fluid
  return out
}

/** Extract the raw Hytale block ID from an encoded cell-state string (stripping `@...`). */
export function cellBlockId(encoded: string): string {
  const at = encoded.indexOf('@')
  const id = at < 0 ? encoded : encoded.slice(0, at)
  return isEmptyBlockName(id) ? EMPTY_BLOCK : id
}

/** Compact EditState suitable for `edits.json` v1 serialization (omits default-zero fields). */
export function compactEditState(state: EditState): EditState {
  const emptyBlock = isEmptyBlockName(state.name)
  const out: EditState = { name: emptyBlock ? EMPTY_BLOCK : state.name }
  if (!emptyBlock) {
    const rot = (state.rot ?? 0) & 63
    const filler = (state.filler ?? 0) & 0xffff
    const support = (state.support ?? 0) & 15
    if (rot !== 0) out.rot = rot
    if (filler !== 0) out.filler = filler
    if (support !== 0) out.support = support
  }
  if (state.fluid) {
    out.fluid = { name: state.fluid.name, level: state.fluid.level }
  }
  return out
}

/** Human-readable single-line label for HUDs, history entries, and review pins. */
export function cellDisplayLabel(encoded: string | null | undefined): string {
  if (!encoded) return EMPTY_BLOCK
  const s = parseCellState(encoded)
  const { baseId, stateName } = splitStateBlockId(s.name)
  const bits: string[] = []
  if (stateName) bits.push(stateName)
  if (s.rot) {
    const { yaw, pitch, roll } = unpackRotation(s.rot)
    if (pitch === 0 && roll === 0) bits.push(`${yaw * 90}°`)
    else if (roll === 0) bits.push(`${yaw * 90}°/${pitch * 90}°`)
    else bits.push(`${yaw * 90}°/${pitch * 90}°/${roll * 90}°`)
  }
  if (s.fluid && !isEmptyBlockName(s.fluid.name) && s.fluid.level > 0) {
    bits.push(s.fluid.level > 1 ? `${s.fluid.name} ${s.fluid.level}` : s.fluid.name)
  }
  if (isEmptyBlockName(s.name) && bits.length) return bits.join(' · ')
  return bits.length ? `${baseId} (${bits.join(', ')})` : baseId
}
