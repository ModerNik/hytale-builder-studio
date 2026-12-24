// Settings › Hytale: refreshing availability and Hytale discovery queries after changes.
import { queryClient } from '@/shared/api/studio'

/** Settles when the open queries have their new results, so the button can show the wait. */
export const refreshHytaleState = (): Promise<unknown> =>
  Promise.all(
    ['availability', 'detected', 'hytale-installations', 'hytale-worlds', 'hytale-mods'].map(
      (key) => queryClient.invalidateQueries({ queryKey: [key] })
    )
  )
