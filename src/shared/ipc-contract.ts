import { z } from 'zod'

/** Sender identity policy enforced by the main IPC guard before parsing request data. */
export type IpcSenderPolicy = 'main-window'

/**
 * Declarative workspace and build path constraints derived from a validated IPC request.
 * Enforced by the main IPC guard before executing the handler.
 */
export interface IpcPathPolicy<TRequest> {
  /**
   * Build folder id(s) referenced by the request (e.g. `castle`, `_examples/showcase`).
   * The guard verifies each build exists under `<workspace>/builds/<build>` without traversal or link escape.
   */
  readonly build?: (request: TRequest) => string | readonly string[]
  /**
   * Workspace-relative POSIX file paths referenced by the request (e.g. `builds/<build>/...`).
   * The guard verifies each path stays inside `<workspace>` without `..` or link escape, and within
   * `builds/<build>/` when a single owning build is declared.
   */
  readonly repoPaths?: (request: TRequest) => readonly (string | null | undefined)[]
}

/** Explicit authorization and lifecycle policy attached to a contract-driven IPC channel. */
export interface IpcAuthMetadata<TRequest, TFeature extends string = string> {
  readonly sender: IpcSenderPolicy
  /**
   * Availability feature required before the handler runs, or `null` when no feature gate applies.
   * May be derived dynamically from the validated request.
   */
  readonly feature: TFeature | ((request: TRequest) => TFeature | null) | null
  /** Require a ready (non-busy) workspace before executing the handler. */
  readonly requireWorkspace: boolean
  /** Permit invocation while a workspace import/bootstrap/migration operation is active. */
  readonly allowDuringWorkspaceBusy: boolean
  /** Reject invocation while runtime installation or automatic preparation is active. */
  readonly blockDuringRuntimeBusy: boolean
  /** Require jobs, agent threads, variant lanes and pending reviews to be idle first. */
  readonly requireServicesIdle?: boolean
  /** Optional declarative workspace/build path checks enforced before executing the handler. */
  readonly paths?: Readonly<IpcPathPolicy<TRequest>>
}

/** Single-source-of-truth contract for one IPC invoke operation. */
export interface IpcContract<
  TChannel extends string,
  TRequestSchema extends z.ZodTypeAny,
  TResponseSchema extends z.ZodTypeAny,
  TFeature extends string = string
> {
  readonly channel: TChannel
  readonly request: TRequestSchema
  readonly response: TResponseSchema
  readonly auth: Readonly<IpcAuthMetadata<z.infer<TRequestSchema>, TFeature>>
}

export type IpcContractChannel<C> =
  C extends IpcContract<infer Ch, z.ZodTypeAny, z.ZodTypeAny, string> ? Ch : never

export type IpcContractRequest<C> =
  C extends IpcContract<string, infer Req, z.ZodTypeAny, string> ? z.infer<Req> : never

export type IpcContractResponse<C> =
  C extends IpcContract<string, z.ZodTypeAny, infer Res, string> ? z.infer<Res> : never

export type IpcContractAuth<C> =
  C extends IpcContract<string, infer Req, z.ZodTypeAny, infer Feat>
    ? Readonly<IpcAuthMetadata<z.infer<Req>, Feat>>
    : never

/** Defines and freezes an IPC contract so its authorization policy cannot be mutated at runtime. */
export function defineIpcContract<
  const TChannel extends string,
  TRequestSchema extends z.ZodTypeAny,
  TResponseSchema extends z.ZodTypeAny,
  TFeature extends string = string
>(
  spec: IpcContract<TChannel, TRequestSchema, TResponseSchema, TFeature>
): IpcContract<TChannel, TRequestSchema, TResponseSchema, TFeature> {
  const auth = spec.auth.paths
    ? Object.freeze({ ...spec.auth, paths: Object.freeze({ ...spec.auth.paths }) })
    : Object.freeze({ ...spec.auth })
  return Object.freeze({
    ...spec,
    auth
  })
}
