// Settings › Hytale: refreshing availability and Hytale discovery queries after changes.
import { queryClient } from '@/shared/api/studio'

export const refreshHytaleState = (): void => {
  void queryClient.invalidateQueries({ queryKey: ['availability'] })
  void queryClient.invalidateQueries({ queryKey: ['detected'] })
  void queryClient.invalidateQueries({ queryKey: ['hytale-installations'] })
  void queryClient.invalidateQueries({ queryKey: ['hytale-worlds'] })
  void queryClient.invalidateQueries({ queryKey: ['hytale-mods'] })
}
