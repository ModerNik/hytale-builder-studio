// What the Agent panel does besides rendering: rename and fork the active thread, edit or rewind a turn, and send a
// permission answer to the active thread.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Permit, Provider, SessionRef } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { errorMessage } from '@/shared/ui/feedback/errors'
import {
  activeThread,
  newThread,
  openSession,
  send,
  sessionRef,
  setThreadTitle,
  switchProvider,
  useAgent
} from './agent'

/** The provider picked for the open chat; a rewound copy goes on with it even when it is stored elsewhere. */
const pickedProvider = (): Provider => activeThread(useAgent.getState()).state.provider
async function openRewound(fork: SessionRef, build: string, provider: Provider): Promise<void> {
  await openSession(fork, build)
  const { active, threads } = useAgent.getState()
  if (threads[active]?.session === fork.id) switchProvider(provider)
}

export async function renameThread(
  ref: SessionRef | null,
  id: string,
  build: string,
  name: string
): Promise<void> {
  if (ref) await studio.agent.rename(ref, name)
  setThreadTitle(id, name)
  void queryClient.invalidateQueries({ queryKey: ['agent-sessions', build] })
}

export async function forkThread(ref: SessionRef, build: string, point?: string): Promise<void> {
  const id = toast.loading('Forking conversation…')
  try {
    const fork = await studio.agent.fork(ref, build, point)
    await openSession(fork, build)
    void queryClient.invalidateQueries({ queryKey: ['agent-sessions', build] })
    toast.success(point ? 'Forked conversation from this turn.' : 'Forked conversation.', { id })
  } catch (e) {
    toast.error(errorMessage(e), { id })
  }
}

export async function editMessageTurn(
  ref: SessionRef,
  build: string,
  point: string,
  text: string,
  files: string[] | null,
  attachments?: string[]
): Promise<void> {
  const origin = useAgent.getState().active
  const provider = pickedProvider()
  const fork = await studio.agent.rewind(ref, build, point, files)
  if (useAgent.getState().active !== origin) return
  if (fork) await openRewound(fork, build, provider)
  else newThread(build)
  void queryClient.invalidateQueries({ queryKey: ['agent-sessions', build] })
  const { active, threads } = useAgent.getState()
  if (fork && sessionRef(threads[active])?.id !== fork.id) return
  await send(text, { attachments, thread: active })
}

export const permitActive = (p: Permit): Promise<boolean> =>
  studio.agent.permit(useAgent.getState().active, p).then(
    () => true,
    (e) => {
      toast.error(errorMessage(e))
      return false
    }
  )

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- callers read the query state
export function useRewindPreview(refId: SessionRef | null, build: string, point: string | null) {
  return useQuery({
    queryKey: ['agent-rewind-files', refId, build, point],
    queryFn: () => studio.agent.rewindPreview(refId!, build, point!),
    enabled: !!refId && !!point,
    staleTime: 0,
    retry: false
  })
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the dialog reads all of it
export function useRewind(
  refId: SessionRef,
  build: string,
  onClose: () => void,
  initialPoint = ''
) {
  const [point, setPoint] = useState(initialPoint)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string>()
  const points = useQuery({
    queryKey: ['agent-rewind-points', refId, build],
    queryFn: () => studio.agent.rewindPoints(refId, build),
    staleTime: 0
  })
  const resolvedPoint =
    points.data && point && !points.data.some((p) => p.id === point) ? '' : point
  const preview = useRewindPreview(refId, build, resolvedPoint || null)
  const rewind = async (files: string[] | null): Promise<void> => {
    if (running || !resolvedPoint) return
    setRunning(true)
    setError(undefined)
    const provider = pickedProvider()
    try {
      const fork = await studio.agent.rewind(refId, build, resolvedPoint, files)
      if (fork) await openRewound(fork, build, provider)
      else newThread(build)
      void queryClient.invalidateQueries({ queryKey: ['agent-sessions', build] })
      onClose()
    } catch (e) {
      setError(errorMessage(e))
      void preview.refetch()
    } finally {
      setRunning(false)
    }
  }
  return { point: resolvedPoint, setPoint, running, error, setError, points, preview, rewind }
}
