import { useState, type ReactElement } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import { Input } from '@/shared/ui/primitives/input'
import { cn } from '@/shared/lib/utils'
import { buildDisplayName, useBuilds } from '@/entities/build/model/builds'
import { useAgent } from '../model/agent'
import { needsYou, projectStatus, type ThreadRow } from '../model/thread-list'
import { keepOpenOnRename } from '../model/threads'
import { useThreadMarks } from '../model/thread-marks'
import { ThreadList } from './ThreadList'
import { ThreadStatusIcon } from './ThreadStatus'

/** Every project's threads: projects on the left, the picked one's list on the right. */
export function AllThreadsDialog({
  current,
  onGo,
  onRemove,
  onClose
}: {
  current: string
  /** Leaves the dialog for a project's Workspace. */
  onGo: (build: string) => void
  onRemove: (row: ThreadRow, build: string) => void
  onClose: () => void
}): ReactElement {
  const builds = useBuilds().data
  const threads = useAgent((s) => s.threads)
  const unread = useThreadMarks((s) => s.unread)
  const [query, setQuery] = useState('')
  const projects = (builds ?? [])
    .map((b) => ({ name: b.name, news: projectStatus(b.name, { threads, unread }) }))
    // stable, so projects of one rank keep the gallery's order
    .sort((a, b) => rank(a.news) - rank(b.news))
  const [picked, setPicked] = useState(
    () => projects.find((p) => p.name !== current && needsYou(p.news?.status ?? null))?.name
  )
  const build = picked ?? current
  const q = query.trim().toLowerCase()
  const shown = projects.filter((p) =>
    [p.name, buildDisplayName(builds, p.name)].some((s) => s.toLowerCase().includes(q))
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        phone="sheet"
        onEscapeKeyDown={keepOpenOnRename}
        className="gap-0 overflow-hidden p-0 sm:h-[min(36rem,calc(100dvh-4rem))]"
      >
        <DialogHeader className="shrink-0 gap-3 border-b border-border-default p-3 pe-14 ps-5 sm:flex-row sm:items-center">
          <DialogTitle className="flex-1">All threads</DialogTitle>
          <DialogDescription className="sr-only">
            Pick a project to see its threads.
          </DialogDescription>
          <div className="sm:w-60">
            <Input
              leading={<Search aria-hidden />}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search projects…"
              aria-label="Search projects"
            />
          </div>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          <nav
            aria-label="Projects"
            className="shrink-0 overflow-y-auto border-border-default bg-surface-panel p-2 max-sm:max-h-48 max-sm:border-b sm:w-56 sm:border-e"
          >
            {shown.map(({ name, news }) => (
              <button
                key={name}
                type="button"
                aria-current={name === build ? 'true' : undefined}
                onClick={() => setPicked(name)}
                className={cn(
                  'flex min-h-(--density-row) w-full items-center gap-2 rounded-md px-2 text-left text-fg-secondary hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                  name === build && 'bg-surface-active font-medium text-fg hover:bg-surface-active'
                )}
              >
                <span className="min-w-0 flex-1 truncate">{buildDisplayName(builds, name)}</span>
                {news && (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-fg-secondary tabular-nums">
                    {news.count > 1 && news.count}
                    <ThreadStatusIcon status={news.status} />
                  </span>
                )}
              </button>
            ))}
            {!shown.length && (
              <p className="px-2 py-2 text-sm text-fg-secondary">Nothing matches.</p>
            )}
          </nav>
          <section
            aria-label={`Threads of ${buildDisplayName(builds, build)}`}
            className="flex min-h-0 min-w-0 flex-1 flex-col p-2"
          >
            <div className="flex min-h-(--density-control) shrink-0 items-center gap-2 pl-2">
              <h3 className="min-w-0 flex-1 truncate text-md">{buildDisplayName(builds, build)}</h3>
              {build !== current && (
                <Button size="sm" variant="ghost" onClick={() => onGo(build)}>
                  Open project
                </Button>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ThreadList
                key={build}
                build={build}
                onOpened={() => onGo(build)}
                onRemove={(row) => onRemove(row, build)}
              />
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const rank = (news: ReturnType<typeof projectStatus>): number =>
  !news ? 2 : needsYou(news.status) ? 0 : 1
