import { useMemo, useState, type ReactElement } from 'react'
import { AlertTriangle, RotateCcw, Search } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { useCommandList, type ShortcutOverrides } from '@/shared/lib/commands'
import { formatKeysText } from '@/shared/lib/keys'
import { Button } from '@/shared/ui/primitives/button'
import { Input } from '@/shared/ui/primitives/input'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { SettingsPanel, SettingsSection } from '@/entities/settings/ui/Settings'
import {
  SCOPE_LABELS,
  categoryRank,
  computeAllConflicts,
  resolveConfigurableCommands,
  type CommandCatalogEntry,
  type ConfigurableCommand
} from '../model/catalog'
import { ShortcutRecorder } from './ShortcutRecorder'

type FilterMode = 'all' | 'customized' | 'conflicts'

export interface ShortcutsManagerProps {
  overrides: Readonly<ShortcutOverrides>
  onSetOverride: (id: string, keys: string | null, defaultKeys?: string) => void
  onResetOne: (id: string) => void
  onResetAll: () => void
  onUnbindConflicts?: (conflictIds: readonly string[]) => void
  catalog?: readonly CommandCatalogEntry[]
  disabled?: boolean
}

export function ShortcutsManager({
  overrides,
  onSetOverride,
  onResetOne,
  onResetAll,
  onUnbindConflicts,
  catalog,
  disabled = false
}: ShortcutsManagerProps): ReactElement {
  const liveCommands = useCommandList()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterMode>('all')

  const commands = useMemo(
    () => resolveConfigurableCommands(overrides, liveCommands, catalog),
    [overrides, liveCommands, catalog]
  )

  const conflictsById = useMemo(() => computeAllConflicts(commands), [commands])

  const customizedCount = useMemo(() => commands.filter((c) => c.customized).length, [commands])
  const conflictCount = conflictsById.size

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return commands.filter((c) => {
      if (filter === 'customized' && !c.customized) return false
      if (filter === 'conflicts' && !conflictsById.has(c.id)) return false
      if (!q) return true
      const haystack = [
        c.label,
        c.category,
        c.id,
        SCOPE_LABELS[c.scope],
        c.keys ? formatKeysText(c.keys) : '',
        c.keys ?? '',
        ...(c.keywords ?? [])
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [commands, filter, conflictsById, query])

  const groups = useMemo(() => {
    const map = new Map<string, ConfigurableCommand[]>()
    for (const cmd of filtered) {
      const list = map.get(cmd.category) ?? []
      list.push(cmd)
      map.set(cmd.category, list)
    }
    return [...map.entries()].sort(
      ([a], [b]) => categoryRank(a) - categoryRank(b) || a.localeCompare(b)
    )
  }, [filtered])

  const activeFilter: FilterMode =
    filter === 'conflicts' && conflictCount === 0
      ? 'all'
      : filter === 'customized' && customizedCount === 0
        ? 'all'
        : filter

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Filter shortcuts"
          placeholder="Search command, scope, or key…"
          leading={<Search aria-hidden="true" />}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery('')}
          className="min-w-56 flex-1"
        />
        <div role="group" aria-label="Filter shortcuts" className="flex items-center gap-1">
          <FilterChip active={activeFilter === 'all'} onClick={() => setFilter('all')}>
            All ({commands.length})
          </FilterChip>
          <FilterChip
            active={activeFilter === 'customized'}
            disabled={customizedCount === 0}
            onClick={() => setFilter('customized')}
          >
            Customized{customizedCount > 0 ? ` (${customizedCount})` : ''}
          </FilterChip>
          {conflictCount > 0 && (
            <FilterChip
              active={activeFilter === 'conflicts'}
              tone="warning"
              onClick={() => setFilter('conflicts')}
            >
              <AlertTriangle aria-hidden="true" className="size-3.5" />
              Conflicts ({conflictCount})
            </FilterChip>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || customizedCount === 0}
          onClick={onResetAll}
        >
          <RotateCcw aria-hidden="true" />
          Reset all
        </Button>
      </div>

      {conflictCount > 0 && (
        <InlineNotice tone="warning" className="text-sm">
          {conflictCount} {conflictCount === 1 ? 'shortcut conflicts' : 'shortcuts conflict'} with
          another command in an overlapping scope. Rebind or clear one side so the intended command
          fires.
        </InlineNotice>
      )}

      {groups.length === 0 ? (
        <EmptyState
          icon={Search}
          size="panel"
          title="No matching commands"
          action={
            <Button
              variant="outline"
              onClick={() => {
                setQuery('')
                setFilter('all')
              }}
            >
              Clear filter
            </Button>
          }
        >
          Nothing matched your current search or filter.
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-6">
          {groups.map(([category, items]) => (
            <SettingsSection
              key={category}
              id={`shortcuts-${category.toLowerCase().replace(/\s+/g, '-')}`}
              title={category}
            >
              <SettingsPanel>
                {items.map((cmd) => {
                  const conflicts = conflictsById.get(cmd.id) ?? []
                  return (
                    <div key={cmd.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-fg">{cmd.label}</span>
                            <span className="rounded-sm border border-border-subtle bg-surface-sunken px-1.5 py-0.5 text-2xs text-fg-muted">
                              {SCOPE_LABELS[cmd.scope]}
                            </span>
                            {cmd.customized && (
                              <span className="rounded-sm bg-primary-subtle px-1.5 py-0.5 text-2xs font-medium text-primary-text">
                                Customized
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 font-mono text-2xs text-fg-muted">{cmd.id}</p>
                        </div>
                        <ShortcutRecorder
                          label={cmd.label}
                          value={cmd.keys}
                          defaultValue={cmd.defaultKeys}
                          customized={cmd.customized}
                          hasConflict={conflicts.length > 0}
                          disabled={disabled}
                          onChange={(next) => onSetOverride(cmd.id, next, cmd.defaultKeys)}
                          onReset={() => onResetOne(cmd.id)}
                        />
                      </div>
                      {conflicts.length > 0 && (
                        <div
                          role="status"
                          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-border bg-warning-subtle/40 px-2.5 py-1.5 text-xs text-warning-text"
                        >
                          <span className="flex items-center gap-1.5">
                            <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                            <span>
                              Conflicts with{' '}
                              {conflicts
                                .map((c) => `${c.label} (${SCOPE_LABELS[c.scope]})`)
                                .join(', ')}
                            </span>
                          </span>
                          {onUnbindConflicts && !disabled && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-xs text-warning-text hover:bg-warning-subtle"
                              onClick={() => onUnbindConflicts(conflicts.map((c) => c.commandId))}
                            >
                              Unbind other
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </SettingsPanel>
            </SettingsSection>
          ))}
        </div>
      )}
    </div>
  )
}

function FilterChip({
  active,
  disabled,
  tone = 'neutral',
  onClick,
  children
}: {
  active: boolean
  disabled?: boolean
  tone?: 'neutral' | 'warning'
  onClick: () => void
  children: React.ReactNode
}): ReactElement {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-(--density-control-sm) items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors duration-fast ease-standard',
        tone === 'warning'
          ? active
            ? 'border-warning-border bg-warning-subtle text-warning-text'
            : 'border-warning-border/60 bg-transparent text-warning-text can-hover:hover:bg-warning-subtle/50'
          : active
            ? 'border-border-strong bg-surface-active text-fg'
            : 'border-border-subtle bg-transparent text-fg-secondary can-hover:hover:bg-surface-hover',
        'disabled:pointer-events-none disabled:opacity-45'
      )}
    >
      {children}
    </button>
  )
}
