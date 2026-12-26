// What a studio tool is; the tools themselves are listed in mcp.ts.
import type { z } from 'zod'
import type {
  AgentQuestion,
  AgentState,
  BridgeMethod,
  BridgeMethods,
  Feature,
  ReviewRequest,
  SavedRound,
  Settings
} from '@shared/api'
import type { ReviewService } from '../services/review-service'
import type { World } from '../workspace/site'
import type { WorldWorkerPool } from '../world/world-worker-pool'
import type { VariantService } from './variants'

export interface McpDeps {
  questions?(questions: AgentQuestion[], signal?: AbortSignal): Promise<Record<string, string[]>>
  show(path: string, build: string): void | Promise<void>
  sheet(paths: string[], build: string): void | Promise<void> // throws if a file is missing
  status(): unknown
  versions(build: string): Promise<string[]> // repo-relative .prefab.json or .lpf paths; throws for an unknown build
  ask(req: Omit<ReviewRequest, 'id'>, signal?: AbortSignal): Promise<SavedRound | null>
  requestReview?(
    req: { build: string; question: string; variants: string[]; parts: string[] },
    signal?: AbortSignal
  ): Promise<SavedRound | null>
  logRound(build: string, markdown: string): Promise<void>
  build: BuildDeps
}

/** What the tools that change a build (refs, brief, location, variants) need from the app. */
export interface BuildDeps {
  settings(): Settings // resolved
  /** Throws while the workspace is busy or something the feature needs is missing. */
  ready(feature: Feature, settings?: Settings): Promise<void>
  /** Throws while the runtime is being installed. */
  runtimeIdle(): void
  trash(path: string): Promise<void>
  design: Pick<ReviewService, 'readDesign' | 'writeDesign'>
  versions(build: string): Promise<string[]> // repo-relative .prefab.json or .lpf paths, newest first
  worlds(): Promise<World[]>
  terrain: Pick<WorldWorkerPool, 'readLowres'>
  bridge<M extends BridgeMethod>(
    build: string,
    method: M,
    params: BridgeMethods[M]['params']
  ): Promise<BridgeMethods[M]['result']>
  variants: VariantService
  broadcast(channel: string, payload: unknown): void // to the renderer
}

export type Result = { content: { type: 'text'; text: string }[] }
export const text = (v: unknown): Result => ({
  content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }]
})

export interface StudioTool {
  name: string
  mcpName?: string
  description: string
  shape: z.ZodRawShape
  /** Asks the user first; a function decides per call. */
  requiresApproval?: boolean | ((d: McpDeps, args: Record<string, unknown>) => Promise<boolean>)
  /** caller: the embedded thread that made the call; undefined over the companion server. */
  run(
    d: McpDeps,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    caller?: AgentState
  ): Promise<Result>
}

export function defineTool<S extends z.ZodRawShape>(def: {
  name: string
  mcpName?: string
  description: string
  shape: S
  requiresApproval?: boolean | ((d: McpDeps, args: z.infer<z.ZodObject<S>>) => Promise<boolean>)
  run(
    d: McpDeps,
    args: z.infer<z.ZodObject<S>>,
    signal?: AbortSignal,
    caller?: AgentState
  ): Promise<Result>
}): StudioTool {
  return def as unknown as StudioTool
}
