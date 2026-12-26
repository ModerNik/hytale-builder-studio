// Plain constants shared by main and renderer. No zod here: the renderer imports this at boot.
import type { AgentState, LinterSettings, LintRuleToggles } from './api'

export const PROJECT_NAME_MAX_LENGTH = 100

/** The companion MCP server for external agents (src/main/agent/mcp.ts), loopback only. */
export const MCP_PORT = 7342
export const MCP_URL = `http://127.0.0.1:${MCP_PORT}/mcp`

export const PROVIDERS = ['claude', 'codex', 'antigravity', 'ollama'] as const
export type Provider = (typeof PROVIDERS)[number]
export const PROVIDER_NAMES: Record<Provider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  ollama: 'Ollama'
}
/** The transcript line where a chat goes on with another provider. */
export const switchNote = (
  id: string,
  to: Provider
): { type: 'note'; id: string; text: string } => ({
  type: 'note',
  id: `switch:${id}`,
  text: `Switched to ${PROVIDER_NAMES[to]}`
})
// the Claude SDK's PermissionMode names: Manual, Accept edits, Auto (a classifier approves), Plan
export const MODES = ['default', 'acceptEdits', 'auto', 'plan'] as const
export type AgentMode = (typeof MODES)[number]
export type SkillPrefix = '/' | '$'
export type SessionRemoveMode = 'delete' | 'archive'
export interface AgentCapabilities {
  variants: boolean
  fork: boolean
  rewind: boolean
  editPrompt: boolean
  checkpoints: boolean
  compact: boolean
  compactArgs: boolean
  cost: boolean
  effort: boolean
  speed: boolean // a model may offer a faster tier
  modelSelect: boolean
  mcpToggle: boolean // MCP servers switch on and off in a live session
  skillPrefix: SkillPrefix | null // null when the provider has no discoverable skills
  attachments: boolean
  planRevision: boolean
  liveModeSwitch: boolean // permission mode can switch while a turn is running
  sessionRemove: SessionRemoveMode
  modes: readonly AgentMode[] // the permission modes the composer offers
}
const CLAUDE: AgentCapabilities = {
  variants: true,
  fork: true,
  rewind: true,
  editPrompt: true,
  checkpoints: true,
  compact: true,
  compactArgs: true,
  cost: true,
  effort: true,
  speed: true,
  modelSelect: true,
  mcpToggle: true,
  skillPrefix: '/',
  attachments: true,
  planRevision: true,
  liveModeSwitch: true,
  sessionRemove: 'delete',
  modes: ['default', 'acceptEdits', 'auto', 'plan'] as const
}
// no acceptEdits: Codex's workspace-write sandbox never asks for edits inside the workspace anyway
const CODEX: AgentCapabilities = {
  variants: true,
  fork: true,
  rewind: true,
  editPrompt: true,
  checkpoints: true,
  compact: true,
  compactArgs: false,
  cost: false,
  effort: true,
  speed: true,
  modelSelect: true,
  mcpToggle: true,
  skillPrefix: '$',
  attachments: true,
  planRevision: true,
  liveModeSwitch: false,
  sessionRemove: 'archive',
  modes: ['default', 'auto', 'plan'] as const
}
export const CAPABILITIES: Record<Provider, AgentCapabilities> = {
  claude: CLAUDE,
  codex: CODEX,
  antigravity: {
    ...CODEX,
    variants: false,
    fork: false,
    rewind: false,
    editPrompt: false,
    checkpoints: false,
    compact: false,
    effort: false,
    speed: false,
    mcpToggle: false,
    skillPrefix: null,
    planRevision: false,
    modes: CLAUDE.modes
  },
  ollama: { ...CODEX, effort: false, speed: false, modelSelect: false }
}
/** A thread or lane of this provider with no live session. */
export function offState(provider: Provider): AgentState {
  const capabilities = CAPABILITIES[provider]
  return {
    provider,
    capabilities,
    build: null,
    sessionId: null,
    status: 'off',
    background: false,
    mode: 'default',
    model: null,
    effort: null,
    speed: null,
    context: null,
    cost: capabilities.cost ? 0 : null,
    usage: null,
    auth: null,
    error: null
  }
}
export const SETUP_STEPS = ['welcome', 'workspace', 'runtime', 'hytale', 'ai', 'verify'] as const
/** UI scale steps for Ctrl - and Ctrl +, as in browsers. */
export const UI_SCALES = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const

export const LINT_RULES = [
  'invalid',
  'filler_broken',
  'filler_overlap',
  'support',
  'dark',
  'gap',
  'clip'
] as const
export const DEFAULT_LINT_RULES: LintRuleToggles = {
  invalid: true,
  filler_broken: true,
  filler_overlap: true,
  support: true,
  dark: true,
  gap: true,
  clip: true
}
export const DEFAULT_LINTER_SETTINGS: LinterSettings = {
  enabled: true,
  rules: { ...DEFAULT_LINT_RULES }
}
export const MAX_JOBS = 30 // finished jobs main and the renderer keep, newest first
/** Trims a newest-first job list; a running job is never dropped, however many builds run at once. */
export const recentJobs = <J extends { state: string }>(jobs: J[]): J[] =>
  jobs.filter((job, i) => i < MAX_JOBS || job.state === 'running')
export const MAX_JOB_LOG = 5000 // lines a job keeps: the tail, where a failure's traceback is
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
