import { useState } from 'react'

export interface Fold {
  open: boolean
  onToggle: () => void
}
/** Whether a row is open: kept by the transcript (`fold`), which outlives the row, or by the row itself. */
export function useFold(fold?: Fold, defaultOpen = false): Fold {
  const [open, setOpen] = useState(defaultOpen)
  return fold ?? { open, onToggle: () => setOpen((o) => !o) }
}
