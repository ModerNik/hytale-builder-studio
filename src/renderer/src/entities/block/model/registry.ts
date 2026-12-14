// Hytale blocks organized by namespace (Blocks, Furniture, Items, Tools), dynamic subcategories,
// and Hytale architectural shapes, plus state/rotation helpers.
import type { BlockInfo } from '@shared/api'
import { cellBlockId, formatCellState, parseCellState, type EditFluid } from '@shared/hytale-edits'
import { splitStateBlockId, stateBlockId, verifyRotation } from '@shared/hytale-math'

export type { BlockInfo, BlockProp, FluidInfo, HitboxBox } from '@shared/api'

export const NAMESPACES = [
  { id: 'starred', label: 'Starred' },
  { id: 'recent', label: 'Recent' },
  { id: 'all', label: 'All' },
  { id: 'blocks', label: 'Blocks' },
  { id: 'furniture', label: 'Furniture' },
  { id: 'items', label: 'Items' },
  { id: 'tools', label: 'Tools' }
] as const
/** The picker's chips; Starred, Recent and All are lists rather than a block's own namespace. */
export type NamespaceId = (typeof NAMESPACES)[number]['id']
export type Namespace = Exclude<NamespaceId, 'starred' | 'recent' | 'all'>
const isList = (id: string): boolean => id === 'starred' || id === 'recent' || id === 'all'

export const SHAPES = [
  { id: 'full', label: 'Full' },
  { id: 'stairs', label: 'Stairs' },
  { id: 'roof', label: 'Roof' },
  { id: 'half', label: 'Half' },
  { id: 'wall', label: 'Wall' },
  { id: 'fence', label: 'Fence' },
  { id: 'beam', label: 'Beam' },
  { id: 'door', label: 'Door' },
  { id: 'model', label: 'Model' },
  { id: 'other', label: 'Other' }
] as const
export type Shape = (typeof SHAPES)[number]['id']

export const SORTS = [
  { id: 'game', label: 'Game order' },
  { id: 'name', label: 'Name' },
  { id: 'color', label: 'Color' }
] as const
export type Sort = (typeof SORTS)[number]['id']

export interface SubcategoryOption {
  id: string // e.g. 'Blocks.Rocks'
  label: string // e.g. 'Rocks'
  count: number
}

const NAMESPACE_PREFIX: Record<string, Namespace> = {
  blocks: 'blocks',
  furniture: 'furniture',
  items: 'items',
  tool: 'tools',
  tools: 'tools'
}

function namespaceFromCategory(cat: string): Namespace | null {
  const head = cat.split('.')[0]?.toLowerCase() ?? ''
  return NAMESPACE_PREFIX[head] ?? null
}

/** Primary top-level namespace of a Hytale block from its catalog `categories`. */
export function namespaceOf(block: BlockInfo): Namespace {
  const cats = block.categories ?? []
  for (const c of cats) {
    const ns = namespaceFromCategory(c)
    if (ns) return ns
  }
  const id = block.id
  if (id.startsWith('Furniture_') || id.startsWith('Bench_')) return 'furniture'
  if (id.startsWith('Editor_') || id.startsWith('Debug_')) return 'tools'
  return 'blocks'
}

/** All top-level namespaces a block belongs to (a block may appear in multiple catalog categories). */
export function namespacesOf(block: BlockInfo): Namespace[] {
  const found = new Set<Namespace>()
  for (const c of block.categories ?? []) {
    const ns = namespaceFromCategory(c)
    if (ns) found.add(ns)
  }
  if (!found.size) found.add(namespaceOf(block))
  return [...found]
}

/** Human-readable subcategory label: `'Blocks.Rocks'` → `'Rocks'`, `'Tool.TechnicalBlocks'` → `'Technical Blocks'`. */
export function subcategoryLabel(category: string): string {
  const parts = category.split('.')
  const tail = parts.length > 1 ? parts.slice(1).join(' ') : parts[0]
  return tail
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
}

