// The Agent composer's queries and calls: the provider's models and commands, attaching a file, and applying a
// model pick to a live thread.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { buildUrl } from '@/shared/lib/urls'
import { toast } from 'sonner'
import type { AgentModel, Effort, Provider } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { agentModelsQuery } from './agent'

export const useAgentModels = (provider: Provider): UseQueryResult<AgentModel[]> =>
  useQuery(agentModelsQuery(provider))

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the composer reads all of it
export const useAgentCommands = (provider: Provider, id: string, live: boolean) =>
  useQuery({
    queryKey: ['agent-commands', provider, live ? id : null],
    queryFn: () => studio.agent.commands(live ? id : null)
  })

export const attachFile = async (build: string, name: string, f: File): Promise<string> =>
  studio.agent.attach(build, name, new Uint8Array(await f.arrayBuffer()))

export const configureModel = (id: string, model: string, effort: Effort | null): void =>
  void studio.agent
    .configure(id, model, effort)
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
