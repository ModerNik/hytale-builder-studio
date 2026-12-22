import { describe, expect, it } from 'vitest'
import { CAPABILITIES, PROVIDERS } from '@shared/constants'
import {
  availableChatCommands,
  CHAT_COMMANDS,
  chatCommandUnavailableReason,
  composerPlaceholder,
  isChatCommandAvailable,
  parseChatCommand,
  skillSigils,
  type ChatCommand
} from './commands'

describe('provider capability command matrix', () => {
  it('filters chat commands, sigils and placeholders consistently for every provider', () => {
    const names = (p: (typeof PROVIDERS)[number]): string[] =>
      availableChatCommands(CAPABILITIES[p]).map((c) => c.name)

    expect(names('claude')).toEqual(Object.keys(CHAT_COMMANDS))
    expect(names('codex')).toEqual(Object.keys(CHAT_COMMANDS))
    expect(names('ollama')).toEqual(Object.keys(CHAT_COMMANDS).filter((c) => c !== 'model'))
    expect(names('antigravity')).toEqual(['clear', 'mcp', 'context', 'resume', 'rename', 'model'])

    expect(skillSigils(CAPABILITIES.claude)).toEqual(['/'])
    expect(skillSigils(CAPABILITIES.codex)).toEqual(['$', '/'])
    expect(skillSigils(CAPABILITIES.ollama)).toEqual(['$', '/'])
    expect(skillSigils(CAPABILITIES.antigravity)).toEqual(['/'])

    expect(composerPlaceholder(CAPABILITIES.claude)).not.toContain('$')
    expect(composerPlaceholder(CAPABILITIES.antigravity)).not.toContain('$')
    expect(composerPlaceholder(CAPABILITIES.codex)).toContain('$ for skills')
    expect(composerPlaceholder(CAPABILITIES.ollama)).toContain('$ for skills')
  })

  it('provides an unavailable reason for every disabled command and still parses typed commands', () => {
    for (const provider of PROVIDERS) {
      const caps = CAPABILITIES[provider]
      const listed = new Set(availableChatCommands(caps).map((c) => c.name))
      for (const cmd of Object.keys(CHAT_COMMANDS) as ChatCommand[]) {
        expect(parseChatCommand(`/${cmd}`)).toEqual({ name: cmd, args: '' })
        const available = isChatCommandAvailable(cmd, caps)
        expect(listed.has(cmd)).toBe(available)
        if (available) expect(chatCommandUnavailableReason(cmd, caps)).toBeNull()
        else expect(chatCommandUnavailableReason(cmd, caps)).toBeTruthy()
      }
    }
  })

  it('distinguishes capability fields where provider behavior differs', () => {
    expect(CAPABILITIES.claude).toMatchObject({
      variants: true,
      fork: true,
      rewind: true,
      editPrompt: true,
      checkpoints: true,
      compact: true,
      compactArgs: true,
      cost: true,
      effort: true,
      modelSelect: true,
      mcpToggle: true,
      skillPrefix: '/',
      attachments: true,
      planRevision: true,
      liveModeSwitch: true,
      sessionRemove: 'delete',
      modes: ['default', 'acceptEdits', 'auto', 'plan']
    })
    expect(CAPABILITIES.codex).toMatchObject({
      variants: true,
      fork: true,
      rewind: true,
      editPrompt: true,
      checkpoints: true,
      compact: true,
      compactArgs: false,
      cost: false,
      effort: true,
      modelSelect: true,
      mcpToggle: true,
      skillPrefix: '$',
      attachments: true,
      planRevision: true,
      liveModeSwitch: false,
      sessionRemove: 'archive',
      modes: ['default', 'auto', 'plan']
    })
    expect(CAPABILITIES.ollama).toMatchObject({
      variants: true,
      fork: true,
      rewind: true,
      editPrompt: true,
      checkpoints: true,
      compact: true,
      compactArgs: false,
      cost: false,
      effort: false,
      modelSelect: false,
      mcpToggle: true,
      skillPrefix: '$',
      attachments: true,
      planRevision: true,
      liveModeSwitch: false,
      sessionRemove: 'archive',
      modes: ['default', 'auto', 'plan']
    })
    expect(CAPABILITIES.antigravity).toMatchObject({
      variants: false,
      fork: false,
      rewind: false,
      editPrompt: false,
      checkpoints: false,
      compact: false,
      compactArgs: false,
      cost: false,
      effort: false,
      modelSelect: true,
      mcpToggle: false,
      skillPrefix: null,
      attachments: true,
      planRevision: false,
      liveModeSwitch: false,
      sessionRemove: 'archive',
      modes: ['default', 'acceptEdits', 'auto', 'plan']
    })
  })
})
