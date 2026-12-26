import {
  useId,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
  type SVGProps
} from 'react'
import {
  Bot,
  Brain,
  ChevronRight,
  Eye,
  Globe,
  Hammer,
  ListTodo,
  MessageCircle,
  Search,
  SquarePen,
  Terminal,
  Wrench
} from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { renderLabels } from '@/entities/build/model/workspace'
import { formatClock, formatElapsed, useElapsed } from '@/shared/ui/common/time'
import {
  liveLabel,
  stepKind,
  stepsSummary,
  thoughtLine,
  type Step,
  type StepKind,
  type StepStatus
} from '../model/steps'
import { useFold, type Fold } from '../model/useFold'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

export const STEP_ICON: Record<StepKind, Icon> = {
  thought: Brain,
  command: Terminal,
  edit: SquarePen,
  read: Eye,
  files: Search,
  code: Search,
  web: Globe,
  todo: ListTodo,
  plan: ListTodo,
  question: MessageCircle,
  agent: Bot,
  mcp: Wrench,
  other: Wrench
}

/** One line of what the assistant did: an icon, a label, and the time on hover. Opens when it has more to show. */
export function ActivityRow({
  icon: Icon,
  status = 'done',
  timestamp,
  trailing,
  open = false,
  onToggle,
  controls,
  label
}: {
  icon: Icon
  status?: StepStatus
  timestamp?: number
  trailing?: ReactNode
  open?: boolean
  onToggle?: () => void
  controls?: string
  label: ReactNode
}): ReactElement {
  return (
    <button
      type="button"
      aria-expanded={onToggle ? open : undefined}
      aria-controls={onToggle && open ? controls : undefined}
      disabled={!onToggle}
      onClick={onToggle}
      className="group/row focus-ring flex min-h-6 w-full min-w-0 items-center gap-1.5 rounded-md text-left text-sm text-fg-muted transition-colors duration-(--dur-fast) enabled:cursor-pointer enabled:hover:text-fg pointer-coarse:min-h-(--density-row)"
    >
      <span className="grid size-6 shrink-0 place-items-center">
        <Icon
          aria-hidden
          className={cn('size-4', status === 'error' ? 'text-danger-text' : 'opacity-70')}
        />
      </span>
      <span className={cn('min-w-0 truncate', status === 'running' && 'shimmer')}>{label}</span>
      {trailing}
      {onToggle && (
        <ChevronRight
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 opacity-0 transition duration-(--dur-base) group-hover/row:opacity-100 group-focus-visible/row:opacity-100 pointer-coarse:opacity-100',
            open && 'rotate-90 opacity-100'
          )}
        />
      )}
      {timestamp !== undefined && (
        <time
          dateTime={new Date(timestamp).toISOString()}
          className="ml-auto shrink-0 pl-2 text-xs tabular-nums opacity-0 transition-opacity duration-(--dur-fast) group-hover/row:opacity-100 group-focus-visible/row:opacity-100"
        >
          {formatClock(timestamp)}
        </time>
      )}
    </button>
  )
}

/** A thought's first line; opens to the whole of it. */
export function ThoughtRow({
  text,
  live = false,
  timestamp,
  fold,
  children
}: {
  text: string
  live?: boolean
  timestamp?: number
  fold?: Fold
  children: ReactNode
}): ReactElement {
  const { open, onToggle } = useFold(fold)
  const id = useId()
  return (
    <div className="min-w-0">
      <ActivityRow
        icon={Brain}
        status={live ? 'running' : 'done'}
        timestamp={timestamp}
        open={open}
        onToggle={onToggle}
        controls={id}
        label={open ? (live ? 'Thinking' : 'Thought') : thoughtLine(text) || 'Thinking'}
      />
      {open && (
        <div id={id} className="my-1 ml-7.5 max-h-96 overflow-y-auto text-fg-secondary">
          {children}
        </div>
      )}
    </div>
  )
}

/**
 * The steps between two replies in one row: a summary once they are over, the current step while they
 * run. Opens to the list, which scrolls inside itself until one of its steps is opened.
 */
export function StepGroup({
  steps,
  live = false,
  open,
  onToggle,
  images,
  children
}: {
  steps: readonly Step[]
  live?: boolean
  open: boolean
  onToggle: () => void
  images?: ReactNode
  children: ReactNode
}): ReactElement {
  const id = useId()
  const tools = steps.filter((s) => s.kind === 'tool')
  const last = tools.at(-1)
  const kinds = new Set(tools.map(stepKind))
  const failed = !!last?.error
  let label = stepsSummary(steps)
  let icon: Icon = tools.length ? (kinds.size > 1 ? Hammer : STEP_ICON[stepKind(last!)]) : Brain
  if (live) {
    const current = tools.findLast((t) => t.result === undefined) ?? (failed ? undefined : last)
    label = current ? liveLabel(current) : 'Thinking'
    icon = current ? STEP_ICON[stepKind(current)] : Brain
  }
  const thought = live ? steps.findLast((s) => s.kind === 'text') : undefined
  return (
    <div className="min-w-0">
      {thought && !open && (
        <p className="mb-1 line-clamp-4 pl-7.5 text-sm text-fg-muted">
          {thoughtLine(thought.text)}
        </p>
      )}
      <ActivityRow
        icon={icon}
        status={live ? 'running' : failed ? 'error' : 'done'}
        timestamp={steps.at(-1)?.timestamp}
        open={open}
        onToggle={onToggle}
        controls={id}
        label={
          <>
            {label}
            {!live && failed && <span className="sr-only">, the last step failed</span>}
          </>
        }
      />
      {open && (
        <div
          id={id}
          className="mt-0.5 flex max-h-[min(18rem,50dvh)] min-w-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto pl-4 has-[[aria-expanded=true]]:max-h-none"
        >
          {children}
        </div>
      )}
      {images}
    </div>
  )
}

