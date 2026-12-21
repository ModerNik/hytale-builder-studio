// Settings › Build tools: the runtime's checks and install state, workspace Git and the history identity.
import { useMutation, useQuery } from '@tanstack/react-query'
import type { RuntimeAction } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { installRuntime, useRuntime } from '@/entities/availability/model/runtime'

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads all of it
export function useRuntimeTools() {
  const delivery = useQuery({ queryKey: ['runtime-delivery'], queryFn: studio.runtime.delivery })
  const state = useRuntime((s) => s.state)
  const checks = useQuery({
    queryKey: ['runtime-diagnostics'],
    queryFn: studio.runtime.diagnose,
    enabled: !state.busy,
    retry: false
  })
  const install = useMutation({
    mutationFn: (action: RuntimeAction) => installRuntime(action),
    onSettled: () => void checks.refetch()
  })
  const bootstrap = useMutation({ mutationFn: () => studio.workspace.bootstrap() })
  return { delivery, state, checks, install, bootstrap }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads all of it
export function useSaveIdentity(name: string, email: string, onSaved: () => void) {
  return useMutation({
    mutationFn: () => studio.runtime.identity(name, email),
    onSuccess: onSaved
  })
}
