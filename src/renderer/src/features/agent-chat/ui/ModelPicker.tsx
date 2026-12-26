import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { RadioGroup } from 'radix-ui'
import { Check, ChevronDown, Star, Zap } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandLoading
} from '@/shared/ui/primitives/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import { Tip } from '@/shared/ui/common/Tip'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { cn } from '@/shared/lib/utils'
import type { Effort, Provider } from '@shared/api'
import { effortLabel, modelKey, resolveAgentPrefs, type ModelPick } from '../model/agent'
import type { ProviderModels } from '../model/composer'
import { PROVIDER_TEXT } from '../model/providers'
import { ProviderIcon } from './ProviderIcon'

type Props = {
  provider: Provider
  current: ReturnType<typeof resolveAgentPrefs>
  providers: ProviderModels[]
  favorites: string[]
  onPick: (provider: Provider, pick: Partial<ModelPick>) => void
  onFavorite: (key: string) => void
  onSetUp: () => void
  /** The thread has begun, so another provider takes over its conversation. */
  started?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

const nameOf = ({ provider, current, providers }: Props): string =>
  providers.find((p) => p.provider === provider)?.models?.find((m) => m.value === current.model)
    ?.name ?? (current.model === 'sonnet' ? 'Sonnet' : (current.model ?? 'Choose a model'))

export function ModelPicker(props: Props): ReactElement {
  const { provider, current, open, onOpenChange } = props
  const name = nameOf(props)
  const effort = current.effort && effortLabel(current.effort)
  const speed = current.speeds.find((s) => s.value === current.speed)?.name
  const label = [PROVIDER_TEXT[provider].name, name, effort, speed].filter(Boolean).join(', ')
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={`Model: ${label}`}
            className="max-w-64 min-w-0 shrink justify-start gap-1.5 px-2 text-sm font-normal text-fg"
          >
            <ProviderIcon provider={provider} />
            <span className="min-w-0 truncate font-medium">{name}</span>
            {effort && (
              <span className="shrink-0 text-fg-secondary @max-[21rem]:hidden">{effort}</span>
            )}
            {speed && <Zap aria-hidden className="size-3 shrink-0 fill-current" />}
            <ChevronDown
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 text-fg-muted transition-transform duration-fast ease-standard motion-reduce:transition-none @max-[23rem]:hidden',
                open && 'rotate-180'
              )}
            />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        align="end"
        sideOffset={6}
        aria-label="Provider and model"
        className="w-132 overflow-hidden p-0 shadow-lg"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).querySelector('input')?.focus()
        }}
      >
        <Body {...props} name={name} />
      </PopoverContent>
    </Popover>
  )
}