/** The pictures a run of steps opened. One that cannot be loaded is left out. */
export function ViewedImages({
  images
}: {
  images: readonly { path: string; url: string }[]
}): ReactElement | null {
  const [broken, setBroken] = useState<readonly string[]>([])
  const shown = images.filter((i) => !broken.includes(i.url))
  if (!shown.length) return null
  return (
    <div className="mt-1 flex flex-wrap gap-1.5 pl-7.5">
      {shown.map(({ path, url }) => (
        <img
          key={url}
          src={url}
          alt={path.split(/[\\/]/).pop()}
          title={path}
          onError={() => setBroken((b) => [...b, url])}
          className="h-16 max-w-32 rounded-lg border border-border-default object-cover"
        />
      ))}
    </div>
  )
}

/** The renders the assistant shows: the first one large when it has no pair, each opening full size. */
export function ShownRenders({
  images,
  onOpen
}: {
  /** `label` is a picture's caption, which stays when the file is gone; its view names it by default. */
  images: readonly { path: string; url: string; label?: string }[]
  onOpen: (path: string) => void
}): ReactElement {
  const [broken, setBroken] = useState<readonly string[]>([])
  const names = renderLabels(images.map((i) => i.path))
  const named = images.map((image, i) => ({ ...image, name: image.label ?? names[i] }))
  const shown = named.filter((i) => !broken.includes(i.url))
  const captions = named.filter((i) => i.label && broken.includes(i.url))
  if (!shown.length && !captions.length)
    return <p className="text-sm text-fg-muted">These renders are no longer in out/</p>
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {shown.map(({ path, url, name: label }, i) => {
        const wide = i === 0 && shown.length % 2 === 1
        return (
          <button
            key={`${i}:${url}`}
            type="button"
            data-render={path}
            data-label={label}
            aria-label={`Open render: ${label}`}
            onClick={() => onOpen(path)}
            className={cn(
              'focus-ring relative cursor-pointer overflow-hidden rounded-xl border border-border-default bg-surface-viewer transition-colors duration-(--dur-fast) can-hover:border-border-strong',
              wide && 'col-span-2'
            )}
          >
            <img
              src={url}
              alt=""
              onError={() => setBroken((b) => [...b, url])}
              className={cn('w-full', wide ? 'h-64 object-contain' : 'h-36 object-cover')}
            />
            <span className="absolute start-1.5 bottom-1.5 max-w-[calc(100%-0.75rem)] truncate rounded-md bg-surface-overlay/90 px-1.5 py-0.5 text-xs text-fg-secondary">
              {label}
            </span>
          </button>
        )
      })}
      {captions.map(({ label }, i) => (
        <span key={i} className="col-span-2 text-fg-muted">
          {label}
        </span>
      ))}
    </div>
  )
}

const TURN_LINE = 'border-b border-border-subtle pt-1 pb-2 text-sm text-fg-muted tabular-nums'

/** Heads a running turn with its clock. */
export function WorkingLine({
  since,
  compacting = false
}: {
  since: number | undefined
  compacting?: boolean
}): ReactElement {
  const s = useElapsed(since)
  const verb = compacting ? 'Compacting' : 'Working'
  return (
    <div role="status" className={TURN_LINE}>
      {verb}
      {since === undefined || s < 1 ? '…' : <span aria-hidden> for {formatElapsed(s)}</span>}
    </div>
  )
}

/** Heads a finished turn: how long it worked, and the way to the steps it folded away. */
export function TurnFold({
  label,
  open,
  onToggle
}: {
  label: string
  open: boolean
  onToggle: () => void
}): ReactElement {
  return (
    <div className={TURN_LINE}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="focus-ring inline-flex cursor-pointer items-center gap-1 rounded-sm transition-colors duration-(--dur-fast) hover:text-fg"
      >
        {label}
        <ChevronRight
          aria-hidden
          className={cn('size-3.5 transition-transform duration-(--dur-base)', open && 'rotate-90')}
        />
      </button>
    </div>
  )
}

/** Ends a running turn while nothing else on screen moves. */
export function ThinkingRow({ label = 'Thinking' }: { label?: string }): ReactElement {
  return <ActivityRow icon={Brain} status="running" label={label} />
}
