import type { ReactElement } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Provider } from '@shared/api'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import { Progress } from '@/shared/ui/primitives/progress'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { useRelativeTime, useVisibleNow } from '@/shared/ui/common/time'
import {
  formatReset,
  refreshLimits,
  remaining,
  usageTone,
  useAllLimits,
  type ProviderLimits
} from '../model/limits'
import { PROVIDER_TEXT } from '../model/providers'
import { ProviderIcon } from './ProviderIcon'

export default function UsageLimitsDialog({
  provider,
  onClose
}: {
  provider: Provider
  onClose: () => void
}): ReactElement {
  const { providers, updated } = useAllLimits(provider)
  const ago = useRelativeTime(updated)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent phone="sheet">
        <DialogHeader>
          <DialogTitle>Usage limits</DialogTitle>
          <DialogDescription>How much of your plans you have left.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <UsageLimitsList providers={providers} />
        </DialogBody>
        <DialogFooter className="sm:items-center sm:justify-between">
          <span className="px-1 text-xs text-fg-muted">{ago && `Updated ${ago}`}</span>
          <Button variant="outline" onClick={refreshLimits}>
            <RefreshCw aria-hidden /> Refresh
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function UsageLimitsList({ providers }: { providers: ProviderLimits[] }): ReactElement {
  const now = useVisibleNow('relative')
  return (
    <ul className="flex flex-col gap-2">
      {providers.map(({ provider, check, usage, error }) => {
        const limits = (check?.ok && usage?.limits) || []
        return (
          <li
            key={provider}
            className="flex flex-col gap-3 rounded-xl border border-border-default/80 bg-surface-raised p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <ProviderIcon provider={provider} />
              <h3 className="text-base font-medium">{PROVIDER_TEXT[provider].name}</h3>
              {check?.ok && usage?.plan && <Badge variant="outline">{usage.plan}</Badge>}
              {!limits.length && !error && (
                <span className="ml-auto text-sm text-fg-secondary">
                  {!check ? (
                    <LoadingText>Checking…</LoadingText>
                  ) : !check.ok ? (
                    'Not connected'
                  ) : usage ? (
                    'Reports no limits'
                  ) : (
                    <LoadingText>Loading limits…</LoadingText>
                  )}
                </span>
              )}
            </div>
            {limits.map((l) => (
              <div key={l.name} className="flex flex-col gap-1">
                <Progress
                  value={remaining(l)}
                  label={l.name}
                  showValue
                  getValueLabel={(left) => `${left}% left`}
                  tone={usageTone(l.used)}
                />
                {l.resetsAt && (
                  <span className="text-xs text-fg-muted">{formatReset(l.resetsAt, now)}</span>
                )}
              </div>
            ))}
            {error && (
              <InlineNotice tone="danger">
                Couldn’t load the limits. {errorMessage(error)}
              </InlineNotice>
            )}
          </li>
        )
      })}
    </ul>
  )
}
