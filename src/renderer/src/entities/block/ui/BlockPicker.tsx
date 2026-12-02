// The Hytale block picker: search, namespace chips, dynamic subcategory dropdown, shape chips, then tiles.
import {
  memo,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type SyntheticEvent
} from 'react'
import { SearchX, Search } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import { Chip } from '@/shared/ui/primitives/chip'
import { Input } from '@/shared/ui/primitives/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import {
  NAMESPACES,
  SHAPES,
  filterBlocks,
  subcategoriesFor,
  type BlockInfo,
  type Shape
} from '@/entities/block/model/registry'
import { BlockTile } from './BlockTile'

// tiles take only plain props, so a picker update (an icon batch, a selection) re-renders just the tiles it
// changes; clicks and focus are handled once on the grid
const Tile = memo(BlockTile)

export function BlockPicker({
  blocks,
  recent,
  value,
  onChange,
  icon,
  color,
  className
}: {
  blocks: BlockInfo[]
  /** Block ids for the Recent tab, in order. */
  recent: string[]
  /** The selected block's id. */
  value: string | null
  onChange: (block: BlockInfo) => void
  icon: (state: string) => string | undefined
  color: (id: string) => string | null
  className?: string
}): ReactElement {
  const [search, setSearch] = useState('')
  const [namespace, setNamespace] = useState<string>(recent.length ? 'recent' : 'blocks')
  const [subcategory, setSubcategory] = useState<string>('all')
  const [shapes, setShapes] = useState<Shape[]>([])

  const subcategories = useMemo(() => subcategoriesFor(blocks, namespace), [blocks, namespace])
  const activeSubcategory =
    subcategory !== 'all' && subcategories.some((s) => s.id === subcategory) ? subcategory : 'all'

  const shown = useMemo(
    () =>
      filterBlocks(blocks, {
        namespace,
        subcategory: activeSubcategory,
        shapes,
        search,
        recent
      }),
    [blocks, namespace, activeSubcategory, shapes, search, recent]
  )

  const grid = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(0)
  const at = Math.min(focus, Math.max(shown.length - 1, 0))

  // one tab stop: arrow keys move through the grid by its columns
  const move = (e: KeyboardEvent<HTMLDivElement>): void => {
    const n = shown.length
    if (!n || !grid.current) return
    const cols = getComputedStyle(grid.current).gridTemplateColumns.split(' ').length
    const rtl = getComputedStyle(grid.current).direction === 'rtl' ? -1 : 1
    const steps: Record<string, number> = {
      ArrowRight: rtl,
      ArrowLeft: -rtl,
      ArrowDown: cols,
      ArrowUp: -cols,
      Home: -n,
      End: n
    }
    const step = steps[e.key]
    if (step === undefined) return
    e.preventDefault()
    const next = Math.min(Math.max(at + step, 0), n - 1)
    setFocus(next)
    grid.current.querySelectorAll('button')[next]?.focus()
  }

  const tileAt = (e: SyntheticEvent): number => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>('[data-index]')
    return tile && e.currentTarget.contains(tile) ? Number(tile.dataset.index) : -1
  }

  const activeNsLabel = NAMESPACES.find((n) => n.id === namespace)?.label ?? 'Blocks'
  const searching = !!search.trim()

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onClear={() => setSearch('')}
        leading={<Search aria-hidden="true" className="size-4 text-fg-muted" />}
        placeholder="Search blocks, sets, categories"
        aria-label="Search blocks"
      />
      <div role="group" aria-label="Category" className="flex flex-wrap gap-1">
        {NAMESPACES.map((ns) => (
          <Chip
            key={ns.id}
            selected={namespace === ns.id}
            disabled={searching}
            onClick={() => {
              setNamespace(ns.id)
              setSubcategory('all')
            }}
          >
            {ns.label}
          </Chip>
        ))}
      </div>
      {!searching && subcategories.length > 1 && (
        <Select value={activeSubcategory} onValueChange={setSubcategory}>
          <SelectTrigger size="sm" aria-label="Subcategory" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All {activeNsLabel}</SelectItem>
            {subcategories.map((sub) => (
              <SelectItem key={sub.id} value={sub.id}>
                {sub.label} ({sub.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <div role="group" aria-label="Shape" className="flex flex-wrap gap-1">
        {SHAPES.map((s) => (
          <Chip
            key={s.id}
            selected={shapes.includes(s.id)}
            onClick={() =>
              setShapes((all) =>
                all.includes(s.id) ? all.filter((x) => x !== s.id) : [...all, s.id]
              )
            }
          >
            {s.label}
          </Chip>
        ))}
      </div>
      {shown.length ? (
        <div
          ref={grid}
          role="group"
          aria-label="Blocks"
          onKeyDown={move}
          onClick={(e) => {
            const i = tileAt(e)
            if (i >= 0) onChange(shown[i])
          }}
          onFocus={(e) => {
            const i = tileAt(e)
            if (i >= 0) setFocus(i)
          }}
          className="grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1"
        >
          {shown.map((b, i) => (
            <Tile
              key={b.id}
              data-index={i}
              label={b.label}
              icon={icon(b.id)}
              color={color(b.id)}
              selected={b.id === value}
              tabIndex={i === at ? 0 : -1}
              className="size-auto aspect-square"
            />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={SearchX}
          variant="no-results"
          title={
            namespace === 'recent' && !search && !shapes.length
              ? 'No recent blocks'
              : 'No blocks match'
          }
          action={
            (search || shapes.length > 0 || activeSubcategory !== 'all') && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch('')
                  setShapes([])
                  setSubcategory('all')
                }}
              >
                Clear filters
              </Button>
            )
          }
        >
          {namespace === 'recent' && !search && !shapes.length
            ? 'Blocks you place and star show here.'
            : undefined}
        </EmptyState>
      )}
    </div>
  )
}
