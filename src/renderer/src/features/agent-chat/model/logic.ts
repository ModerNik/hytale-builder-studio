// Pure helpers behind the composer's skill picker.

export type Command = { name: string; description?: string; hint?: string; skill?: boolean }

/**
 * The skill picker's query and matches for the composer text: open only while the text is one token
 * starting with a sigil ("/" for Claude Code, "$" or "/" for Codex). Name prefixes rank before other hits.
 */
export function matchCommands(
  text: string,
  sigils: readonly string[],
  commands: readonly Command[]
): { query: string | null; matches: Command[] } {
  const m = /^(\S)(\S*)$/.exec(text)
  if (!m || !sigils.includes(m[1])) return { query: null, matches: [] }
  const q = m[2].toLowerCase()
  const prefix: Command[] = []
  const rest: Command[] = []
  for (const c of commands) {
    const name = c.name.toLowerCase()
    if (name.startsWith(q)) prefix.push(c)
    else if (name.includes(q) || c.description?.toLowerCase().includes(q)) rest.push(c)
  }
  return { query: q, matches: [...prefix, ...rest] }
}
