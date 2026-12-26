import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it } from 'vitest'
import type { AgentMsg } from '@shared/api'
import { ChatLinks, stripHandoff, withHandoff } from './handoff'

const user = (text: string): AgentMsg => ({ type: 'user', id: crypto.randomUUID(), text })
const reply = (text: string, more: object = {}): AgentMsg =>
  ({ type: 'text', id: crypto.randomUUID(), parent: null, text, ...more }) as AgentMsg
const tool = (id: string, name: string, input: object): AgentMsg =>
  ({ type: 'tool', id, parent: null, name, input }) as AgentMsg
const result = (id: string, text: string, error = false): AgentMsg =>
  ({ type: 'tool-result', id, text, error }) as AgentMsg

it('puts the conversation beside the message and takes it out again', () => {
  const msgs = [user('Build a keep'), reply('Done.')]
  const sent = withHandoff('Add a door', msgs, 'claude')
  expect(sent).toMatch(
    /from Claude to you[^]*\[User\]\nBuild a keep[^]*\[Assistant\]\nDone\.[^]*Add a door$/
  )
  expect(stripHandoff(sent)).toBe('Add a door')
  // a slash command has to open the prompt
  const command = withHandoff('/hy-build tower', msgs, 'claude')
  expect(command.startsWith('/hy-build tower\n')).toBe(true)
  expect(stripHandoff(command)).toBe('/hy-build tower')
  expect(stripHandoff('Add a door')).toBe('Add a door')
  // a second switch quotes what the user typed, not the first handoff
  expect(withHandoff('Go on', [user(sent)], 'codex').split('Build a keep')).toHaveLength(1)
})

it('carries plans, answers and tool work, and leaves out thoughts and subagents', () => {
  const sent = withHandoff(
    'Go on',
    [
      user('Use $hy-build, then /compact it in docs/a.md or /tmp/x'),
      reply('secret thought', { thought: true }),
      reply('subagent text', { parent: 'p' }),
      tool('1', 'ExitPlanMode', { plan: 'Walls first' }),
      result('1', 'Approved'),
      tool('2', 'Bash', { command: 'npm test' }),
      result('2', 'x'.repeat(5000) + 'exit 1', true)
    ],
    'claude'
  )
  expect(sent).toContain('Walls first\nApproved')
  expect(sent).toMatch(/Bash \{"command":"npm test"\}\nFailed: \[shortened\] x+exit 1/)
  expect(sent).not.toMatch(/secret thought|subagent text|x{700}/)
  expect(sent).toContain('Use $\u2060hy-build, then /\u2060compact it in docs/a.md or /tmp/x')
})

it('keeps the first request and the newest messages when the conversation is too long', () => {
  const msgs = [
    user('First request'),
    ...Array.from({ length: 40 }, (_, i) => reply(`reply-${i} ` + 'y'.repeat(5000))),
    tool('1', 'Read', { file: 'a' }),
    user('Newest request')
  ]
  const sent = withHandoff('Go on', msgs, 'codex')
  expect(sent.length).toBeLessThan(65_000)
  expect(sent).toContain('First request')
  expect(sent).toContain('Newest request')
  expect(sent).toContain('reply-39 ')
  expect(sent).not.toContain('reply-0 ')
  const kept = sent.match(/reply-\d+ /g)!.length
  expect(sent).toContain(`${40 - kept} earlier items did not fit.`)
})

it('remembers which session continues which, and survives a damaged file', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio links '))
  try {
    const file = join(root, 'home', 'chat-links.json')
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()]
    new ChatLinks(file).set(b, { provider: 'claude', id: a })
    const links = new ChatLinks(file)
    expect(links.from(b)).toEqual({ provider: 'claude', id: a })
    expect([links.continued(a), links.continued(b)]).toEqual([true, false])
    links.set(b, undefined)
    expect(links.all()).toEqual({})
    writeFileSync(file, '{"cut')
    expect(links.all()).toEqual({})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
