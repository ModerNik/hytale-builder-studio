// Loaded lazily on first open so ActivityCenterContent and Sheet stay out of the eager entry chunk.
import type { ReactElement } from 'react'
import { useVisibleNow } from '@/shared/ui/common/time'
import { Sheet, SheetContent, SheetTitle } from '@/shared/ui/primitives/sheet'
import { useActivityActions } from '../model/actions'
import { useActivitySummary } from '../model/store'
import { ActivityCenterContent } from './ActivityCenter'

export default function ActivityCenterPanel({
  currentBuild,
  chatEnabled,
  mode = 'inline',
  open = false,
  onOpenChange,
  side = 'end'
}: {
  currentBuild: string | null
  chatEnabled: boolean
  mode?: 'inline' | 'sheet'
  open?: boolean
  onOpenChange?: (open: boolean) => void
  side?: 'bottom' | 'end'
}): ReactElement {
  const summary = useActivitySummary(currentBuild)
  const actions = useActivityActions(currentBuild, chatEnabled)
  const hasLive = summary.runningCount > 0
  const tickActive = (mode === 'inline' || open) && summary.items.length > 0
  const now = useVisibleNow(hasLive ? 'second' : 'relative', tickActive)

  const content = (
    <ActivityCenterContent
      summary={summary}
      now={now}
      onNavigate={actions.onNavigate}
      onCancel={actions.onCancel}
      onRetry={actions.onRetry}
      onDismiss={actions.onDismiss}
      onClearFinished={actions.onClearFinished}
    />
  )

  if (mode === 'sheet') {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side={side} className="p-0 sm:max-w-md">
          <SheetTitle className="sr-only">Background activity</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    )
  }

  return content
}
