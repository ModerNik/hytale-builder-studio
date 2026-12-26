import { CAPABILITIES } from '@shared/constants'
import type { AgentSession, Provider, SessionRef } from '@shared/api'
import type { Draft } from './drafts'
import { busy, pristine, sessionRef, threadKey, type Thread } from './agent'
import { sessionKey, type Unread } from './thread-marks'

/** In the order they win, after T3 Code's thread statuses. */
export const THREAD_STATUSES = [
  'approval',
  'input',
  'working',
  'waiting',
  'failed',
  'done'
] as const
export type ThreadStatus = (typeof THREAD_STATUSES)[number]

export const needsYou = (s: ThreadStatus | null): boolean => s === 'approval' || s === 'input'

/** What taking a conversation off the list does to it; providers that cannot delete one archive it. */
export const removeVerb = (ref: SessionRef | null): 'Delete' | 'Archive' | 'Discard' =>
  !ref ? 'Discard' : CAPABILITIES[ref.provider].sessionRemove === 'archive' ? 'Archive' : 'Delete'

/** Null when there is nothing to report; `unread` is how a turn ended that the user has not seen yet. */
export function threadStatus(
  t: Pick<Thread, 'asks' | 'state' | 'sending'>,
  unread?: Unread
): ThreadStatus | null {
  if (t.asks.length) return t.asks.some((a) => a.kind !== 'question') ? 'approval' : 'input'
  if (busy(t.state) || t.sending) return 'working'
  if (t.state.background) return 'waiting'
  return unread?.outcome ?? null
}

export function threadTitle(t: Thread, sessions: AgentSession[] = []): string {
  return (
    sessions.find((s) => s.id === sessionRef(t)?.id)?.title ||
    t.title ||
    t.items.find((i) => i.kind === 'user')?.text.slice(0, 60) ||
    'New thread'
  )
}

export interface ThreadRow {
  key: string
  /** The live thread, or the unsent draft it can be restored from; null for a stored session. */
  id: string | null
  ref: SessionRef | null // null until the first message made a session
  provider: Provider
  title: string
  status: ThreadStatus | null
  at?: number
  settled: boolean
  /** Never had a session, so closing it is the only way out of the list. */
  discardable: boolean
  hasDraft: boolean
}

interface Sources {
  threads: Record<string, Thread>
  drafts: Record<string, Draft>
  settled: Record<string, true>
  unread: Record<string, Unread>
}

/** One row per conversation of a build, newest first: its live threads, unsent drafts and stored sessions. */
export function threadRows(
  build: string,
  sessions: AgentSession[],
  { threads, drafts, settled, unread }: Sources
): ThreadRow[] {
  const mine = Object.values(threads).filter((t) => t.build === build)
  const unsent = Object.values(drafts).filter((d) => d.build === build)
  const titled = (title: string, d?: Draft): string =>
    d ? `Draft · ${d.text.trim().slice(0, 60) || title}` : title

  const rows = mine.map((t): ThreadRow => {
    const key = threadKey(t)
    const modified = sessions.find((s) => sessionKey(s) === key)?.modified ?? 0
    return {
      key,
      id: t.id,
      ref: sessionRef(t),
      provider: t.state.provider,
      title: titled(threadTitle(t, sessions), drafts[t.id]),
      status: threadStatus(t, unread[key]),
      at: Math.max(modified, t.runEndedAt ?? t.runStartedAt ?? 0) || undefined,
      settled: key in settled,
      discardable: !sessionRef(t) && !busy(t.state) && !pristine(t),
      hasDraft: t.id in drafts
    }
  })
  const shown = new Set(rows.map((r) => r.key))
  for (const s of sessions) {
    const key = sessionKey(s)
    if (shown.has(key)) continue
    const draft = unsent.find((d) => d.provider === s.provider && d.session === s.id)
    rows.push({
      key,
      id: null,
      ref: { provider: s.provider, id: s.id },
      provider: s.provider,
      title: titled(s.title || s.id.slice(0, 8), draft),
      status: unread[key]?.outcome ?? null,
      at: s.modified,
      settled: key in settled,
      discardable: false,
      hasDraft: !!draft
    })
  }
  // a project that was not opened yet has its drafts on disk only
  for (const d of unsent)
    if (!d.session && !threads[d.id])
      rows.push({
        key: d.id,
        id: d.id,
        ref: null,
        provider: d.provider,
        title: titled('New thread', d),
        status: null,
        settled: false,
        discardable: true,
        hasDraft: true
      })
  return rows.sort((a, b) => (b.at ?? Infinity) - (a.at ?? Infinity) || 0)
}

/** The most pressing status among a build's threads, and how many share it. */
export function projectStatus(
  build: string,
  { threads, unread }: Pick<Sources, 'threads' | 'unread'>
): { status: ThreadStatus; count: number } | null {
  const mine = Object.values(threads).filter((t) => t.build === build)
  const live = new Set(mine.map(threadKey))
  const all = [
    ...mine.map((t) => threadStatus(t, unread[threadKey(t)])),
    ...Object.entries(unread)
      .filter(([key, u]) => u.build === build && !live.has(key))
      .map(([, u]) => u.outcome)
  ]
  const status = THREAD_STATUSES.find((s) => all.includes(s))
  return status ? { status, count: all.filter((s) => s === status).length } : null
}
