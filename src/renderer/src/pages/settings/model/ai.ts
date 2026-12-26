// Settings › Providers: provider checks and sign-in.
import { useIsMutating, useMutation } from '@tanstack/react-query'
import type { ProviderInstall } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'

export function useProviderBusy(): boolean {
  return useIsMutating({ mutationKey: ['provider-action'] }) > 0
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads all of it
export function useProviderActions(before?: () => Promise<void>) {
  const action = useMutation({
    mutationKey: ['provider-action'],
    mutationFn: async (tool: ProviderInstall | 'login' | 'check') => {
      await before?.()
      if (tool === 'login') await studio.agent.login()
      else if (tool !== 'check') await studio.agent.install(tool)
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['provider-checks'] })
      void queryClient.invalidateQueries({ queryKey: ['agent-models'] })
      void queryClient.invalidateQueries({ queryKey: ['agent-limits'] })
      void queryClient.invalidateQueries({ queryKey: ['detected'] })
    }
  })
  const cancel = useMutation({ mutationFn: () => studio.agent.cancelLogin() })
  return { action, cancel }
}
