import type { ReactElement } from 'react'
import { Layers, ListChecks, Palette, Pencil } from 'lucide-react'
import { Tip } from '@/shared/ui/common/Tip'
import { TabsList, TabsTrigger } from '@/shared/ui/primitives/tabs'

const tabs = [
  { id: 'edit', label: 'Edit', icon: Pencil },
  { id: 'parts', label: 'Parts', icon: Layers },
  { id: 'checks', label: 'Checks', icon: ListChecks },
  { id: 'materials', label: 'Materials', icon: Palette }
]

/** The Editor dock's tabs, its only header: labels when all four fit, their icons below that. */
export function EditorTabs(): ReactElement {
  return (
    <div className="@container/editor flex h-[calc(var(--density-control)+0.75rem+1px)] w-full min-w-0 shrink-0 items-center border-b border-border-subtle px-2">
      <TabsList variant="pill" aria-label="Editor" className="grid w-full grid-cols-4">
        {tabs.map(({ id, label, icon: Icon }) => (
          <Tip key={id} label={label} side="bottom">
            <TabsTrigger value={id} aria-label={label} className="min-w-0 px-1">
              <span className="hidden @min-[18rem]/editor:inline">{label}</span>
              <Icon aria-hidden="true" className="@min-[18rem]/editor:hidden" />
            </TabsTrigger>
          </Tip>
        ))}
      </TabsList>
    </div>
  )
}
