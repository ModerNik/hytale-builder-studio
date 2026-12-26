import { lazy, Suspense, useState, type ReactElement } from 'react'
import { Gauge } from 'lucide-react'
import type { UsageLimit } from '@shared/api'
import { IconButton, TabBadge } from '@/shared/ui/common/parts'
import { useThread } from '../model/agent'
import {
  remaining,
  topLimit,
  usageTone,
  useProviderConnected,
  useProviderLimits
} from '../model/limits'

const UsageLimitsDialog = lazy(() => import('./UsageLimitsDialog'))

/** The button beside the Chat toggle; a dot once the fullest limit has 25% left. */
export function UsageLimitsButton({
  top,
  onClick
}: {
  top?: UsageLimit
  onClick: () => void
}): ReactElement {
  const tone = top && usageTone(top.used)
  const near = top && (tone === 'warning' || tone === 'danger')
  return (
    <span className="relative inline-flex">
      <IconButton
        size="sm"
        icon={Gauge}
        label={near ? `Usage limits: ${top.name} ${remaining(top)}% left` : 'Usage limits'}
        onClick={onClick}
      />
      {near && (
        <span aria-hidden="true" className="pointer-events-none absolute end-1 top-1 flex">
          <TabBadge badge="dot" tone={tone === 'danger' ? 'danger' : 'attention'} />
        </span>
      )}
    </span>
  )
}

/** Shown while at least one provider is connected; the dot follows this chat's provider. */
export function UsageLimits(): ReactElement | null {
  const [open, setOpen] = useState(false)
  const provider = useThread((t) => t.state.provider)
  const connected = useProviderConnected(true)
  const usage = useProviderLimits(provider, connected).data
  if (!connected) return null
  return (
    <>
      <UsageLimitsButton top={topLimit(usage?.limits)} onClick={() => setOpen(true)} />
      {open && (
        <Suspense fallback={null}>
          <UsageLimitsDialog provider={provider} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
