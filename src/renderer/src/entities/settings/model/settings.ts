// App settings as a query that follows changes made in the main process.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { HytalePatchline, Settings } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { setShortcutOverrides } from '@/shared/lib/commands'

studio.settings.onChanged((s) => {
  queryClient.setQueryData(['settings'], s)
  setShortcutOverrides(s.shortcuts)
})

export const useSettings = (): UseQueryResult<Settings> =>
  useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const s = await studio.settings.get()
      setShortcutOverrides(s.shortcuts)
      return s
    }
  })
export function reloadWorkspace(): void {
  localStorage.removeItem('run-options')
  for (const key of Object.keys(localStorage))
    if (key.startsWith('site:')) localStorage.removeItem(key)
  window.location.reload()
}

export function useHytalePack(patchline?: HytalePatchline): UseQueryResult<string> {
  return useQuery({
    queryKey: ['hytale-pack', patchline],
    queryFn: async () => (await studio.hytale.pack(patchline)).url,
    enabled: !!patchline,
    staleTime: 60_000
  })
}
