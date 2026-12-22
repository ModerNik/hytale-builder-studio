// Development-only replay fixture schemas and secret/path sanitization.
import { z } from 'zod'
import { EFFORTS, MODES, PROVIDERS } from '@shared/constants'
import type { AgentCommand, AgentModel, AgentMsg, McpStatus, Provider } from '@shared/api'

export const BUILTIN_REPLAY_SCENARIOS = [
  'streamed-build',
  'long-history',
  'approvals',
  'plan-revision',
  'python-failure',
  'concurrent-variants',
  'disconnect'
] as const

export type BuiltinReplayScenario = (typeof BUILTIN_REPLAY_SCENARIOS)[number]

const QuestionOptionSchema = z.object({
  label: z.string(),
  description: z.string(),
  preview: z.string().optional()
})

const AgentQuestionSchema = z.object({
  id: z.string().min(1),
  header: z.string(),
  question: z.string().min(1),
  options: z.array(QuestionOptionSchema),
  multiSelect: z.boolean(),
  allowOther: z.boolean(),
  secret: z.boolean().optional()
})

export const ReplayStepSchema: z.ZodType<ReplayStep> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('wait'),
      ms: z.number().int().min(0).max(60_000)
    }),
    z.object({
      kind: z.literal('text-delta'),
      text: z.string(),
      id: z.string().optional(),
      parent: z.string().nullable().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('text'),
      text: z.string(),
      id: z.string().optional(),
      parent: z.string().nullable().optional(),
      replaceLive: z.boolean().optional(),
      plan: z.boolean().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('tool'),
      id: z.string().min(1),
      name: z.string().min(1),
      input: z.record(z.string(), z.unknown()).default({}),
      parent: z.string().nullable().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('tool-result'),
      id: z.string().min(1),
      text: z.string(),
      error: z.boolean().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('note'),
      text: z.string(),
      id: z.string().optional(),
      error: z.boolean().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('suggestion'),
      text: z.string().nullable(),
      id: z.string().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('mode'),
      mode: z.enum(MODES),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('ask'),
      id: z.string().min(1),
      tool: z.string().min(1),
      askKind: z.enum(['permission', 'plan', 'question']).optional(),
      input: z.record(z.string(), z.unknown()).default({}),
      title: z.string().nullable().optional(),
      reason: z.string().nullable().optional(),
      guard: z.string().nullable().optional(),
      rule: z.string().nullable().optional(),
      agent: z.string().nullable().optional(),
      questions: z.array(AgentQuestionSchema).optional(),
      onAllow: z.array(ReplayStepSchema).optional(),
      onDeny: z.array(ReplayStepSchema).optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('plan-loop'),
      idPrefix: z.string().min(1).optional(),
      initialPlan: z.string().min(1),
      revisedPlanTemplate: z.string().optional(),
      maxRevisions: z.number().int().min(1).max(10).optional(),
      onApproved: z.array(ReplayStepSchema).optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('write-file'),
      path: z.string().min(1),
      content: z.string(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('write-artifact'),
      path: z.string().min(1),
      variant: z.enum(['v1', 'v2', 'lane']).optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('usage'),
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      contextWindow: z.number().int().min(1).optional(),
      costUsd: z.number().min(0).optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('disconnect'),
      message: z.string().min(1),
      delayMs: z.number().int().min(0).max(60_000).optional()
    }),
    z.object({
      kind: z.literal('turn-end'),
      text: z.string(),
      error: z.boolean().optional(),
      delayMs: z.number().int().min(0).max(60_000).optional()
    })
  ])
)

