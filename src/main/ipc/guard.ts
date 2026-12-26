import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { posix } from 'path'
import { z } from 'zod'
import {
  BridgeCallSchema,
  IPC_CONTRACTS,
  JobSpecSchema,
  type Channel,
  type Feature,
  type IpcContract,
  type IpcPathPolicy,
  type Provider,
  type SessionRef,
  type Settings
} from '@shared/api'
import { getSettings, projectSettings, resolved } from '../app/settings'
import { jobFeature } from '@shared/availability'
import { perfByteLength, perfEnabled, perfRecordIpc } from '../app/perf'
import { toolPath } from '../workspace/paths'
import { buildDir } from '../workspace/projects'
import type { IpcContext } from '../index'

const OPERATION_FEATURES: Partial<Record<Channel, Feature>> = {
  'agent:send': 'ai',
  'agent:fork': 'ai',
  'agent:rewind': 'ai',
  'agent:attach': 'browse',
  'variants:start': 'variants',
  'variants:send': 'variants',
  'builds:create': 'newBuild',
  'builds:upgrade': 'engine',
  'schematic:choose': 'engine',
  'schematic:inspect': 'engine',
  'schematic:commit': 'engine',
  'ship:commit': 'commit',
  'ship:finalize': 'export',
  'ship:reveal': 'browse',
  'builds:list': 'browse',
  'builds:deleteVersion': 'browse',
  'builds:rename': 'browse',
  'builds:archive': 'browse',
  'builds:outSize': 'browse',
  'review:list': 'browse',
  'design:read': 'browse',
  'design:write': 'browse',
  'design:reveal': 'browse',
  'ship:results': 'browse',
  'refs:list': 'browse',
  'refs:add': 'browse',
  'refs:note': 'browse',
  'refs:update': 'browse',
  'refs:remove': 'browse',
  'blocks:list': 'browse',
  'blocks:catalog': 'browse',
  'edits:read': 'browse',
  'edits:save': 'browse',
  'site:readMeta': 'browse',
  'site:saveMeta': 'browse',
  'render:saveBuildPreview': 'browse'
}
const RUNTIME_EXCLUSIVE_CHANNELS = new Set<Channel>([
  'settings:set',
  'jobs:run',
  'bridge:call',
  'agent:send',
  'agent:rewind',
  'agent:install',
  'agent:login',
  'variants:start',
  'variants:send',
  'ship:commit',
  'runtime:diagnose',
  'runtime:identity',
  'setup:progress',
  'workspace:preview',
  'workspace:import',
  'workspace:recover',
  'workspace:bootstrap',
  'builds:create',
  'builds:upgrade',
  'hytale:pack',
  'schematic:choose',
  'schematic:inspect',
  'schematic:commit'
])

export type ContractHandler<
  TRequestSchema extends z.ZodTypeAny,
  TResponseSchema extends z.ZodTypeAny
> = (arg: z.infer<TRequestSchema>) => z.infer<TResponseSchema> | Promise<z.infer<TResponseSchema>>

export interface Handle {
  <S extends z.ZodTypeAny>(channel: Channel, schema: S, fn: (arg: z.infer<S>) => unknown): void
  contract<
    TChannel extends Channel,
    TRequestSchema extends z.ZodTypeAny,
    TResponseSchema extends z.ZodTypeAny
  >(
    contract: IpcContract<TChannel, TRequestSchema, TResponseSchema, Feature>,
    fn: ContractHandler<TRequestSchema, TResponseSchema>
  ): void
}

/**
 * Enforces declarative workspace, build folder, and repo-relative path checks before a contracted handler runs.
 * Rejects empty workspaces, unknown or escaping build folders, cross-build paths, and symlink/junction escapes.
 */
export function enforceContractPaths<TRequest>(
  workspace: string,
  paths: Readonly<IpcPathPolicy<TRequest>>,
  request: TRequest
): void {
  if (!workspace) throw new Error('Choose a writable workspace')
  const rawBuilds = paths.build ? paths.build(request) : []
  const builds = (typeof rawBuilds === 'string' ? [rawBuilds] : [...rawBuilds]).filter(Boolean)
  for (const build of builds) {
    buildDir(workspace, build)
    toolPath(workspace, posix.join('builds', build))
  }
  const repoPaths = paths.repoPaths ? paths.repoPaths(request) : []
  const owningPrefix = builds.length === 1 ? `${posix.join('builds', builds[0])}/` : null
  for (const rel of repoPaths) {
    if (!rel) continue
    if (owningPrefix && !rel.startsWith(owningPrefix)) {
      throw new Error(`${rel} is not in ${owningPrefix}`)
    }
    toolPath(workspace, rel)
  }
}

