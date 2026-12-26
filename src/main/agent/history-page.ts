import type { AgentMsg, HistoryPage } from '@shared/api'

export const DEFAULT_HISTORY_PAGE_TURNS = 40

/**
 * Slices a chronological AgentMsg list backward on top-level user-turn boundaries so tool calls,
 * tool results, and nested subagent messages stay together within the same page.
 * `cursor` is the stringified exclusive end index for the next older slice.
 */
export function sliceHistoryMessages(
  messages: readonly AgentMsg[],
  opts?: { cursor?: string | null; limit?: number }
): HistoryPage {
  const total = messages.length
  if (total === 0) return { messages: [], cursor: null, hasMore: false }

  let end = total
  if (opts?.cursor != null) {
    const parsed = Number.parseInt(opts.cursor, 10)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { messages: [], cursor: null, hasMore: false }
    }
    end = Math.min(total, parsed)
  }

  const limit = Math.max(1, Math.floor(opts?.limit ?? DEFAULT_HISTORY_PAGE_TURNS))
  const turnStarts: number[] = []
  for (let i = 0; i < end; i++) {
    const m = messages[i]
    if (i === 0 || (m.type === 'user' && !m.steer)) turnStarts.push(i)
  }

  const start = turnStarts.length > limit ? turnStarts[turnStarts.length - limit] : 0
  return {
    messages: messages.slice(start, end),
    cursor: start > 0 ? String(start) : null,
    hasMore: start > 0
  }
}
