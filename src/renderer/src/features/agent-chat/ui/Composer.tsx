import { useLayoutEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { ArrowUp, Paperclip, Plus, Send, Square, SquareSlash, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { cn } from '@/shared/lib/utils'
import { Kbd } from '@/shared/ui/primitives/kbd'
import { IconAction, Tip } from '@/shared/ui/common/Tip'
import { DropOverlay } from '@/shared/ui/feedback/DropOverlay'
import { matchCommands, type Command } from '../model/logic'
import {
  chatCommands as defaultChatCommands,
  parseChatCommand,
  type ChatCommand,
  type ChatCommandResult
} from '../model/commands'
import { usageTone } from '../model/limits'
import { AttachmentChip, type Attachment } from './Messages'

/** A picker choice; `description` is its second line in the open list (not in the trigger). */
export type Option = { value: string; label: string; description?: string; icon?: ReactNode }
/** Something from elsewhere the attach menu offers beside files: a board reference, say. */
export type AttachPick = { id: string; label: string; image?: string; checked: boolean }

/** A compact ghost select for the composer's permission mode picker; the tooltip names it. */
function Picker({
  label,
  value,
  options,
  onChange,
  title,
  leading,
  triggerValue,
  className
}: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  title?: string
  leading?: ReactNode
  triggerValue?: ReactNode
  className?: string
}): ReactElement {
  return (
    <Select value={value} onValueChange={onChange}>
      <Tip label={title ?? label}>
        <SelectTrigger
          size="sm"
          variant="ghost"
          leading={leading}
          aria-label={label}
          className={cn(
            'w-auto max-w-36 shrink-0 text-sm font-medium @max-[24rem]:max-w-28',
            className
          )}
        >
          <SelectValue>{triggerValue}</SelectValue>
        </SelectTrigger>
      </Tip>
      <SelectContent className="w-72 max-w-[calc(100vw-1rem)]">
        {options.map((o) => (
          <SelectItem
            key={o.value}
            value={o.value}
            icon={o.icon}
            description={o.description}
            className={cn(MODE_TONE[o.value])}
          >
            {o.label}
          </SelectItem>
        ))}
        <div
          aria-hidden
          className="mt-1 flex items-center justify-between border-t border-border-strong/40 px-2.5 pt-2 pb-1 text-2xs text-fg-muted"
        >
          <span>Cycle mode</span>
          <Kbd>Shift+Tab</Kbd>
        </div>
      </SelectContent>
    </Select>
  )
}

const RING_TONE = {
  accent: 'stroke-primary-solid',
  warning: 'stroke-warning-solid',
  danger: 'stroke-danger-solid'
}

/** How full the model's context is; opens the details. */
export function ContextRing({
  context,
  onClick
}: {
  context: { tokens: number; max: number } | null // null until the provider reports it
  onClick: () => void
}): ReactElement {
  const known = !!context?.max
  const ratio = known ? Math.min(1, Math.max(0, context.tokens / context.max)) : 0
  const pct = Math.round(ratio * 100)
  const circumference = 2 * Math.PI * 6
  const ring = { cx: 8, cy: 8, r: 6, fill: 'none', strokeWidth: 2 }
  return (
    <Tip
      label={
        known
          ? `Context: ${pct}% used, ${context.tokens.toLocaleString()} of ${context.max.toLocaleString()} tokens`
          : 'Context: nothing reported yet'
      }
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={known ? `Context usage ${pct} percent` : 'Context usage, nothing reported yet'}
        className="px-1.5! text-xs tabular-nums"
        onClick={onClick}
      >
        <svg className="-rotate-90" viewBox="0 0 16 16" aria-hidden>
          <circle {...ring} className="stroke-surface-active" />
          {ratio > 0 && (
            <circle
              {...ring}
              className={RING_TONE[usageTone(pct)]}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - ratio)}
            />
          )}
        </svg>
        <span className="@max-[21rem]:hidden">{known ? `${pct}%` : '–'}</span>
      </Button>
    </Tip>
  )
}