/** Sorted subcategory options for one namespace, derived dynamically from the loaded catalog. */
export function subcategoriesFor(blocks: BlockInfo[], namespace: string): SubcategoryOption[] {
  if (isList(namespace)) return []
  const counts = new Map<string, number>()
  for (const b of blocks) {
    for (const c of b.categories ?? []) {
      if (namespaceFromCategory(c) === namespace && c.includes('.')) {
        counts.set(c, (counts.get(c) ?? 0) + 1)
      }
    }
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, label: subcategoryLabel(id), count }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** The picker's architectural shape for a Hytale block. */
export function shapeOf(block: BlockInfo | string): Shape {
  const id = typeof block === 'string' ? cellBlockId(block) : block.id
  const drawType = typeof block === 'string' ? undefined : block.drawType
  const cats = typeof block === 'string' ? [] : (block.categories ?? [])
  const lower = id.toLowerCase()

  if (lower.includes('_stairs') || lower.endsWith('stairs')) return 'stairs'
  if (lower.includes('_roof') || lower.endsWith('roof')) return 'roof'
  if (lower.includes('_half') || lower.endsWith('_slab')) return 'half'
  if (
    cats.includes('Furniture.Doors') ||
    lower.includes('_door') ||
    lower.includes('_trapdoor') ||
    lower.includes('_gate')
  )
    return 'door'
  if (lower.includes('_fence')) return 'fence'
  if (lower.includes('_beam') || lower.includes('_pillar') || lower.includes('_column'))
    return 'beam'
  if (lower.includes('_wall')) return 'wall'
  if (drawType === 'Model' || drawType === 'CubeWithModel') return 'model'
  if (drawType === 'Cube' || !drawType) return 'full'
  return 'other'
}

/** Build a canonical cell-state string for a Hytale block selection (verifying `rot` against `variantRotation`). */
export function formatHytaleSelection(
  block: BlockInfo,
  opts: { state?: string; rot?: number; fluid?: EditFluid | null } = {}
): string {
  const stateName =
    opts.state && opts.state !== 'default' && block.states?.includes(opts.state) ? opts.state : null
  const name = stateBlockId(block.id, stateName)
  const rot = verifyRotation(opts.rot ?? 0, block.variantRotation)
  return formatCellState({ name, rot, fluid: opts.fluid ?? null }) ?? name
}

/** Parse a canonical cell-state string back into `{ baseId, state, rot, fluid }`. */
export function parseHytaleSelection(encoded: string): {
  baseId: string
  state: string
  rot: number
  fluid: EditFluid | null
} {
  const s = parseCellState(encoded)
  const { baseId, stateName } = splitStateBlockId(s.name)
  return {
    baseId,
    state: stateName ?? 'default',
    rot: s.rot ?? 0,
    fluid: s.fluid ?? null
  }
}

// colors by hue then lightness, grays after them by lightness, blocks of unknown color last
function colorKey(css: string | null): number[] {
  const [r, g, b] = css?.match(/\d+/g)?.map((v) => Number(v) / 255) ?? []
  if (b === undefined) return [2, 0]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d < 0.08) return [1, max]
  const hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [0, Math.round(hue * 2), max + min]
}

const byKey = (a: number[], b: number[]): number => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/** The blocks a picker shows: one namespace (or the starred, recent or all list) narrowed by subcategory,
 * search and shapes, then sorted. */
export function filterBlocks(
  blocks: BlockInfo[],
  {
    namespace,
    subcategory = 'all',
    shapes,
    search,
    recent,
    starred = [],
    sort = 'game',
    color
  }: {
    namespace: NamespaceId
    subcategory?: string
    shapes: Shape[]
    search: string
    recent: string[]
    starred?: string[]
    sort?: Sort
    color?: (id: string) => string | null
  }
): BlockInfo[] {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const pick = (ids: string[]): BlockInfo[] => ids.flatMap((id) => byId.get(id) ?? [])
  const scope =
    namespace === 'recent'
      ? pick(recent)
      : namespace === 'starred'
        ? pick(starred)
        : namespace === 'all'
          ? blocks
          : subcategory !== 'all'
            ? blocks.filter((b) => (b.categories ?? []).includes(subcategory))
            : blocks.filter((b) => namespacesOf(b).includes(namespace))
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = scope.filter((b) => {
    if (shapes.length && !shapes.includes(shapeOf(b))) return false
    const text = [b.id, b.label, b.set ?? '', b.group ?? '', ...(b.categories ?? [])]
      .join(' ')
      .toLowerCase()
      .replace(/[_.]/g, ' ')
    return words.every((w) => text.includes(w))
  })
  // Recent stays newest first whatever the sort
  if (namespace === 'recent' || sort === 'game') return shown
  if (sort === 'name') return [...shown].sort((a, b) => a.label.localeCompare(b.label))
  const keys = new Map(shown.map((b) => [b.id, colorKey(color?.(b.id) ?? null)]))
  return [...shown].sort((a, b) => byKey(keys.get(a.id)!, keys.get(b.id)!))
}
