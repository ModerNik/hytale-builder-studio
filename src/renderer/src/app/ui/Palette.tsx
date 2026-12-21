// The command palette (Ctrl K): builds, running jobs, and registered contextual commands.
// Loaded on first open: cmdk and the store subscriptions below stay out of the boot path.
import type { ReactElement } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Square } from 'lucide-react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut
} from '@/shared/ui/primitives/command'
import { TabBadge } from '@/shared/ui/common/parts'
import { executeCommand, usePaletteCommands, type ResolvedCommand } from '@/shared/lib/commands'
import { formatKeysText } from '@/shared/lib/shortcuts'
import { useBuilds } from '@/entities/build/model/builds'
import { cancelJob, useJobs } from '@/entities/job/model/jobs'
import { useReview } from '@/entities/review/model/review'
import { STATE_LABEL, buildState } from '@/entities/build/model/gallery'

const CATEGORY_ORDER: readonly string[] = [
  'Workspace',
  'Build',
  'Agent',
  'Panels',
  'Screens',
  'Editor',
  'View',
  'Design log',
  'App',
  'Help'
]

function categoryRank(category: string): number {
  const idx = CATEGORY_ORDER.indexOf(category)
  return idx === -1 ? CATEGORY_ORDER.length : idx
}

function groupCommands(commands: readonly ResolvedCommand[]): [string, ResolvedCommand[]][] {
  const byCategory = new Map<string, ResolvedCommand[]>()
  for (const cmd of commands) {
    const list = byCategory.get(cmd.category) ?? []
    list.push(cmd)
    byCategory.set(cmd.category, list)
  }
  return [...byCategory.entries()]
    .sort(([a], [b]) => categoryRank(a) - categoryRank(b) || a.localeCompare(b))
    .map(([category, items]) => [
      category,
      [...items].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
    ])
}

export default function Palette({
  open,
  setOpen,
  current
}: {
  open: boolean
  setOpen: (o: boolean) => void
  current: string | null
}): ReactElement {
  const navigate = useNavigate()
  const builds = useBuilds().data ?? []
  const jobs = useJobs((s) => s.jobs)
  const drafts = useReview((s) => s.drafts)
  const commands = usePaletteCommands()
  const go = (f: () => void) => () => {
    setOpen(false)
    f()
  }
  const runCommand = (id: string) => () => {
    setOpen(false)
    executeCommand(id, 'palette')
  }
  const running = jobs.filter((j) => j.state === 'running')
  const busy = new Set(running.map((j) => j.spec.build))
  const reviews = new Set(
    Object.entries(drafts)
      .filter(([, d]) => d.requestId)
      .map(([b]) => b)
  )
  const labelOf = (id: string): string => builds.find((b) => b.name === id)?.displayName ?? id
  const currentLabel = current ? labelOf(current) : null
  const groups = groupCommands(commands)

  const renderGroup = (category: string, items: ResolvedCommand[]): ReactElement => {
    const heading = category === 'Build' && currentLabel ? currentLabel : category
    return (
      <CommandGroup key={category} heading={heading}>
        {items.map((cmd) => {
          const Icon = cmd.icon
          return (
            <CommandItem
              key={cmd.id}
              value={`${cmd.label} ${cmd.category} ${cmd.id} ${cmd.keywords.join(' ')}`}
              keywords={[...cmd.keywords]}
              disabled={!cmd.enabled}
              onSelect={runCommand(cmd.id)}
            >
              {Icon && <Icon aria-hidden="true" />}
              <span className="truncate">{cmd.label}</span>
              {typeof cmd.badge === 'number' && cmd.badge > 0 && (
                <TabBadge badge={cmd.badge} tone="attention" />
              )}
              {typeof cmd.badge === 'string' && (
                <span className="shrink-0 text-xs text-fg-muted">{cmd.badge}</span>
              )}
              {cmd.keys && <CommandShortcut>{formatKeysText(cmd.keys)}</CommandShortcut>}
            </CommandItem>
          )
        })}
      </CommandGroup>
    )
  }

  const primaryCategories = new Set(['Workspace', 'Build', 'Agent'])
  const primaryGroups = groups.filter(([cat]) => primaryCategories.has(cat))
  const secondaryGroups = groups.filter(([cat]) => !primaryCategories.has(cat))

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="Search builds or run a command" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        {primaryGroups.map(([category, items]) => renderGroup(category, items))}
        {running.length > 0 && (
          <CommandGroup heading="Running">
            {running.map((j) => (
              <CommandItem key={j.id} onSelect={go(() => cancelJob(j.id))}>
                <Square aria-hidden="true" />
                Stop build activity: {labelOf(j.spec.build)}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        <CommandGroup heading="Builds">
          {builds.map((b) => {
            const state = STATE_LABEL[buildState(b, busy, reviews)]
            const display = b.displayName || b.name
            return (
              <CommandItem
                key={b.name}
                value={`${display} ${b.name} ${state} ${b.status[0] ?? ''}`}
                onSelect={go(() => void navigate({ to: '/build/$name', params: { name: b.name } }))}
              >
                <span className="truncate font-medium">{display}</span>
                <span className="shrink-0 text-fg-muted">· {state}</span>
              </CommandItem>
            )
          })}
        </CommandGroup>
        {secondaryGroups.map(([category, items]) => renderGroup(category, items))}
      </CommandList>
    </CommandDialog>
  )
}
