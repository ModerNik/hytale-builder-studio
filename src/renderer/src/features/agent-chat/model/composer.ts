// The Agent composer's queries and calls: every provider's models, the thread's commands, attaching a file, and
// applying a model pick to a live thread.
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { buildUrl } from '@/shared/lib/urls'
import { toast } from 'sonner'
import type { AgentModel, Provider, ProviderDiagnostic } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import { studio } from '@/shared/api/studio'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { agentModelsQuery, type ModelPick } from './agent'

export const useAgentModels = (provider: Provider): UseQueryResult<AgentModel[]> =>
  useQuery(agentModelsQuery(provider))

/** Sign-in and installation of every provider; each check starts its CLI. */
export const useProviderChecks = (enabled = true): UseQueryResult<ProviderDiagnostic[]> =>
  useQuery({ queryKey: ['provider-checks'], queryFn: () => studio.agent.diagnose(), enabled })

export type ProviderModels = {
  provider: Provider
  check?: ProviderDiagnostic // absent while the check runs
  models?: AgentModel[]
  error: Error | null
}
/** Every provider with its models, for the open picker; a provider that is not ready is not asked. */
export function useProviderModels(open: boolean): ProviderModels[] {
  const checks = useProviderChecks(open).data
  const check = (p: Provider): ProviderDiagnostic | undefined =>
    checks?.find((c) => c.provider === p)
  const lists = useQueries({
    queries: PROVIDERS.map((p) => ({ ...agentModelsQuery(p), enabled: open && !!check(p)?.ok }))
  })
  return PROVIDERS.map((provider, i) => ({
    provider,
    check: check(provider),
    models: lists[i].data,
    error: lists[i].error
  }))
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the composer reads all of it
export const useAgentCommands = (provider: Provider, id: string, live: boolean) =>
  useQuery({
    queryKey: ['agent-commands', provider, live ? id : null],
    queryFn: () => studio.agent.commands(provider, live ? id : null)
  })

export const attachFile = async (build: string, name: string, f: File): Promise<string> =>
  studio.agent.attach(build, name, new Uint8Array(await f.arrayBuffer()))

export const configureModel = (id: string, { model, effort, speed }: ModelPick): void =>
  void studio.agent
    .configure(id, model, effort, speed)
    .catch((e) => toast.error('Couldn’t apply model settings. ' + errorMessage(e)))

export const useDraftFiles = (id: string, files: string[]): UseQueryResult<string[]> =>
  useQuery({
    queryKey: ['draft-files', id, files],
    enabled: files.length > 0,
    staleTime: 0,
    queryFn: async () =>
      (
        await Promise.all(
          files.map(async (path) => {
            try {
              const response = await fetch(buildUrl(path), { cache: 'no-store' })
              await response.body?.cancel()
              if (response.ok) return null
            } catch {
              /* The workspace protocol rejects missing files. */
            }
            return path.split('/').pop() ?? path
          })
        )
      ).filter((name) => name !== null)
  })
