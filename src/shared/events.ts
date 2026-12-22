import type { McbEvent } from './api'

export const EVENT_PREFIX = '@hyb '

/** An `@hyb {json}` line as an event; null for human lines, or for event lines that don't parse. */
export function parseEvent(line: string): McbEvent | null {
  if (!line.startsWith(EVENT_PREFIX)) return null
  try {
    const e = JSON.parse(line.slice(EVENT_PREFIX.length))
    return e && typeof e === 'object' && typeof e.event === 'string' ? (e as McbEvent) : null
  } catch {
    return null
  }
}

export function extractBuildEvents(text: string): McbEvent[] {
  if (!text.includes(EVENT_PREFIX)) return []
  const events: McbEvent[] = []
  let start = 0
  const len = text.length
  while (start <= len) {
    let end = text.indexOf('\n', start)
    if (end < 0) end = len
    const raw =
      end > start && text.charCodeAt(end - 1) === 13
        ? text.slice(start, end - 1)
        : text.slice(start, end)
    const trimmed = raw.trim()
    if (trimmed.startsWith(EVENT_PREFIX)) {
      const parsed = parseEvent(trimmed)
      if (parsed) events.push(parsed)
    }
    if (end === len) break
    start = end + 1
  }
  return events
}

/** Splits a stream into lines: feed() chunks, get back the whole lines (CRLF or LF); flush() the rest. */
export function lineSplitter(): { feed(chunk: string): string[]; flush(): string[] } {
  let rest = ''
  return {
    feed(chunk) {
      const parts = (rest + chunk).split(/\r?\n/)
      rest = parts.pop()!
      return parts
    },
    flush() {
      const r = rest
      rest = ''
      return r ? [r] : []
    }
  }
}
