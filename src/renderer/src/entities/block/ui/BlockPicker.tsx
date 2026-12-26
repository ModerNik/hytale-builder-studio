// The Hytale block picker: search, Variant and Sort menus, one namespace at a time with its subcategory
// dropdown, then the blocks as tiles in one grid.
import {
  memo,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type SyntheticEvent
} from 'react'
import { ArrowDownUp, Clock, Filter, SearchX, Search, Star } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import { Chip, RemovableChip } from '@/shared/ui/primitives/chip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { IconButton } from '@/shared/ui/primitives/icon-button'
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
  SORTS,
  filterBlocks,
  subcategoriesFor,
  type BlockInfo,
  type NamespaceId,
  type Shape,
  type Sort
} from '@/entities/block/model/registry'
import type { Painter } from '../model/icons'
import { BlockTile } from './BlockTile'

// tiles take only plain props, so a picker update (a selection) re-renders just the tiles it
// changes; clicks and focus are handled once on the grid (Recent's tiles also carry their own remove)
const Tile = memo(BlockTile)

const CHIP_ICON = { starred: Star, recent: Clock } as const
const trigger = 'relative size-(--density-control) data-[on=true]:text-primary-text'

export function BlockPicker({
  blocks,
  recent,
  starred,
  value,
  onChange,
  onForget,
  onClearRecent,
  icons,
  color,
  className
}: {
  blocks: BlockInfo[]
  /** Block ids for the Recent list, newest first. */
  recent: string[]
  /** Block ids for the Starred list. */
  starred: string[]
  /** The selected block's id. */
  value: string | null
  onChange: (block: BlockInfo) => void
  /** Removes a block from Recent. */
  onForget: (id: string) => void
  onClearRecent: () => void
  icons?: Painter
  color: (id: string) => string | null
  className?: string
}): ReactElement {
  const [search, setSearch] = useState('')
  const [namespace, setNamespace] = useState<NamespaceId>(recent.length ? 'recent' : 'blocks')
  const [subcategory, setSubcategory] = useState<string>('all')
  const [shapes, setShapes] = useState<Shape[]>([])
  const [sort, setSort] = useState<Sort>('game')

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
        recent,
        starred,
        sort,
        color
      }),
    [blocks, namespace, activeSubcategory, shapes, search, recent, starred, sort, color]
  )

  const grid = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(0)
  const at = Math.min(focus, Math.max(shown.length - 1, 0))
  const inRecent = namespace === 'recent'
  const label = NAMESPACES.find((n) => n.id === namespace)!.label
  const tiles = (): NodeListOf<HTMLElement> | undefined =>
    grid.current?.querySelectorAll<HTMLElement>('[data-index]')

  // one tab stop: arrow keys move through the grid by its columns; Delete removes a Recent tile
  const move = (e: KeyboardEvent<HTMLDivElement>): void => {
    const n = shown.length
    if (!n || !grid.current) return
    if (inRecent && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault()
      onForget(shown[at].id)
      requestAnimationFrame(() => tiles()?.[Math.min(at, n - 2)]?.focus())
      return
    }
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
    tiles()?.[next]?.focus()
  }

  const tileAt = (e: SyntheticEvent): number => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>('[data-index]')
    return tile && e.currentTarget.contains(tile) ? Number(tile.dataset.index) : -1
  }

  const clearFilters = (): void => {
    setSearch('')
    setShapes([])
    setSubcategory('all')
  }

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex min-w-0 gap-1">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onClear={() => setSearch('')}
          leading={<Search aria-hidden="true" className="size-4 text-fg-muted" />}
          placeholder={namespace === 'all' ? 'Search all blocks' : `Search ${label}`}
          aria-label="Search blocks"
          className="min-w-0 flex-1"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label="Variant"
              variant="outline"
              data-on={shapes.length > 0}
              className={trigger}
            >
              <Filter aria-hidden="true" />
              {shapes.length > 0 && (
                <span className="absolute -end-1 -top-1 min-w-4 rounded-full bg-primary-solid px-1 text-[0.6875rem] leading-4 font-medium text-primary-on-solid tabular-nums">
                  {shapes.length}
                </span>
              )}
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Variant</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={!shapes.length}
              onCheckedChange={() => setShapes([])}
              onSelect={(e) => e.preventDefault()}
            >
              All
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {SHAPES.map((s) => (
              <DropdownMenuCheckboxItem
                key={s.id}
                checked={shapes.includes(s.id)}
                onCheckedChange={(on) =>
                  setShapes((all) => (on ? [...all, s.id] : all.filter((x) => x !== s.id)))
                }
                onSelect={(e) => e.preventDefault()}
              >
                {s.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label="Sort"
              variant="outline"
              data-on={sort !== 'game'}
              className={trigger}
            >
              <ArrowDownUp aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Sort</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={sort} onValueChange={(v) => setSort(v as Sort)}>
              {SORTS.map((s) => (
                <DropdownMenuRadioItem key={s.id} value={s.id} check>
                  {s.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <p className="px-2 py-1 text-xs text-fg-muted">Recent keeps last-used order</p>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div role="group" aria-label="Category" className="flex flex-wrap gap-1">
        {NAMESPACES.map((ns) => {
          const Icon = CHIP_ICON[ns.id as keyof typeof CHIP_ICON]
          return (
            <Chip
              key={ns.id}
              selected={namespace === ns.id}
              onClick={() => {
                setNamespace(ns.id)
                setSubcategory('all')
              }}
            >
              {/* inline: Chip puts its children in a text span */}
              {Icon && <Icon aria-hidden="true" className="me-1 inline" />}
              {ns.label}
            </Chip>
          )
        })}
      </div>
      {subcategories.length > 1 && (
        <Select value={activeSubcategory} onValueChange={setSubcategory}>
          <SelectTrigger size="sm" aria-label="Subcategory" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All {label}</SelectItem>
            {subcategories.map((sub) => (
              <SelectItem key={sub.id} value={sub.id}>
                {sub.label} ({sub.count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {shapes.length > 0 && (
        <div className="flex min-w-0 items-center gap-2">
          <RemovableChip onRemove={() => setShapes([])} removeLabel="Clear variants">
            {SHAPES.filter((s) => shapes.includes(s.id))
              .map((s) => s.label)
              .join(', ')}
          </RemovableChip>
          <span className="ms-auto shrink-0 text-xs text-fg-muted tabular-nums">
            {shown.length} blocks
          </span>
        </div>
      )}
      {inRecent && recent.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
          <span className="tabular-nums">{shown.length} blocks · last used first</span>
          <Button variant="link" size="xs" onClick={onClearRecent}>
            Clear recent
          </Button>
        </div>
      )}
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
              icons={icons}
              state={b.id}
              iconFile={b.icon}
              color={color(b.id)}
              selected={b.id === value}
              tabIndex={i === at ? 0 : -1}
              onRemove={inRecent ? () => onForget(b.id) : undefined}
              className="size-auto aspect-square"
            />
          ))}
        </div>
      ) : (
        <PickerEmpty
          kind={
            search || shapes.length || activeSubcategory !== 'all'
              ? 'filtered'
              : namespace === 'starred'
                ? 'starred'
                : inRecent
                  ? 'recent'
                  : 'filtered'
          }
          onClear={clearFilters}
        />
      )}
    </div>
  )
}

function PickerEmpty({
  kind,
  onClear
}: {
  kind: 'starred' | 'recent' | 'filtered'
  onClear: () => void
}): ReactElement {
  if (kind === 'starred')
    return (
      <EmptyState icon={Star} variant="no-results" title="No starred blocks">
        Star a block in its Block section to keep it here.
      </EmptyState>
    )
  if (kind === 'recent')
    return (
      <EmptyState icon={Clock} variant="no-results" title="No recent blocks">
        Blocks you place show here.
      </EmptyState>
    )
  return (
    <EmptyState
      icon={SearchX}
      variant="no-results"
      title="No blocks match"
      action={
        <Button size="sm" variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      }
    />
  )
}
