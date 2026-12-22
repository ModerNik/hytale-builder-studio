import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { setShortcutCaptureActive } from '@/shared/lib/commands'
import { eventToKeys, formatKeysText } from '@/shared/lib/keys'
import { Kbd } from '@/shared/ui/common/parts'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { focusRing } from '@/shared/ui/common/styles'

export interface ShortcutRecorderProps {
  /** Human-readable command label for screen readers. */
  label: string
  /** Current effective keybinding, or undefined when unbound. */
  value?: string
  /** Original default keybinding, shown in the Reset tooltip. */
  defaultValue?: string
  /** True when the binding differs from its default (including explicitly unbound). */
  customized?: boolean
  /** True when this binding collides with another command in an overlapping scope. */
  hasConflict?: boolean
  disabled?: boolean
  onChange: (next: string | null) => void
  onReset?: () => void
  className?: string
}

export function ShortcutRecorder({
  label,
  value,
  defaultValue,
  customized = false,
  hasConflict = false,
  disabled = false,
  onChange,
  onReset,
  className
}: ShortcutRecorderProps): ReactElement {
  const [recording, setRecording] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!recording) return
    setShortcutCaptureActive(true)
    return () => setShortcutCaptureActive(false)
  }, [recording])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return
    // Plain Tab leaves the recorder cleanly so keyboard users are never trapped.
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      setRecording(false)
      return
    }
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      setRecording(false)
      return
    }
    const captured = eventToKeys(e)
    if (!captured) return
    setRecording(false)
    onChange(captured)
  }

  const resetLabel = defaultValue
    ? `Reset ${label} to ${formatKeysText(defaultValue)}`
    : `Reset ${label} to unbound`

  return (
    <div className={cn('flex items-center gap-1', className)}>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-pressed={recording}
        aria-label={
          recording
            ? `Recording shortcut for ${label}. Press a key or chord, or Escape to cancel.`
            : value
              ? `Change shortcut for ${label}, currently ${formatKeysText(value)}`
              : `Assign shortcut for ${label}, currently not set`
        }
        onClick={() => setRecording((r) => !r)}
        onBlur={() => setRecording(false)}
        onKeyDown={onKeyDown}
        className={cn(
          'inline-flex h-(--density-control-sm) min-w-28 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors duration-fast ease-standard',
          recording
            ? 'border-primary-solid bg-primary-subtle text-primary-text'
            : hasConflict
              ? 'border-warning-border bg-warning-subtle/40 text-fg can-hover:hover:bg-warning-subtle/70'
              : customized
                ? 'border-border-strong bg-surface-raised text-fg can-hover:hover:bg-surface-hover'
                : 'border-border-default bg-surface-sunken text-fg-secondary can-hover:hover:border-border-strong can-hover:bg-surface-hover',
          'disabled:pointer-events-none disabled:opacity-50',
          focusRing
        )}
      >
        {recording ? (
          <span aria-live="polite" className="font-medium">
            Press keys…
          </span>
        ) : value ? (
          <Kbd keys={value} className="pointer-coarse:inline-flex" />
        ) : (
          <span className="text-fg-muted">Not set</span>
        )}
      </button>
      {value && !disabled && (
        <IconButton
          size="icon-sm"
          label={`Clear shortcut for ${label}`}
          onClick={() => {
            setRecording(false)
            onChange(null)
          }}
        >
          <X aria-hidden="true" />
        </IconButton>
      )}
      {customized && onReset && !disabled && (
        <IconButton
          size="icon-sm"
          label={resetLabel}
          onClick={() => {
            setRecording(false)
            onReset()
          }}
        >
          <RotateCcw aria-hidden="true" />
        </IconButton>
      )}
    </div>
  )
}
