import type { ReactElement } from 'react'
import type { Settings } from '@shared/api'
import {
  resetAllShortcutOverrides,
  resetShortcutOverride,
  setShortcutOverride,
  setShortcutOverrides,
  useShortcutOverrides,
  type ShortcutOverrides
} from '@/shared/lib/commands'
import { useSaveSettings } from '@/entities/settings/model/save'
import { ShortcutsManager } from '@/features/shortcuts/ui/ShortcutsManager'
import { ErrorNotice } from './bits'

export function Shortcuts({ settings }: { settings: Settings }): ReactElement {
  const save = useSaveSettings()
  const liveOverrides = useShortcutOverrides()
  const overrides =
    Object.keys(liveOverrides).length > 0 || Object.keys(settings.shortcuts).length === 0
      ? liveOverrides
      : settings.shortcuts

  const commit = (next: ShortcutOverrides): void => {
    setShortcutOverrides(next)
    save.mutate({ shortcuts: next })
  }

  const onSetOverride = (id: string, keys: string | null, defaultKeys?: string): void => {
    const next = setShortcutOverride(id, keys, defaultKeys)
    save.mutate({ shortcuts: { ...next } })
  }

  const onResetOne = (id: string): void => {
    const next = resetShortcutOverride(id)
    save.mutate({ shortcuts: { ...next } })
  }

  const onResetAll = (): void => {
    const next = resetAllShortcutOverrides()
    save.mutate({ shortcuts: { ...next } })
  }

  const onUnbindConflicts = (conflictIds: readonly string[]): void => {
    const next: ShortcutOverrides = { ...overrides }
    for (const id of conflictIds) next[id] = null
    commit(next)
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-fg-secondary">
        Click any binding and press a new key or chord. Press Escape to cancel recording, or Tab to
        move focus. Changes apply immediately across menus, tooltips, the Command Palette, and the
        shortcuts overlay.
      </p>
      <ErrorNotice error={save.error} />
      <ShortcutsManager
        overrides={overrides}
        disabled={save.isPending}
        onSetOverride={onSetOverride}
        onResetOne={onResetOne}
        onResetAll={onResetAll}
        onUnbindConflicts={onUnbindConflicts}
      />
    </div>
  )
}
