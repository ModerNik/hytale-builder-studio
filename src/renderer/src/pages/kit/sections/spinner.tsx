import type { ReactElement } from 'react'
import { LoadingText, Spinner } from '@/shared/ui/primitives/spinner'
import { Specimen, Specimens } from '../specimen'

export const meta = { group: 'Display', title: 'Spinner' }

export default function SpinnerSection(): ReactElement {
  return (
    <Specimens>
      <Specimen label="default 16px">
        <Spinner />
      </Specimen>
      <Specimen label="muted, 12px">
        <Spinner className="size-3 text-fg-muted" />
      </Specimen>
      <Specimen label="accent, 24px">
        <Spinner className="size-6 text-primary-text" />
      </Specimen>
      <Specimen label="LoadingText">
        <LoadingText className="text-sm text-fg-secondary">Installing the engine…</LoadingText>
      </Specimen>
    </Specimens>
  )
}
