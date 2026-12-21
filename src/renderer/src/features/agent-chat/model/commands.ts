import type { AgentCapabilities } from '@shared/api'
import type { Command } from './logic'

export const CHAT_COMMANDS = {
  compact: 'Summarize older messages to free context',
  clear: 'Start a fresh thread for this build',
  skills: 'Browse available skills',
  mcp: 'View and manage MCP servers',
  rewind: 'Continue from before a previous turn',
  fork: 'Copy this conversation into a new thread',
  context: 'Inspect context usage',
  resume: 'Open a saved conversation',
  rename: 'Rename this conversation',
  model: 'Open the model and effort menu'
} as const

export type ChatCommand = keyof typeof CHAT_COMMANDS
export type ChatCommandResult = 'skills' | 'model' | void

export const chatCommands: Command[] = Object.entries(CHAT_COMMANDS).map(([name, description]) => ({
  name,
  description,
  hint: name === 'rename' ? '[name]' : undefined
}))

export function chatCommandUnavailableReason(
  name: ChatCommand,
  capabilities: AgentCapabilities
): string | null {
  switch (name) {
    case 'compact':
      return capabilities.compact
        ? null
        : 'Conversation compaction is unavailable for this provider.'
    case 'rewind':
      return capabilities.rewind ? null : 'Rewind is unavailable for this provider.'
    case 'fork':
      return capabilities.fork ? null : 'Forking is unavailable for this provider.'
    case 'skills':
      return capabilities.skillPrefix !== null ? null : 'Skills are unavailable for this provider.'
    case 'model':
      return capabilities.modelSelect || capabilities.effort
        ? null
        : 'Choose the model in Settings → AI assistant.'
    default:
      return null
  }
}

export function isChatCommandAvailable(
  name: ChatCommand,
  capabilities: AgentCapabilities
): boolean {
  return chatCommandUnavailableReason(name, capabilities) === null
}

export function availableChatCommands(capabilities: AgentCapabilities): Command[] {
  return chatCommands.filter((c) => isChatCommandAvailable(c.name as ChatCommand, capabilities))
}

export function skillSigils(capabilities: AgentCapabilities): string[] {
  return capabilities.skillPrefix === '$' ? ['$', '/'] : ['/']
}

export function composerPlaceholder(capabilities: AgentCapabilities): string {
  return `Ask the agent (/ for commands${capabilities.skillPrefix === '$' ? ', $ for skills' : ''})`
}

export function parseChatCommand(text: string): { name: ChatCommand; args: string } | null {
  const m = /^\/([a-z]+)(?:[^\S\r\n]+(.*))?$/i.exec(text.trim())
  if (!m) return null
  const name = m[1].toLowerCase()
  return Object.hasOwn(CHAT_COMMANDS, name)
    ? { name: name as ChatCommand, args: m[2]?.trim() ?? '' }
    : null
}
