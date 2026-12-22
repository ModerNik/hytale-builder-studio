import type { ReactElement } from 'react'
import { Box, FileText, ListChecks, Palette, Ruler, type LucideIcon } from 'lucide-react'

const STARTERS: { icon: LucideIcon; label: string; text: string }[] = [
  {
    icon: ListChecks,
    label: 'Check build and lint',
    text: 'Run a check on this build and list any lint or structural issues.'
  },
  {
    icon: Palette,
    label: 'Suggest a block palette',
    text: 'Suggest a cohesive block palette and material mix for this build.'
  },
  {
    icon: Box,
    label: 'Draft a prototype',
    text: 'Generate a prototype build (`build.py proto`) and show the render sheet.'
  },
  {
    icon: Ruler,
    label: 'Review proportions',
    text: 'Review the current proportions, silhouette, and roof details and suggest improvements.'
  }
]

/** An empty thread: the brief first, then prompts that fill the composer. */
export function ThreadStarters({
  name,
  disabled,
  onBrief,
  onStarter
}: {
  name: string
  disabled?: boolean
  onBrief: () => void
  onStarter: (text: string) => void
}): ReactElement {
  const rows = [
    { icon: FileText, label: 'Write a brief', run: onBrief },
    ...STARTERS.map(({ icon, label, text }) => ({ icon, label, run: () => onStarter(text) }))
  ]
  return (
    <div className="my-auto flex flex-col gap-4 py-4">
      <div className="text-center">
        <h2 className="text-lg font-semibold">What should we build?</h2>
        <p className="text-sm text-fg-secondary">Working on {name}</p>
      </div>
      <ul className="divide-y divide-border-default/60 overflow-hidden rounded-2xl border border-border-default bg-surface-raised">
        {rows.map(({ icon: Icon, label, run }) => (
          <li key={label}>
            <button
              type="button"
              disabled={disabled}
              onClick={run}
              className="focus-ring flex min-h-(--density-row) w-full cursor-pointer items-center gap-2.5 px-3 text-left text-base text-fg-secondary transition-colors duration-fast ease-standard focus-visible:-outline-offset-2 can-hover:bg-surface-hover can-hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              {label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