/** ipcMain.handle with the input checked by zod and the sender checked to be our window. */
export function createHandle(ctx: IpcContext): Handle {
  const { state, servicesIdle, workspaceReady, runtime, availability } = ctx

  /** Agent work is checked against the provider it runs on, not the one selected for new threads. */
  function agentSettings(channel: Channel, request: unknown): Settings | undefined {
    let provider: Provider | undefined
    if (channel === 'agent:send')
      provider = (request as { send: { provider: Provider } }).send.provider
    else if (channel === 'agent:fork' || channel === 'agent:rewind')
      provider = (request as { ref: SessionRef }).ref.provider
    else if (channel === 'variants:send') {
      const { build, lane } = request as { build: string; lane: string }
      provider = ctx.variants.state().find((v) => v.build === build && v.lane === lane)
        ?.data.provider
    }
    return provider && { ...resolved(), provider }
  }

  function handle<S extends z.ZodTypeAny>(
    channel: Channel,
    schema: S,
    fn: (arg: z.infer<S>) => unknown
  ): void {
    if (Object.prototype.hasOwnProperty.call(IPC_CONTRACTS, channel)) {
      throw new Error(
        `Channel "${channel}" is governed by an IPC contract; register it with handle.contract(...)`
      )
    }
    ipcMain.handle(channel, async (e: IpcMainInvokeEvent, arg: unknown) => {
      if (!state.win || e.sender !== state.win.webContents) throw new Error('unknown sender')
      if ((runtime.state.busy || state.preparing) && RUNTIME_EXCLUSIVE_CHANNELS.has(channel))
        throw new Error('Wait for runtime installation to finish, or cancel it first')
      if (
        state.workspaceBusy &&
        ![
          'window:state',
          'window:minimize',
          'window:toggleMaximize',
          'window:close',
          'workspace:state',
          'workspace:cancel',
          'workspace:open',
          'settings:get',
          'settings:detected',
          'runtime:state',
          'runtime:cancel',
          'setup:prepare',
          'app:report',
          'agent:state',
          'agent:pending',
          'agent:commands',
          'agent:mcp',
          'jobs:list',
          'variants:state',
          'variants:pending',
          'review:pending',
          'updater:get',
          'bridge:log',
          'perf:sample'
        ].includes(channel)
      )
        throw new Error('Wait for the workspace operation to finish, or cancel the import')
      const parsed = schema.parse(arg)
      let feature = OPERATION_FEATURES[channel]
      const jobSpec = channel === 'jobs:run' ? JobSpecSchema.parse(parsed) : null
      if (jobSpec) feature = jobFeature(jobSpec)
      const bridgeSpec = channel === 'bridge:call' ? BridgeCallSchema.parse(parsed) : null
      if (bridgeSpec)
        feature = ['render', 'compare'].includes(bridgeSpec.method) ? 'render' : 'engine'
      if (
        channel === 'ship:finalize' &&
        ((parsed as { targetDir?: string; destination?: unknown }).targetDir ||
          (parsed as { targetDir?: string; destination?: unknown }).destination)
      )
        feature = 'browse'
      if (feature) {
        const scoped =
          jobSpec && feature === 'render'
            ? projectSettings(jobSpec.build)
            : bridgeSpec?.patchline
              ? resolved(getSettings(), bridgeSpec.patchline)
              : agentSettings(channel, parsed)
        await availability.requireFor(
          scoped,
          feature,
          ...(jobSpec?.part === 'full' && !jobSpec.ship ? ['export' as const] : [])
        )
        workspaceReady()
        if ((runtime.state.busy || state.preparing) && RUNTIME_EXCLUSIVE_CHANNELS.has(channel))
          throw new Error('Wait for runtime installation to finish')
      }
      if (!perfEnabled || channel === 'perf:sample') {
        return fn(parsed)
      }
      const started = performance.now()
      const result = await fn(parsed)
      perfRecordIpc(channel, performance.now() - started, perfByteLength(result))
      return result
    })
  }

  function handleContract<
    TChannel extends Channel,
    TRequestSchema extends z.ZodTypeAny,
    TResponseSchema extends z.ZodTypeAny
  >(
    contract: IpcContract<TChannel, TRequestSchema, TResponseSchema, Feature>,
    fn: ContractHandler<TRequestSchema, TResponseSchema>
  ): void {
    const { channel, request, response, auth } = contract
    ipcMain.handle(channel, async (e: IpcMainInvokeEvent, arg: unknown) => {
      if (auth.sender === 'main-window' && (!state.win || e.sender !== state.win.webContents)) {
        throw new Error('unknown sender')
      }
      if ((runtime.state.busy || state.preparing) && auth.blockDuringRuntimeBusy) {
        throw new Error('Wait for runtime installation to finish, or cancel it first')
      }
      if (state.workspaceBusy && !auth.allowDuringWorkspaceBusy) {
        throw new Error('Wait for the workspace operation to finish, or cancel the import')
      }
      const parsed = request.parse(arg)
      if (auth.requireServicesIdle) servicesIdle()
      const feature = typeof auth.feature === 'function' ? auth.feature(parsed) : auth.feature
      if (feature) {
        await availability.requireFor(undefined, feature)
      }
      if (auth.requireWorkspace || feature || auth.paths) {
        workspaceReady()
      }
      if ((runtime.state.busy || state.preparing) && auth.blockDuringRuntimeBusy) {
        throw new Error('Wait for runtime installation to finish')
      }
      if (auth.paths) {
        enforceContractPaths(resolved().workspace, auth.paths, parsed)
      }
      if (!perfEnabled || channel === 'perf:sample') {
        const rawResult = await fn(parsed)
        return response.parse(rawResult)
      }
      const started = performance.now()
      const rawResult = await fn(parsed)
      const validated = response.parse(rawResult)
      perfRecordIpc(channel, performance.now() - started, perfByteLength(validated))
      return validated
    })
  }

  return Object.assign(handle, { contract: handleContract })
}