function Body({
  provider,
  current,
  providers,
  favorites,
  onPick,
  onFavorite,
  onSetUp,
  started,
  onOpenChange,
  name
}: Props & { name: string }): ReactElement {
  const [rail, setRail] = useState<Provider | 'favorites'>(provider)
  const [query, setQuery] = useState('')
  const railRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const levelsRef = useRef<HTMLDivElement>(null)
  const toLevels = useRef(false) // a model was picked: focus goes to its levels once they show
  const focusChecked = (root: HTMLElement | null): void =>
    root?.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus()
  useEffect(() => {
    if (!toLevels.current) return
    toLevels.current = false
    focusChecked(levelsRef.current)
  }, [provider, current.model])

  const searching = !!query.trim()
  const rows = providers.flatMap((p) =>
    (p.models ?? [])
      .map((m) => ({ provider: p.provider, model: m, key: modelKey(p.provider, m.value) }))
      .filter(
        ({ key }) =>
          searching || (rail === 'favorites' ? favorites.includes(key) : rail === p.provider)
      )
  )
  const shown =
    searching || rail === 'favorites' ? undefined : providers.find((p) => p.provider === rail)
  const inUse = (p: Provider, model: string): boolean => p === provider && model === current.model

  const pick = (p: ProviderModels, model: string): void => {
    const next = resolveAgentPrefs(p.provider, { model }, p.models)
    if (inUse(p.provider, model) || !(next.efforts.length || next.speeds.length))
      onOpenChange(false)
    else toLevels.current = true
    if (!inUse(p.provider, model)) onPick(p.provider, { model })
  }
  const searchKeys = (e: KeyboardEvent<HTMLInputElement>): void => {
    const { selectionStart, selectionEnd, value } = e.currentTarget
    if (selectionStart !== selectionEnd || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'ArrowLeft' && selectionStart === 0) focusChecked(railRef.current)
    else if (e.key === 'ArrowRight' && selectionStart === value.length)
      focusChecked(levelsRef.current)
    else return
    e.preventDefault()
  }
  const toSearch =
    (arrow: 'ArrowLeft' | 'ArrowRight') =>
    (e: KeyboardEvent): void => {
      if (e.key !== arrow) return
      e.preventDefault()
      inputRef.current?.focus()
    }

  return (
    <>
      <div className="flex h-86 max-h-[60dvh] min-h-0 max-sm:h-104 max-sm:max-h-[70dvh]">
        <RadioGroup.Root
          ref={railRef}
          aria-label="Providers"
          orientation="vertical"
          value={searching ? '' : rail}
          onValueChange={(v) => {
            setRail(v as typeof rail)
            setQuery('')
          }}
          onKeyDown={toSearch('ArrowRight')}
          className="flex w-11 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border-subtle bg-surface-sunken p-1"
        >
          <RailItem value="favorites" label="Favorites">
            <Star aria-hidden className="size-4.5 fill-current" />
          </RailItem>
          <span aria-hidden className="mx-1.5 my-0.5 border-t border-border-subtle" />
          {providers.map((p) => (
            <RailItem
              key={p.provider}
              value={p.provider}
              label={
                PROVIDER_TEXT[p.provider].name + (p.check && !p.check.ok ? ' (not ready)' : '')
              }
              dimmed={p.check && !p.check.ok}
            >
              <ProviderIcon provider={p.provider} className="size-5" />
            </RailItem>
          ))}
        </RadioGroup.Root>
        <div className="flex min-w-0 flex-1 max-sm:flex-col">
          <Command
            key={rail}
            label="Models"
            // the row in use starts highlighted; another rail entry starts at its first row
            defaultValue={
              rows.some((r) => inUse(r.provider, r.model.value)) || rail === provider
                ? modelKey(provider, current.model ?? '')
                : undefined
            }
            className="min-w-0 flex-1 rounded-none"
          >
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={setQuery}
              onKeyDown={searchKeys}
              placeholder="Search models…"
            />
            <CommandList className="max-h-none min-h-0 flex-1 p-1">
              {rows.map(({ provider: p, model, key }) => {
                const starred = favorites.includes(key)
                const from = providers.find((x) => x.provider === p)!
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    keywords={[model.name, PROVIDER_TEXT[p].name]}
                    onSelect={() => pick(from, model.value)}
                    className="group/row pr-1"
                  >
                    <ProviderIcon provider={p} />
                    <span className="min-w-0 truncate" title={model.name}>
                      {model.name}
                      <span className="sr-only">, {PROVIDER_TEXT[p].name}</span>
                    </span>
                    {inUse(p, model.value) && (
                      <>
                        <Check aria-hidden className="size-3.5 text-primary-text" />
                        <span className="sr-only">in use</span>
                      </>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        starred
                          ? `Remove ${model.name} from favorites`
                          : `Add ${model.name} to favorites`
                      }
                      aria-pressed={starred}
                      className={cn(
                        'ml-auto',
                        !starred &&
                          'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100'
                      )}
                      onClick={(e) => {
                        e.stopPropagation()
                        onFavorite(key)
                      }}
                      onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}
                    >
                      <Star
                        aria-hidden
                        className={cn('size-3.5', starred && 'fill-current text-warning-text')}
                      />
                    </Button>
                  </CommandItem>
                )
              })}
              {shown && !shown.models && !shown.error && (!shown.check || shown.check.ok) ? (
                <CommandLoading />
              ) : shown?.check && !shown.check.ok ? (
                <div className="flex flex-col items-center gap-3 px-4 py-6 text-center text-sm text-fg-secondary">
                  <p className="wrap-anywhere">{shown.check.detail}</p>
                  <Button size="sm" onClick={onSetUp}>
                    Set up {PROVIDER_TEXT[shown.provider].name}
                  </Button>
                </div>
              ) : shown?.error ? (
                <p className="px-4 py-6 text-center text-sm wrap-anywhere text-danger-text">
                  Couldn’t load models. {errorMessage(shown.error)}
                </p>
              ) : (
                <CommandEmpty>
                  {searching
                    ? 'No models match.'
                    : rail === 'favorites'
                      ? 'Star a model to keep it here.'
                      : 'No models are available.'}
                </CommandEmpty>
              )}
            </CommandList>
            {started && rail !== provider && (
              <p className="border-t border-border-subtle px-3 py-2 text-xs text-fg-muted">
                Another provider continues this chat from your next message. It gets the
                conversation so far, shortened if it is long.
              </p>
            )}
          </Command>
          {current.efforts.length > 0 && (
            <div className="flex w-44 shrink-0 flex-col border-border-subtle max-sm:w-full max-sm:border-t sm:border-l">
              <div className="flex min-h-(--density-control) flex-col justify-center border-b border-border-subtle px-3 py-1">
                <span className="text-xs font-medium text-fg-secondary">Reasoning</span>
                <span className="truncate text-2xs text-fg-muted" title={name}>
                  {name}
                </span>
              </div>
              <RadioGroup.Root
                ref={levelsRef}
                aria-label={`Reasoning for ${name}`}
                orientation="vertical"
                value={current.effort ?? ''}
                onValueChange={(v) => onPick(provider, { effort: v as Effort })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onOpenChange(false)
                  else toSearch('ArrowLeft')(e)
                }}
                className="flex min-h-0 flex-col gap-0.5 overflow-y-auto p-1 max-sm:flex-row max-sm:flex-wrap"
              >
                {current.efforts.map((level) => (
                  <RadioGroup.Item
                    key={level}
                    value={level}
                    className="focus-ring flex min-h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm can-hover:hover:bg-surface-hover"
                  >
                    <span className="flex-1 truncate">{effortLabel(level)}</span>
                    {level === current.defaultEffort && (
                      <span
                        className={cn(
                          'text-xs text-fg-muted',
                          level === current.effort && 'sr-only'
                        )}
                      >
                        Default
                      </span>
                    )}
                    <RadioGroup.Indicator>
                      <Check aria-hidden className="size-3.5 text-primary-text" />
                    </RadioGroup.Indicator>
                  </RadioGroup.Item>
                ))}
              </RadioGroup.Root>
            </div>
          )}
        </div>
      </div>
      {current.speeds.length > 0 && (
        <div className="flex min-h-11 items-center gap-3 border-t border-border-subtle px-3 py-1.5">
          <span className="text-xs font-medium text-fg-secondary">Speed</span>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-fg-muted">
            {current.speeds.find((s) => s.value === current.speed)?.description}
          </span>
          <SegmentedControl
            size="sm"
            aria-label={`Speed of ${name}`}
            value={current.speed ?? 'standard'}
            onValueChange={(v) => onPick(provider, { speed: v === 'standard' ? null : v })}
          >
            <SegmentedControlItem value="standard">Standard</SegmentedControlItem>
            {current.speeds.map((s) => (
              <SegmentedControlItem key={s.value} value={s.value} title={s.description}>
                <Zap aria-hidden className="size-3 fill-current" />
                {s.name}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      )}
    </>
  )
}

function RailItem({
  value,
  label,
  dimmed,
  children
}: {
  value: string
  label: string
  dimmed?: boolean
  children: ReactElement
}): ReactElement {
  return (
    <Tip label={label} side="left">
      {/* styled by aria-checked: the tooltip takes data-state */}
      <RadioGroup.Item
        value={value}
        aria-label={label}
        className="focus-ring relative flex aspect-square w-full shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-secondary after:absolute after:right-0 after:h-5 after:w-0.75 after:rounded-full can-hover:hover:bg-surface-hover aria-checked:bg-surface-active aria-checked:text-fg aria-checked:after:bg-primary-solid"
      >
        <span className={cn('flex', dimmed && 'opacity-50')}>{children}</span>
      </RadioGroup.Item>
    </Tip>
  )
}
