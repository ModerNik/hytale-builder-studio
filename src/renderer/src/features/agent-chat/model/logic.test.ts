import { describe, expect, it } from 'vitest'
import { matchCommands } from './logic'

describe('matchCommands', () => {
  const cmds = [
    { name: 'compact', description: 'Summarize the conversation' },
    { name: 'build-review', description: 'Review a draft' },
    { name: 'review', description: 'Open Review and wait' }
  ]
  it('opens only for a single sigil token', () => {
    expect(matchCommands('hello', ['/'], cmds).query).toBeNull()
    expect(matchCommands('/rev and more', ['/'], cmds).query).toBeNull()
    expect(matchCommands('$rev', ['/'], cmds).query).toBeNull()
    expect(matchCommands('/', ['/'], cmds).matches).toHaveLength(3)
  })
  it('ranks name prefixes first, then other name or description hits', () => {
    expect(matchCommands('/rev', ['/'], cmds).matches.map((c) => c.name)).toEqual([
      'review',
      'build-review'
    ])
    expect(matchCommands('$SUMM', ['$', '/'], cmds).matches.map((c) => c.name)).toEqual(['compact'])
    expect(matchCommands('/zzz', ['/'], cmds)).toEqual({ query: 'zzz', matches: [] })
  })
})
