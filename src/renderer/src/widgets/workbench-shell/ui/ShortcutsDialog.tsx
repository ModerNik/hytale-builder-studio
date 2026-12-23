import type { ReactElement } from 'react'
import { Dialog } from 'radix-ui'
import { Settings2, X } from 'lucide-react'
import { useHelpCommands } from '@/shared/lib/commands'
import { Button } from '@/shared/ui/primitives/button'
import { IconButton, Kbd } from '@/shared/ui/common/parts'
import { useModalFocus } from '@/shared/lib/focus'

export function ShortcutsDialog({
  open,
  onOpenChange,
  onCustomize,
  container,
  extra = []
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCustomize?: () => void
  container?: HTMLElement | null
  /** Rows that are not single registrations, e.g. `Ctrl+1` "Screen by position (Ctrl 1 to 7)". */
  extra?: {
    id?: string
    keys: string
    label: string
    group: string
    enabled?: boolean
    customized?: boolean
  }[]
}): ReactElement {
  const list: {
    id?: string
    keys: string
    label: string
    group: string
    enabled?: boolean
    customized?: boolean
  }[] = [...useHelpCommands().map((c) => ({ ...c, keys: c.keys!, group: c.category })), ...extra]
  const groups = [...new Set(list.map((s) => s.group))]
  const modalFocus = useModalFocus({
    // start on the dialog, not Close: a focused Close opens its tooltip and the first Esc only shuts that
    onOpenAutoFocus: (e) => {
      e.preventDefault()
      ;(e.currentTarget as HTMLElement).focus()
    }
  })
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="workbench-scrim fixed inset-0 z-overlay bg-surface-scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          aria-modal="true"
          {...modalFocus}
          className="workbench-sheet fixed top-1/2 left-1/2 z-modal flex max-h-[min(40rem,calc(100%-2rem))] w-[min(var(--container-dialog),calc(100%-2rem))] -translate-1/2 flex-col rounded-3xl border border-border-default bg-surface-overlay shadow-lg outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle py-3 pr-3 pl-5">
            <Dialog.Title className="text-lg">Keyboard shortcuts</Dialog.Title>
            <div className="flex items-center gap-1">
              {onCustomize && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onOpenChange(false)
                    onCustomize()
                  }}
                >
                  <Settings2 aria-hidden="true" />
                  Customize…
                </Button>
              )}
              <Dialog.Close asChild>
                <IconButton icon={X} label="Close" />
              </Dialog.Close>
            </div>
          </div>
          <div className="overflow-y-auto px-4 pt-2 pb-4">
            {groups.map((g) => (
              <section key={g} className="mt-3 first:mt-1">
                <h3 className="mb-1 text-xs text-fg-muted">{g}</h3>
                <dl className="divide-y divide-border-subtle">
                  {list
                    .filter((s) => s.group === g)
                    .map((s) => (
                      <div
                        key={s.id ?? s.keys}
                        className="flex min-h-(--density-row) items-center justify-between gap-4"
                      >
                        <dt className="flex min-w-0 items-center gap-2">
                          <span className={s.enabled === false ? 'text-fg-muted' : undefined}>
                            {s.label}
                          </span>
                          {s.customized && (
                            <span className="rounded-sm bg-primary-subtle px-1 py-0.5 text-2xs font-medium text-primary-text">
                              Custom
                            </span>
                          )}
                        </dt>
                        <dd>
                          <Kbd keys={s.keys} className="pointer-coarse:inline-flex" />
                        </dd>
                      </div>
                    ))}
                </dl>
              </section>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
