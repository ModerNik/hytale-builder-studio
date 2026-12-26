// What the thread lists do with a row: open, rename, fork, settle and remove it.
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { AgentSession, SessionRef } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { matchingDrafts, discardDraft } from './drafts'
import {
  activate,
  closeThread,
  follow,
  openSession,
  sessionRef,
  threadKey,
  useAgent,
  useThread
} from './agent'
import { sessionKey, setSettled, setUnread, useThreadMarks } from './thread-marks'
import { threadStatus, type ThreadRow } from './thread-list'

export const useAgentSessions = (build: string): UseQueryResult<AgentSession[]> =>
  useQuery({
    queryKey: ['agent-sessions', build],
    queryFn: () => studio.agent.sessions(build),
    enabled: !!build
  })

/** Clears the open thread's Done or Failed while the panel in `root` is on screen: docked panels stay mounted when hidden. */
export function useSeen(root: RefObject<HTMLElement | null>): void {
  const key = useThread(threadKey)
  const unread = useThreadMarks((s) => key in s.unread)
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting))
    io.observe(root.current!)
    return () => io.disconnect()
  }, [root])
  // before paint, so the header does not flash Done for the thread being read
  useLayoutEffect(() => {
    if (onScreen && unread) setUnread(key, null)
  }, [onScreen, unread, key])
}

export const renameSession = (ref: SessionRef, title: string): Promise<void> =>
  studio.agent.rename(ref, title)

/** For the popover or dialog around a list: Escape in the rename field only cancels the rename. */
export function keepOpenOnRename(e: KeyboardEvent): void {
  if ((e.target as Element).closest('form')) e.preventDefault()
}

export const forkSession = (ref: SessionRef, build: string): Promise<void> =>
  studio.agent.fork(ref, build).then((fork) => openSession(fork, build))

async function removeSession(ref: SessionRef, build: string): Promise<void> {
  const live = Object.values(useAgent.getState().threads).find(
    (t) => sessionRef(t)?.id === ref.id && t.build === build
  )
  if (live) await closeThread(live.id, true)
  await studio.agent.remove(ref)
  // also a message still on its way, or its failed send would bring the draft back
  if (live) discardDraft(live.id, true)
  for (const d of matchingDrafts(build))
    if (d.provider === ref.provider && d.session === ref.id) discardDraft(d.id)
  setSettled(sessionKey(ref), false)
  setUnread(sessionKey(ref), null)
}

/** Deletes or archives a row's session; without one, discards the unsent thread. */
export async function removeRow(row: ThreadRow, build: string): Promise<void> {
  if (row.ref) await removeSession(row.ref, build)
  else if (row.id) {
    await closeThread(row.id)
    discardDraft(row.id) // a project not opened yet has the draft but no thread
  }
  await queryClient.invalidateQueries({ queryKey: ['agent-sessions', build] })
}

/** Shows a row's conversation; false when something else was opened meanwhile. */
export async function openRow(row: ThreadRow, build: string): Promise<boolean> {
  if (row.id) {
    if (!useAgent.getState().threads[row.id]) follow(build)
    if (!useAgent.getState().threads[row.id]) return false
    activate(row.id)
  } else if (row.ref) await openSession(row.ref, build)
  const { active, threads } = useAgent.getState()
  return threads[active]?.build === build
}

/**
 * Done with a conversation: ends its idle agent and files it under Settled. The session and any
 * draft stay, and the next message brings it back.
 */
export async function settleThread(row: ThreadRow, endBackground = false): Promise<void> {
  const t = row.id ? useAgent.getState().threads[row.id] : undefined
  const status = t && threadStatus(t)
  if (status && !(status === 'waiting' && endBackground))
    throw new Error('This thread is still busy. Stop it or answer it before settling.')
  if (t) {
    await closeThread(t.id, true)
    // the row comes from the stored list now, and a turn that broke off did not refresh it
    void queryClient.invalidateQueries({ queryKey: ['agent-sessions', t.build] })
  }
  setSettled(row.key, true)
  setUnread(row.key, null)
}