export type ReplayStep =
  | { kind: 'wait'; ms: number }
  | { kind: 'text-delta'; text: string; id?: string; parent?: string | null; delayMs?: number }
  | {
      kind: 'text'
      text: string
      id?: string
      parent?: string | null
      replaceLive?: boolean
      plan?: boolean
      delayMs?: number
    }
  | {
      kind: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parent?: string | null
      delayMs?: number
    }
  | { kind: 'tool-result'; id: string; text: string; error?: boolean; delayMs?: number }
  | { kind: 'note'; text: string; id?: string; error?: boolean; delayMs?: number }
  | { kind: 'suggestion'; text: string | null; id?: string; delayMs?: number }
  | { kind: 'mode'; mode: (typeof MODES)[number]; delayMs?: number }
  | {
      kind: 'ask'
      id: string
      tool: string
      askKind?: 'permission' | 'plan' | 'question'
      input: Record<string, unknown>
      title?: string | null
      reason?: string | null
      guard?: string | null
      rule?: string | null
      agent?: string | null
      questions?: z.infer<typeof AgentQuestionSchema>[]
      onAllow?: ReplayStep[]
      onDeny?: ReplayStep[]
      delayMs?: number
    }
  | {
      kind: 'plan-loop'
      idPrefix?: string
      initialPlan: string
      revisedPlanTemplate?: string
      maxRevisions?: number
      onApproved?: ReplayStep[]
      delayMs?: number
    }
  | { kind: 'write-file'; path: string; content: string; delayMs?: number }
  | { kind: 'write-artifact'; path: string; variant?: 'v1' | 'v2' | 'lane'; delayMs?: number }
  | {
      kind: 'usage'
      inputTokens: number
      outputTokens: number
      contextWindow?: number
      costUsd?: number
      delayMs?: number
    }
  | { kind: 'disconnect'; message: string; delayMs?: number }
  | { kind: 'turn-end'; text: string; error?: boolean; delayMs?: number }

export const ReplayTurnMatchSchema = z.object({
  promptIncludes: z.string().optional(),
  promptRegex: z.string().optional(),
  lane: z.string().optional(),
  mode: z.enum(MODES).optional(),
  turnIndex: z.number().int().min(0).optional()
})

export const ReplayTurnScriptSchema = z.object({
  id: z.string().optional(),
  match: ReplayTurnMatchSchema.optional(),
  steps: z.array(ReplayStepSchema).min(1)
})

const AgentMsgSchema: z.ZodType<AgentMsg> = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user'),
    id: z.string(),
    text: z.string(),
    point: z.string().optional(),
    timestamp: z.number().optional()
  }),
  z.object({
    type: z.literal('text'),
    id: z.string(),
    text: z.string(),
    parent: z.string().nullable(),
    delta: z.boolean().optional(),
    replaceLive: z.boolean().optional(),
    plan: z.boolean().optional(),
    timestamp: z.number().optional()
  }),
  z.object({
    type: z.literal('tool'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
    parent: z.string().nullable()
  }),
  z.object({
    type: z.literal('tool-result'),
    id: z.string(),
    text: z.string(),
    error: z.boolean()
  }),
  z.object({
    type: z.literal('note'),
    id: z.string(),
    text: z.string(),
    error: z.boolean().optional()
  }),
  z.object({
    type: z.literal('turn-end'),
    id: z.string(),
    text: z.string(),
    error: z.boolean().optional()
  }),
  z.object({
    type: z.literal('suggestion'),
    id: z.string(),
    text: z.string().nullable()
  })
])

export const ReplaySeedSessionSchema = z.object({
  id: z.uuid(),
  build: z.string().min(1).default('*'),
  provider: z.enum(PROVIDERS).optional(),
  title: z.string().min(1),
  modified: z.number().int().nonnegative(),
  messages: z.array(AgentMsgSchema)
})

const AgentModelSchema: z.ZodType<AgentModel> = z.object({
  value: z.string().min(1),
  name: z.string().min(1),
  isDefault: z.boolean().optional(),
  efforts: z.array(z.enum(EFFORTS)).optional(),
  defaultEffort: z.enum(EFFORTS).optional()
})

const AgentCommandSchema: z.ZodType<AgentCommand> = z.object({
  name: z.string().min(1),
  description: z.string(),
  hint: z.string().default(''),
  skill: z.boolean().optional()
})

const McpStatusSchema: z.ZodType<McpStatus> = z.object({
  name: z.string().min(1),
  status: z.string(),
  scope: z.string().nullable(),
  error: z.string().nullable()
})

export const ReplayFixtureSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1),
  description: z.string().optional(),
  defaultDelayMs: z.number().int().min(0).max(5000).default(12),
  writeFiles: z.boolean().default(true),
  models: z.array(AgentModelSchema).optional(),
  commands: z.array(AgentCommandSchema).optional(),
  mcp: z.array(McpStatusSchema).optional(),
  seededSessions: z.array(ReplaySeedSessionSchema).optional(),
  turns: z.array(ReplayTurnScriptSchema).default([]),
  laneTurns: z.record(z.string(), z.array(ReplayTurnScriptSchema)).optional()
})

