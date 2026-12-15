import type { ReactElement } from 'react'
import { HYTALE_PATCHLINE_LABELS, HYTALE_PATCHLINES, type HytalePatchline } from '@shared/hytale'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'

export function HytalePatchlineSelect({
  value,
  onChange,
  label = 'Hytale patchline',
  disabled = false,
  patchlines = HYTALE_PATCHLINES,
  className = 'w-40'
}: {
  value: HytalePatchline
  onChange: (patchline: HytalePatchline) => void
  label?: string
  disabled?: boolean
  patchlines?: readonly HytalePatchline[]
  className?: string
}): ReactElement {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as HytalePatchline)} disabled={disabled}>
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {patchlines.map((patchline) => (
          <SelectItem key={patchline} value={patchline}>
            {HYTALE_PATCHLINE_LABELS[patchline]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
