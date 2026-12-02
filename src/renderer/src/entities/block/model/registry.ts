// Hytale blocks organized by namespace (Blocks, Furniture, Items, Tools), dynamic subcategories,
// and Hytale architectural shapes, plus state/rotation helpers.
import type { BlockInfo } from '@shared/api'
import {
  cellBlockId,
  formatCellState,
  parseCellState,
  type EditFluid
} from '@shared/hytale-edits'
import { splitStateBlockId, stateBlockId, verifyRotation } from '@shared/hytale-math'

export type { BlockInfo, BlockProp, FluidInfo, HitboxBox } from '@shared/api'

export const NAMESPACES = [
  { id: 'recent', label: 'Recent' },
  { id: 'blocks', label: 'Blocks' },
  { id: 'furniture', label: 'Furniture' },
  { id: 'items', label: 'Items' },
  { id: 'tools', label: 'Tools' }
] as const
export type Namespace = Exclude<(typeof NAMESPACES)[number]['id'], 'recent'>

export const SHAPES = [
  { id: 'full', label: 'Full' },
  { id: 'stairs', label: 'Stairs' },
  { id: 'roof', label: 'Roof' },
  { id: 'half', label: 'Half' },
  { id: 'wall', label: 'Wall' },
  { id: 'fence', label: 'Fence' },
  { id: 'beam', label: 'Beam' },
  { id: 'door', label: 'Door' },
  { id: 'model', label: 'Model' }
] as const
export type Shape = (typeof SHAPES)[number]['id'] | 'other'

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
  if (namespace === 'recent') return []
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
    opts.state && opts.state !== 'default' && block.states?.includes(opts.state)
      ? opts.state
      : null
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

/** The blocks a picker shows: search across all namespaces, or namespace + optional subcategory + shapes. */
export function filterBlocks(
  blocks: BlockInfo[],
  {
    namespace,
    subcategory = 'all',
    shapes,
    search,
    recent
  }: {
    namespace: string
    subcategory?: string
    shapes: Shape[]
    search: string
    recent: string[]
  }
): BlockInfo[] {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shaped = (b: BlockInfo): boolean => !shapes.length || shapes.includes(shapeOf(b))
  if (words.length) {
    return blocks.filter((b) => {
      const text = [
        b.id,
        b.label,
        b.set ?? '',
        b.group ?? '',
        ...(b.categories ?? [])
      ]
        .join(' ')
        .toLowerCase()
        .replace(/[_.]/g, ' ')
      return words.every((w) => text.includes(w)) && shaped(b)
    })
  }
  if (namespace === 'recent') {
    const byId = new Map(blocks.map((b) => [b.id, b]))
    return recent.flatMap((id) => byId.get(id) ?? []).filter(shaped)
  }
  return blocks.filter((b) => {
    if (!shaped(b)) return false
    if (subcategory && subcategory !== 'all') {
      return (b.categories ?? []).includes(subcategory)
    }
    return namespacesOf(b).includes(namespace as Namespace)
  })
}
