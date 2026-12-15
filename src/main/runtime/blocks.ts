// Hytale block catalog loader: reads `<pack>.catalog.json.z` sidecar via Node zlib
// (falling back to `catalog.json` inside the slim pack zip) with zero Python startup latency.
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { inflateSync } from 'zlib'
import type {
  BlockCatalog,
  BlockInfo,
  BlockProp,
  FluidInfo,
  HitboxBox,
  HytalePatchline
} from '@shared/api'
import { readZipEntry } from './zip-reader'

export interface RawHytaleFluid {
  id?: string
  maxLevel?: number
  opacity?: string
  drawType?: string
  requiresAlphaBlending?: boolean
}

export interface RawHytaleLight {
  red: number
  green: number
  blue: number
  radius: number
}

export interface RawHytaleBlock {
  id: string
  baseId: string
  stateName: string | null
  drawType: string
  opacity: string
  material: string
  requiresAlphaBlending?: boolean
  variantRotation?: string
  flipType?: string
  hitboxType?: string
  categories?: string[]
  set?: string | null
  group?: string | null
  icon?: string | null
  states?: string[]
  light?: RawHytaleLight | null
}

export interface HytaleCatalog {
  schemaVersion: number
  hytaleVersion: string
  patchline: string
  blockIdVersion: number
  blocks: Record<string, RawHytaleBlock>
  fluids?: Record<string, RawHytaleFluid>
  hitboxes?: Record<string, HitboxBox[]>
  connectedTemplates?: Record<string, unknown>
}

/** Sidecar path next to a cached slim pack zip (matches `tools/hytale_pack.py:catalog_sidecar_path`). */
export function catalogSidecarPath(packZip: string): string {
  return packZip.replace(/\.zip$/i, '.catalog.json.z')
}

/** Finds the active cached slim pack zip under `<cacheDir>/packs/` for `patchline`. */
export function findCachedPack(
  cacheDir: string,
  patchline: HytalePatchline | string,
  explicitPack = ''
): string | null {
  const custom = explicitPack.trim()
  if (custom && existsSync(custom)) return custom
  if (!cacheDir) return null
  const packsDir = join(cacheDir, 'packs')
  let names: string[]
  try {
    names = readdirSync(packsDir)
  } catch {
    return null
  }
  const escaped = patchline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^(?:vanilla|custom)-${escaped}(?:-[a-f0-9]+)?\\.zip$`, 'i')
  const matches = names
    .filter((n) => re.test(n))
    .map((n) => {
      const full = join(packsDir, n)
      let mtime = 0
      try {
        mtime = statSync(full).mtimeMs
      } catch {
        // ignore stat race
      }
      return { full, mtime, hasSidecar: existsSync(catalogSidecarPath(full)) }
    })
    .sort((a, b) => Number(b.hasSidecar) - Number(a.hasSidecar) || b.mtime - a.mtime)
  return matches[0]?.full ?? null
}

/** Resolves a readable catalog source (`.catalog.json.z` preferred, else `.zip`) for a cache dir + patchline. */
export function catalogSourcePath(
  cacheDir: string,
  patchline: HytalePatchline | string,
  explicitPack = ''
): string | null {
  const pack = findCachedPack(cacheDir, patchline, explicitPack)
  if (pack) {
    const sidecar = catalogSidecarPath(pack)
    if (existsSync(sidecar)) return sidecar
    return pack
  }
  if (!cacheDir) return null
  // Also check standalone sidecar if present without zip (e.g. unit test fixtures)
  const packsDir = join(cacheDir, 'packs')
  let names: string[]
  try {
    names = readdirSync(packsDir)
  } catch {
    return null
  }
  const escaped = patchline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^(?:vanilla|custom)-${escaped}(?:-[a-f0-9]+)?\\.catalog\\.json\\.z$`, 'i')
  const found = names
    .filter((n) => re.test(n))
    .map((n) => {
      const full = join(packsDir, n)
      return { full, mtime: statSync(full).mtimeMs }
    })
    .sort((a, b) => b.mtime - a.mtime)
  return found[0]?.full ?? null
}

const MAX_CATALOG_BYTES = 64 * 1024 * 1024

