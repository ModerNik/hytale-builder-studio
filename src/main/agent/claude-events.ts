import { liveId, type AgentMsg } from '@shared/api'

type Native = { type: string; [key: string]: unknown }
type Block = { type: string; [key: string]: unknown }
const blocks = (v: unknown): Block[] =>
  typeof v === 'string' ? [{ type: 'text', text: v }] : Array.isArray(v) ? v : []
const text = (v: unknown): string =>
  blocks(v)
    .map((b) => (b.type === 'text' ? String(b.text) : b.type === 'image' ? '[image]' : ''))
    .join('\n')
let n = 0

// what the CLI writes into the conversation, as the user, when a turn is stopped
const STOP_MARKER = /^\[Request interrupted by user(?: for tool use)?\]$/
const isMarker = (b: Block): boolean => b.type === 'text' && STOP_MARKER.test(String(b.text))
export const isStopMarker = (m: Native): boolean =>
  m.type === 'user' &&
  !m.parent_tool_use_id &&
  blocks((m.message as { content: unknown }).content).some(isMarker)
/** A stored notice of finished background work that made Claude start a turn; one read mid-turn is queued. */
export const startsOwnTurn = (m: Native): boolean =>
  m.type === 'user' &&
  (m.origin as { kind?: string } | undefined)?.kind === 'task-notification' &&
  !m.isQueuedCommand
export const stoppedEvent = (id: string): AgentMsg => ({
  type: 'turn-end',
  id: `${id}:stopped`,
  text: 'Stopped',
  error: false
})

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value))
    return value > 1e12 ? value : value * 1000
  if (typeof value === 'string' && value) {
    const ms = Date.parse(value)
    if (!Number.isNaN(ms)) return ms
  }
  return undefined
}

/** Preserve Claude's partial/final replacement and nested subagent transcript semantics. */
export function claudeEvents(m: Native): AgentMsg[] {
  const id = String(m.uuid ?? `claude:${++n}`)
  const parent = (m.parent_tool_use_id as string | null) ?? null
  const timestamp = parseTimestamp(m.timestamp)
  if (m.type === 'system' && m.subtype === 'compact_boundary')
    return [{ type: 'note', id, text: 'context compacted' }]
  if (m.type === 'stream_event') {
    const e = m.event as {
      type: string
      delta?: { type: string; text?: string; thinking?: string }
    }
    if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta')
      return [
        { type: 'text', id: liveId({ parent }), parent, text: e.delta.text ?? '', delta: true }
      ]
    // empty when the model hides its reasoning
    if (e.type === 'content_block_delta' && e.delta?.type === 'thinking_delta' && e.delta.thinking)
      return [
        {
          type: 'text',
          id: liveId({ parent, thought: true }),
          parent,
          text: e.delta.thinking,
          delta: true,
          thought: true
        }
      ]
  }
  if (m.type === 'assistant') {
    const result: AgentMsg[] = []
    blocks((m.message as { content: unknown }).content).forEach((b, i) => {
      if (b.type === 'text' && String(b.text).trim())
        result.push({
          type: 'text',
          id: `${id}:${i}`,
          parent,
          text: String(b.text),
          replaceLive: true,
          ...(timestamp !== undefined ? { timestamp } : {})
        })
      if (b.type === 'thinking' && String(b.thinking ?? '').trim())
        result.push({
          type: 'text',
          id: `${id}:${i}`,
          parent,
          text: String(b.thinking),
          replaceLive: true,
          thought: true,
          ...(timestamp !== undefined ? { timestamp } : {})
        })
      if (b.type === 'tool_use')
        result.push({
          type: 'tool',
          id: String(b.id),
          name: String(b.name),
          input: (b.input ?? {}) as Record<string, unknown>,
          parent,
          ...(timestamp !== undefined ? { timestamp } : {})
        })
    })
    if (m.error)
      result.push({
        type: 'note',
        id: `${id}:error`,
        text: `error: ${String(m.error)}`,
        error: true
      })
    return result
  }
  if (m.type === 'user') {
    const result: AgentMsg[] = []
    const content = blocks((m.message as { content: unknown }).content)
    for (const b of content)
      if (b.type === 'tool_result')
        result.push({
          type: 'tool-result',
          id: String(b.tool_use_id),
          text: text(b.content),
          error: b.is_error === true
        })
    const said = content
      .filter((b) => b.type === 'text' && !isMarker(b))
      .map((b) => String(b.text))
      .join('\n')
      .trim()
    if (said && !parent && !m.isSynthetic && !said.startsWith('<'))
      result.push({
        type: 'user',
        id: `${id}:0`,
        text: said,
        // read mid-turn: part of that turn, so not a point to rewind to
        ...(m.isQueuedCommand
          ? { steer: true }
          : typeof m.uuid === 'string'
            ? { point: m.uuid }
            : {}),
        ...(timestamp !== undefined ? { timestamp } : {})
      })
    return result
  }
  if (m.type === 'prompt_suggestion' && typeof m.suggestion === 'string' && m.suggestion.trim())
    return [{ type: 'suggestion', id, text: m.suggestion.trim() }]
  if (m.type === 'result') {
    const ok = m.subtype === 'success' && !m.is_error
    return [
      {
        type: 'turn-end',
        id,
        error: !ok,
        text: ok
          ? `done in ${Math.round(Number(m.duration_ms) / 100) / 10} s · ${String(m.num_turns)} turns`
          : `stopped: ${String(m.subtype).replace(/_/g, ' ')}${m.result ? ` · ${String(m.result).slice(0, 300)}` : ''}`
      }
    ]
  }
  return []
}