// the permission modes and their tones: Auto runs without asking, so it reads as a warning; Plan is the accent
const MODE_TONE: Record<string, string> = { auto: 'text-warning-text', plan: 'text-primary-text' }

/**
 * The assistant's input. Enter sends, Shift Enter adds a line, Shift Tab cycles the permission mode, and
 * a leading / (or $ for Codex) opens the skill picker. Files come by paste, drop or the clip button.
 * The textarea grows with its text up to a cap. While a turn runs, Send becomes Stop.
 * `compact` is the Variants lane's: one growing line with Send (or Stop) beside it, no attach or pickers;
 * the lane's thread holds the mode and model.
 */
export function Composer({
  onSend,
  onStop,
  running = false,
  steerable = false,
  disabledReason,
  waiting = false,
  disabledAction,
  sigils = ['/'],
  commands = [],
  chatCommands = defaultChatCommands,
  onCommand,
  attachments = [],
  onAttach,
  onRemoveAttachment,
  maxFiles = 10,
  context,
  picks,
  modes,
  mode,
  onModeChange,
  modelPicker,
  suggestion = null,
  onDismissSuggestion,
  draft,
  onDiscard,
  draftWarning,
  initialText = '',
  variant = 'default',
  placeholder,
  meter,
  className
}: {
  onSend: (text: string) => void
  onStop: () => void
  running?: boolean
  /** The running turn takes messages: Send joins Stop once there is text. */
  steerable?: boolean
  /** Why the assistant cannot take a message now; shows under the input and disables Send. */
  disabledReason?: string
  /** "/" for Claude Code, "$" and "/" for Codex and Ollama. */
  /** The disabled reason is a short wait, so it shows a spinner. */
  waiting?: boolean
  /** The way out of the disabled reason: shows both as a banner on the card. */
  disabledAction?: { label: string; onClick: () => void }
  sigils?: string[]
  commands?: Command[]
  chatCommands?: Command[]
  onCommand?: (name: ChatCommand, args: string) => ChatCommandResult
  attachments?: Attachment[]
  onAttach?: (files: File[]) => void
  onRemoveAttachment?: (path: string) => void
  maxFiles?: number
  /** Context chips sent with the next message: selected parts, refs. */
  context?: ReactNode
  /** Turns the clip into a menu: Files, then these items to tick (the screen shows what is ticked as context). */
  picks?: { label: string; items: AttachPick[]; onToggle: (id: string) => void }
  /** Required by the default variant; compact has no mode picker. */
  modes?: Option[]
  mode?: string
  onModeChange?: (mode: string) => void
  modelPicker?: ReactNode
  /** Provider-predicted next prompt rendered as ghost text when empty (Tab edits, Enter sends, Escape dismisses). */
  suggestion?: string | null
  onDismissSuggestion?: () => void
  draft?: {
    text: string
    selection: [number, number, 'forward' | 'backward' | 'none']
    change: (
      text: string,
      start: number,
      end: number,
      direction: 'forward' | 'backward' | 'none'
    ) => void
    inputRef?: React.RefObject<HTMLTextAreaElement | null>
  }
  onDiscard?: () => void
  draftWarning?: string
  initialText?: string
  variant?: 'default' | 'compact'
  placeholder?: string
  /** Beside Send: the context usage ring and its percentage. */
  meter?: ReactNode
  className?: string
}): ReactElement {
  const compact = variant === 'compact'
  const [localText, setLocalText] = useState(initialText)
  const [discarding, setDiscarding] = useState(false)
  const text = draft?.text ?? localText
  const setText = (value: string, input?: HTMLTextAreaElement): void => {
    if (draft)
      draft.change(
        value,
        input?.selectionStart ?? value.length,
        input?.selectionEnd ?? value.length,
        input?.selectionDirection ?? 'none'
      )
    else setLocalText(value)
  }
  const [hidden, setHidden] = useState(false) // Escape closed the picker until the text changes
  const [active, setActive] = useState(0)
  const [drag, setDrag] = useState(false)
  const [skillPicker, setSkillPicker] = useState(false)
  const toCommands = useRef(false) // the + menu closed on Commands: focus goes to the message
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = draft?.inputRef ?? ownRef
  const id = useId()
  const selection = draft?.selection
  useLayoutEffect(() => {
    const input = textareaRef.current
    if (
      input &&
      selection &&
      (input.selectionStart !== selection[0] ||
        input.selectionEnd !== selection[1] ||
        input.selectionDirection !== selection[2])
    )
      input.setSelectionRange(...selection)
  }, [selection, textareaRef])
  useLayoutEffect(() => {
    const input = textareaRef.current
    if (!input || !draft) return
    const capture = (): void => {
      if (input.value === draft.text)
        draft.change(
          input.value,
          input.selectionStart,
          input.selectionEnd,
          input.selectionDirection
        )
    }
    input.addEventListener('selectionchange', capture)
    return () => input.removeEventListener('selectionchange', capture)
  }, [draft, textareaRef])

  const local = onCommand && !skillPicker && text.startsWith('/')
  const offered = skillPicker
    ? commands.filter((c) => c.skill !== false)
    : local
      ? [
          ...chatCommands,
          ...(sigils[0] === '/' ? commands.filter((c) => !parseChatCommand('/' + c.name)) : [])
        ]
      : commands
  const { matches } = hidden ? { matches: [] } : matchCommands(text, sigils, offered)
  const open = matches.length > 0
  const at = Math.min(active, matches.length - 1)
  const uploading = attachments.some((a) => a.uploading)
  const selected = onCommand && !skillPicker ? parseChatCommand(text) : null
  const showGhost = !compact && !!suggestion && !text && !running && !uploading && !disabledReason
  const describedBy = [disabledReason ? `${id}-why` : '', showGhost ? `${id}-suggestion` : '']
    .filter(Boolean)
    .join(' ')
  const steering = running && steerable && !selected
  const canSend =
    (!!text.trim() && (selected || ((!running || steerable) && !uploading && !disabledReason))) ||
    showGhost
  const sigil = sigils[0]
  const hasCommands = Boolean(onCommand || commands.length > 0)

  const runCommand = ({ name, args }: NonNullable<ReturnType<typeof parseChatCommand>>): void => {
    const result = onCommand?.(name, args)
    setSkillPicker(result === 'skills')
    setText(result === 'skills' ? sigil : '')
    setHidden(false)
    setActive(0)
  }
  const send = (): void => {
    if (!canSend) return
    if (selected) return runCommand(selected)
    if (!text.trim() && showGhost && suggestion) {
      onSend(suggestion)
      onDismissSuggestion?.()
      return
    }
    onSend(text.trim())
    if (!draft) setText('')
    setSkillPicker(false)
  }
  const insert = (c: Command): void => {
    const command = local && parseChatCommand('/' + c.name)
    if (command) return runCommand(command)
    setText(`${text[0]}${c.name} `)
    setHidden(true)
  }
  const openSlashMenu = (): void => {
    setSkillPicker(false)
    setHidden(false)
    setActive(0)
    if (!text.startsWith('/')) setText('/')
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }
  const attach = (list: FileList | null): void => {
    if (!list?.length || !onAttach) return
    onAttach([...list].slice(0, Math.max(0, maxFiles - attachments.length)))
  }
  const pick = (): void => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.onchange = () => attach(input.files)
    input.click()
  }
  const current = modes?.find((m) => m.value === mode)
  const hasChips = !compact && (attachments.length > 0 || Boolean(context))
  const hasPicks = Boolean(picks?.items.length)

  return (
    <div
      className={cn(
        'relative flex shrink-0 bg-surface-panel',
        compact
          ? 'items-end gap-1.5 border-t border-border-subtle p-2'
          : '@container flex-col p-2.5 pt-1',
        className
      )}
      onDragOver={(e) => {
        if (!onAttach || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
      onDrop={(e) => {
        if (!onAttach || !e.dataTransfer.files.length) return
        e.preventDefault()
        setDrag(false)
        attach(e.dataTransfer.files)
      }}
    >
      <DropOverlay active={drag} label={`Drop files to attach (up to ${maxFiles})`} />
      {draftWarning && (
        <p role="status" className="px-1 pb-1.5 text-sm text-warning-text">
          {draftWarning}
        </p>
      )}
      {disabledReason && disabledAction && !compact && (
        <div className="mx-3 -mb-px flex items-center gap-2 rounded-t-xl border border-b-0 border-warning-subtle-border bg-warning-subtle py-1 pr-1 pl-3 text-sm">
          <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning-text" />
          <span id={`${id}-why`} className="min-w-0 flex-1 wrap-anywhere">
            {disabledReason}
          </span>
          <Button size="sm" variant="outline" className="text-sm" onClick={disabledAction.onClick}>
            {disabledAction.label}
          </Button>
        </div>
      )}
      {/* above the card: a line below would push it up */}
      {disabledReason && (compact || !disabledAction) && (
        <p
          id={`${id}-why`}
          className={cn(
            'wrap-anywhere text-sm text-fg-secondary',
            compact ? 'sr-only' : 'px-1 pb-1.5'
          )}
        >
          {waiting ? <LoadingText>{disabledReason}</LoadingText> : disabledReason}
        </p>
      )}
      <div
        className={cn(
          'relative',
          compact
            ? 'min-w-0 flex-1'
            : 'rounded-2xl border border-border-default bg-surface-sunken transition-[border-color] duration-fast ease-standard can-hover:border-border-strong has-[textarea:focus-visible]:border-focus has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:-outline-offset-1 has-[textarea:focus-visible]:outline-focus'
        )}
      >
        {open && (
          <ul
            id={`${id}-list`}
            role="listbox"
            aria-label={local ? 'Chat commands' : 'Skills'}
            className="absolute inset-x-0 bottom-full z-(--z-dropdown) mb-1.5 max-h-64 overflow-auto rounded-xl border border-border-default bg-surface-overlay p-1.5 shadow-lg"
          >
            {matches.map((c, i) => (
              <li
                key={c.name}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseDown={(e) => e.preventDefault()} // keep the textarea focused
                onMouseEnter={() => setActive(i)}
                onClick={() => insert(c)}
                className={cn(
                  'flex min-h-(--density-row) cursor-pointer items-baseline gap-2 rounded-md px-2.5 py-1 transition-colors duration-fast ease-standard',
                  i === at && 'bg-surface-hover'
                )}
              >
                <span className="shrink-0 font-mono text-sm text-fg">
                  {text[0]}
                  {c.name}
                  {c.hint && <span className="text-fg-muted"> {c.hint}</span>}
                </span>
                {c.description && (
                  <span className="min-w-0 truncate text-sm text-fg-secondary">
                    {c.description}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {onDiscard && !compact && (
          <>
            <IconAction
              size="xs"
              icon={X}
              label="Discard draft"
              onClick={() => setDiscarding(true)}
              className="absolute top-2 right-2 z-1"
            />
            <ConfirmDestructive
              open={discarding}
              onOpenChange={setDiscarding}
              title="Discard this draft?"
              action="Discard"
              onConfirm={onDiscard}
            >
              <p>
                Remove the unsent message, attached context and plan feedback from this thread.
                Uploaded files stay on disk.
              </p>
            </ConfirmDestructive>
          </>
        )}
        {hasChips && (
          <div
            className={cn('flex flex-wrap items-center gap-1.5 px-3 pt-3', onDiscard && 'pr-10')}
          >
            {attachments.map((a, i) => (
              <AttachmentChip
                key={a.uploading ? i : a.path}
                file={a}
                onRemove={
                  onRemoveAttachment && !a.uploading ? () => onRemoveAttachment(a.path) : undefined
                }
              />
            ))}
            {context}
          </div>
        )}
        <div className="relative">
          {showGhost && suggestion && (
            <div
              aria-hidden
              className={cn(
                'pointer-events-none absolute inset-0 flex items-start justify-between gap-2 overflow-hidden px-3.5 pt-3',
                onDiscard && 'pr-10'
              )}
            >
              <span className="line-clamp-2 min-w-0 flex-1 text-base text-fg-muted">
                {suggestion}
              </span>
              <span className="flex shrink-0 items-center gap-1 pt-0.5">
                <Kbd>Tab</Kbd>
                <Kbd>↵</Kbd>
              </span>
            </div>
          )}
          {showGhost && suggestion && (
            <span id={`${id}-suggestion`} className="sr-only">
              Suggested prompt: {suggestion}. Press Tab to edit, Enter to send, or Escape to
              dismiss.
            </span>
          )}
          <textarea
            ref={textareaRef}
            value={text}
            aria-label="Message the assistant"
            aria-autocomplete="list"
            aria-controls={open ? `${id}-list` : undefined}
            aria-activedescendant={open ? `${id}-opt-${at}` : undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => {
              setText(e.target.value, e.target)
              if (!e.target.value.startsWith(sigil)) setSkillPicker(false)
              setHidden(false)
              setActive(0)
            }}
            onPaste={(e) => {
              // files alone (a screenshot, files copied in Explorer); text with an image rendering pastes as text
              if (
                !onAttach ||
                !e.clipboardData.files.length ||
                e.clipboardData.getData('text/plain')
              )
                return
              e.preventDefault()
              attach(e.clipboardData.files)
            }}
            onKeyDown={(e) => {
              if (open) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const n = matches.length
                  return setActive((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
                }
                if (
                  (e.key === 'Enter' || e.key === 'Tab') &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault()
                  if (e.key === 'Tab' && local && parseChatCommand('/' + matches[at].name)) {
                    setText(`/${matches[at].name} `)
                    return setHidden(true)
                  }
                  return insert(matches[at])
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  return setHidden(true)
                }
              }
              if (showGhost && suggestion) {
                if (e.key === 'Tab' && !e.shiftKey) {
                  e.preventDefault()
                  setText(suggestion)
                  onDismissSuggestion?.()
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  onDismissSuggestion?.()
                  return
                }
              }
              if (e.key === 'Tab' && e.shiftKey && modes && onModeChange && modes.length > 1) {
                e.preventDefault()
                const i = modes.findIndex((m) => m.value === mode)
                onModeChange(modes[(i + 1) % modes.length].value)
              } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
            rows={compact ? 1 : 3}
            placeholder={
              showGhost
                ? ''
                : running
                  ? compact
                    ? 'Working…'
                    : steerable
                      ? 'Steer the assistant while it works'
                      : 'The assistant is working…'
                  : (placeholder ??
                    `Ask the assistant (Enter sends, Shift Enter for a new line, ${sigil} for skills)`)
            }
            className={cn(
              'block w-full resize-none text-base text-fg [field-sizing:content] placeholder:text-fg-muted',
              compact
                ? 'max-h-32 min-h-(--density-control) rounded-lg border border-border-default bg-surface-sunken px-3 py-1.5 transition-[border-color] duration-fast ease-standard can-hover:border-border-strong focus-visible:border-focus focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-focus'
                : 'max-h-60 min-h-16 bg-transparent px-3.5 pt-3 pb-1 outline-hidden',
              onDiscard && !compact && 'pr-10'
            )}
          />
        </div>
        {!compact && (
          <div className="flex min-w-0 items-center gap-0.5 p-1.5">
            {(onAttach || hasCommands || hasPicks) && (
              <DropdownMenu>
                <Tip label="Add files, commands or references">
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Add">
                      <Plus aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                </Tip>
                <DropdownMenuContent
                  align="start"
                  className="w-72 max-w-[calc(100vw-2rem)]"
                  onCloseAutoFocus={(e) => {
                    if (!toCommands.current) return
                    toCommands.current = false
                    e.preventDefault()
                    openSlashMenu()
                  }}
                >
                  {onAttach && (
                    <DropdownMenuItem disabled={attachments.length >= maxFiles} onSelect={pick}>
                      <Paperclip aria-hidden /> Files
                      <DropdownMenuShortcut>up to {maxFiles}</DropdownMenuShortcut>
                    </DropdownMenuItem>
                  )}
                  {hasCommands && (
                    <DropdownMenuItem
                      // a command replaces the message, so never over a draft
                      disabled={!!text.trim() && !text.startsWith('/')}
                      onSelect={() => (toCommands.current = true)}
                    >
                      <SquareSlash aria-hidden /> Commands
                      <DropdownMenuShortcut>/</DropdownMenuShortcut>
                    </DropdownMenuItem>
                  )}
                  {picks && hasPicks && (
                    <>
                      {(onAttach || hasCommands) && <DropdownMenuSeparator />}
                      <DropdownMenuLabel>{picks.label}</DropdownMenuLabel>
                      <div className="max-h-64 overflow-y-auto">
                        {picks.items.map((i) => (
                          <DropdownMenuCheckboxItem
                            key={i.id}
                            checked={i.checked}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={() => picks.onToggle(i.id)}
                          >
                            {i.image && (
                              <img
                                src={i.image}
                                alt=""
                                className="size-6 shrink-0 rounded-sm object-cover"
                              />
                            )}
                            <span className="min-w-0 truncate">{i.label}</span>
                          </DropdownMenuCheckboxItem>
                        ))}
                      </div>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {modes && mode !== undefined && onModeChange && (
              <Picker
                label={current ? `Permission mode: ${current.label}` : 'Permission mode'}
                title={`${current?.description ?? current?.label ?? ''} (Shift Tab switches)`}
                value={mode}
                options={modes}
                onChange={onModeChange}
                leading={current?.icon}
                triggerValue={
                  mode === 'acceptEdits' ? (
                    <>
                      <span className="@max-[26rem]:hidden">{current?.label}</span>
                      <span className="hidden @max-[26rem]:inline">Edits</span>
                    </>
                  ) : undefined
                }
                className={cn(MODE_TONE[mode])}
              />
            )}
            {modelPicker}
            <span className="flex-1" />
            {meter}
            {(!running || (steerable && !!text.trim())) && (
              <Tip label={steering ? 'Steer (Enter)' : 'Send (Enter)'}>
                <Button
                  size="icon-sm"
                  aria-label={steering ? 'Steer' : 'Send'}
                  className="ml-1 disabled:bg-surface-active disabled:text-fg-muted disabled:opacity-100"
                  disabled={!canSend}
                  onClick={send}
                >
                  <ArrowUp aria-hidden className="size-4.5" />
                </Button>
              </Tip>
            )}
            {running && (
              <Tip label="Stop">
                <Button
                  size="icon-sm"
                  variant="destructive"
                  aria-label="Stop"
                  className="ml-1"
                  onClick={onStop}
                >
                  <Square aria-hidden className="size-3.5 fill-current" />
                </Button>
              </Tip>
            )}
          </div>
        )}
      </div>
      {compact &&
        (running ? (
          <IconAction
            label="Stop"
            icon={Square}
            onClick={onStop}
            className="size-(--density-control) text-danger-text hover:text-danger-text"
          />
        ) : (
          <IconAction
            label="Send"
            icon={Send}
            disabled={!canSend}
            onClick={send}
            tip={disabledReason ?? 'Send (Enter)'}
            className="size-(--density-control) text-primary-text hover:text-primary-text"
          />
        ))}
    </div>
  )
}
