// The thread switcher's stored sessions: the build's session list, and renaming, forking and removing a session.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { AgentSession } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { matchingDrafts, discardDraft } from './drafts'
import { closeThread, openSession, type Thread } from './agent'

export const useAgentSessions = (build: string): UseQueryResult<AgentSession[]> =>
  useQuery({
    queryKey: ['agent-sessions', build],
    queryFn: () => studio.agent.sessions(build),
    enabled: !!build
  })

export const renameSession = (s: AgentSession, title: string): Promise<void> =>
  studio.agent.rename({ provider: s.provider, id: s.id }, title)

export const forkSession = (s: AgentSession, build: string): Promise<void> =>
  studio.agent
    .fork({ provider: s.provider, id: s.id }, build)
    .then((ref) => openSession(ref, build))

export async function removeSession(
  s: AgentSession,
  threads: Thread[],
  build: string
): Promise<void> {
  const live = threads.find(
    (t) => t.session === s.id && t.build === build && t.state.provider === s.provider
  )
  if (live) await closeThread(live.id, true)
  await studio.agent.remove({ provider: s.provider, id: s.id })
  // also a message still on its way, or its failed send would bring the draft back
  if (live) discardDraft(live.id, true)
  for (const d of matchingDrafts(build))
    if (d.provider === s.provider && d.session === s.id) discardDraft(d.id)
}