export type ReplayTurnScript = z.infer<typeof ReplayTurnScriptSchema>
export type ReplaySeedSession = z.infer<typeof ReplaySeedSessionSchema>
export type ReplayFixture = z.infer<typeof ReplayFixtureSchema>

export interface ReplayProviderOverride {
  provider?: Provider
  fixture: ReplayFixture
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, '<REDACTED_ANTHROPIC_KEY>'],
  [/\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g, '<REDACTED_API_KEY>'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, '<REDACTED_GITHUB_TOKEN>'],
  [/\bgithub[_]pat_[A-Za-z0-9_]{20,}\b/g, '<REDACTED_GITHUB_TOKEN>'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer <REDACTED_TOKEN>'],
  [/[A-Za-z]:\\Users\\[^\\/\s"']+/g, '<HOME>'],
  [/\/(?:Users|home)\/[^/\s"']+/g, '<HOME>']
]

/** Strips live credentials, bearer tokens, and host home-directory paths from replay text. */
export function sanitizeReplayText(text: string): string {
  let out = text
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out
}

function sanitizeUnknown(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeReplayText(value)
  if (Array.isArray(value)) return value.map(sanitizeUnknown)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeUnknown(v)
    }
    return out
  }
  return value
}

function sanitizeStep(step: ReplayStep): ReplayStep {
  switch (step.kind) {
    case 'text-delta':
    case 'text':
    case 'note':
      return { ...step, text: sanitizeReplayText(step.text) }
    case 'tool':
      return { ...step, input: sanitizeUnknown(step.input) as Record<string, unknown> }
    case 'tool-result':
    case 'turn-end':
      return { ...step, text: sanitizeReplayText(step.text) }
    case 'suggestion':
      return { ...step, text: step.text === null ? null : sanitizeReplayText(step.text) }
    case 'ask':
      return {
        ...step,
        input: sanitizeUnknown(step.input) as Record<string, unknown>,
        title: step.title ? sanitizeReplayText(step.title) : step.title,
        reason: step.reason ? sanitizeReplayText(step.reason) : step.reason,
        onAllow: step.onAllow?.map(sanitizeStep),
        onDeny: step.onDeny?.map(sanitizeStep)
      }
    case 'plan-loop':
      return {
        ...step,
        initialPlan: sanitizeReplayText(step.initialPlan),
        revisedPlanTemplate: step.revisedPlanTemplate
          ? sanitizeReplayText(step.revisedPlanTemplate)
          : undefined,
        onApproved: step.onApproved?.map(sanitizeStep)
      }
    case 'write-file':
      return { ...step, content: sanitizeReplayText(step.content) }
    case 'disconnect':
      return { ...step, message: sanitizeReplayText(step.message) }
    default:
      return step
  }
}

function sanitizeMsg(msg: AgentMsg): AgentMsg {
  switch (msg.type) {
    case 'user':
    case 'text':
    case 'note':
    case 'turn-end':
    case 'tool-result':
      return { ...msg, text: sanitizeReplayText(msg.text) }
    case 'tool':
      return { ...msg, input: sanitizeUnknown(msg.input) as Record<string, unknown> }
    case 'suggestion':
      return { ...msg, text: msg.text === null ? null : sanitizeReplayText(msg.text) }
  }
}

/** Returns a deep sanitized copy of a replay fixture safe to store or replay without live accounts. */
export function sanitizeReplayFixture(fixture: ReplayFixture): ReplayFixture {
  const laneTurns: Record<string, ReplayTurnScript[]> | undefined = fixture.laneTurns
    ? Object.fromEntries(
        Object.entries(fixture.laneTurns).map(([lane, list]) => [
          lane,
          list.map((t) => ({ ...t, steps: t.steps.map(sanitizeStep) }))
        ])
      )
    : undefined
  return {
    ...fixture,
    description: fixture.description ? sanitizeReplayText(fixture.description) : undefined,
    seededSessions: fixture.seededSessions?.map((s) => ({
      ...s,
      title: sanitizeReplayText(s.title),
      messages: s.messages.map(sanitizeMsg)
    })),
    turns: fixture.turns.map((t) => ({ ...t, steps: t.steps.map(sanitizeStep) })),
    ...(laneTurns ? { laneTurns } : {})
  }
}