/** Reads a Hytale `catalog.json` from either a `.catalog.json.z` sidecar or a slim pack `.zip`. */
export function readHytaleCatalog(path: string, maxBytes = MAX_CATALOG_BYTES): HytaleCatalog {
  if (path.toLowerCase().endsWith('.zip')) {
    const raw = readZipEntry(path, 'catalog.json', maxBytes)
    if (!raw) throw new Error(`Pack archive is missing catalog.json: ${path}`)
    return JSON.parse(raw.toString('utf8')) as HytaleCatalog
  }
  const st = statSync(path)
  if (st.size > maxBytes) {
    throw new Error(`Catalog sidecar exceeds ${maxBytes} byte limit: ${path}`)
  }
  return JSON.parse(
    inflateSync(readFileSync(path), { maxOutputLength: maxBytes }).toString('utf8')
  ) as HytaleCatalog
}

function displayLabel(id: string): string {
  return id.replace(/_/g, ' ')
}

/** Converts a `HytaleCatalog` into `BlockInfo[]` (base blocks only, skipping `Empty` & synthesized state entries). */
export function blocksFromCatalog(catalog: HytaleCatalog): BlockInfo[] {
  const out: BlockInfo[] = []
  for (const raw of Object.values(catalog.blocks ?? {})) {
    if (!raw || raw.id === 'Empty' || raw.stateName !== null) continue
    const states = Array.isArray(raw.states) ? raw.states : []
    const props: BlockProp[] =
      states.length > 0 ? [{ name: 'state', type: 'enum', values: ['default', ...states] }] : []
    const defaults: Record<string, string> = states.length > 0 ? { state: 'default' } : {}
    out.push({
      id: raw.id,
      label: displayLabel(raw.id),
      props,
      defaults,
      baseId: raw.baseId,
      stateName: raw.stateName,
      drawType: raw.drawType,
      opacity: raw.opacity,
      material: raw.material,
      variantRotation: raw.variantRotation,
      flipType: raw.flipType,
      hitboxType: raw.hitboxType,
      categories: raw.categories,
      set: raw.set,
      group: raw.group,
      icon: raw.icon,
      states,
      light: raw.light ?? null
    })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** Converts a `HytaleCatalog`'s fluids table into sorted `FluidInfo[]` (excluding `Empty`). */
export function fluidsFromCatalog(catalog: HytaleCatalog): FluidInfo[] {
  const out: FluidInfo[] = []
  for (const [key, raw] of Object.entries(catalog.fluids ?? {})) {
    const id = raw?.id || key
    if (!id || id === 'Empty') continue
    const maxLevel =
      typeof raw?.maxLevel === 'number' && Number.isInteger(raw.maxLevel) && raw.maxLevel >= 1
        ? Math.min(8, raw.maxLevel)
        : 8
    out.push({ id, label: displayLabel(id), maxLevel })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** Normalizes a `HytaleCatalog`'s hitbox table into `Record<string, HitboxBox[]>`. */
export function hitboxesFromCatalog(catalog: HytaleCatalog): Record<string, HitboxBox[]> {
  const out: Record<string, HitboxBox[]> = {}
  for (const [name, raw] of Object.entries(catalog.hitboxes ?? {})) {
    if (!Array.isArray(raw)) continue
    const boxes: HitboxBox[] = []
    for (const item of raw) {
      if (Array.isArray(item) && item.length === 6 && item.every((n) => typeof n === 'number')) {
        boxes.push([item[0], item[1], item[2], item[3], item[4], item[5]])
      }
    }
    if (boxes.length) out[name] = boxes
  }
  return out
}

/** Converts a `HytaleCatalog` into the full editor payload (`blocks`, `fluids`, `hitboxes`). */
export function blockCatalogFromCatalog(catalog: HytaleCatalog): BlockCatalog {
  return {
    blocks: blocksFromCatalog(catalog),
    fluids: fluidsFromCatalog(catalog),
    hitboxes: hitboxesFromCatalog(catalog)
  }
}

/** Reads `block_colors.json` bytes directly from the active cached slim pack zip, or null if absent. */
export function readBlockColorsFromPack(
  cacheDir: string,
  patchline: HytalePatchline | string,
  explicitPack = ''
): Buffer | null {
  const pack = findCachedPack(cacheDir, patchline, explicitPack)
  if (!pack) return null
  try {
    return readZipEntry(pack, 'block_colors.json')
  } catch {
    return null
  }
}
