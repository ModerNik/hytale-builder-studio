// Lightweight production-safe proxy for development-only provider replay.
// Keeps out/main/index.js small and ensures packaged builds never load or activate replay fixtures.
import { CAPABILITIES } from '@shared/constants'
import type {
  AgentCapabilities,
  AgentCommand,
  AgentModel,
  AgentMode,
  AgentMsg,
  AgentRewindPoint,
  AgentSend,
  AgentSession,
  AgentState,
  Effort,
  HistoryPage,
  McpStatus,
  PermissionAsk,
  Permit,
  Provider
} from '@shared/api'
import type { AgentDeps } from './agent'
import { offState } from './ask-queue'
import type { ReplayClock } from './replay-clock'
import type { BuiltinReplayScenario, ReplayFixture } from './replay-schema'

export type ReplaySpec = 'default' | BuiltinReplayScenario | string | ReplayFixture

export interface ReplayConfig {
  /** Built-in scenario name, `'default'` (full catalog), path to JSON fixture/dir, or inline fixture object. */
  spec: ReplaySpec
  /** Timing scale (`0` = instant microtask playback, `1` = fixture nominal ms). Ignored if `clock` is supplied. */
  timeScale?: number
  /** Deterministic seed for generated session/message IDs. */
  seed?: number
  /** Optional injected deterministic clock (e.g. ManualReplayClock in tests). */
  clock?: ReplayClock
  /** Persist replay sessions to `<home>/replay-sessions.json` (defaults to true). */
  persist?: boolean
}

export interface ReplayStoreHandle {
  current?: unknown
}

/**
 * Resolves `BS_PROVIDER_REPLAY*` environment variables strictly when `allowReplay` is true.
 * Packaged builds pass `allowReplay: false` so replay can never activate in production.
 */
export function resolveReplayEnv(
  env: NodeJS.ProcessEnv = process.env,
  allowReplay = false
): ReplayConfig | null {
  if (!allowReplay) return null
  const raw = env['BS_PROVIDER_REPLAY']?.trim()
  if (!raw || raw === '0' || raw.toLowerCase() === 'false' || raw.toLowerCase() === 'off') {
    return null
  }
  const spec = raw === '1' || raw.toLowerCase() === 'true' || raw === 'catalog' ? 'default' : raw
  const speedRaw = env['BS_PROVIDER_REPLAY_SPEED']?.trim()
  const speedParsed = speedRaw !== undefined && speedRaw !== '' ? Number(speedRaw) : undefined
  const timeScale =
    speedParsed !== undefined && Number.isFinite(speedParsed) && speedParsed >= 0
      ? speedParsed
      : env['VITEST']
        ? 0
        : 1
  const seedRaw = env['BS_PROVIDER_REPLAY_SEED']?.trim()
  const seedParsed = seedRaw !== undefined && seedRaw !== '' ? Number(seedRaw) : undefined
  const seed = seedParsed !== undefined && Number.isInteger(seedParsed) ? seedParsed : undefined
  return { spec, timeScale, seed }
}

export interface ReplayServiceContract {
  readonly capabilities: AgentCapabilities
  state: AgentState
  send(a: AgentSend): Promise<string | undefined>
  interrupt(): Promise<void>
  close(): void
  configure(model: string | null, effort: Effort | null): Promise<void>
  setMode(mode: AgentMode): Promise<void>
  pending(): PermissionAsk[]
  permit(p: Permit): void
  commands(): Promise<AgentCommand[]>
  mcp(): Promise<McpStatus[]>
  mcpToggle(name: string, enabled: boolean): Promise<void>
  sessions(build: string): Promise<AgentSession[]>
  history(id: string): Promise<AgentMsg[]>
  historyPage(id: string, opts?: { cursor?: string | null; limit?: number }): Promise<HistoryPage>
  fork(id: string, tag: string, point?: string): Promise<string>
  rewindPoints(id: string): Promise<AgentRewindPoint[]>
  rewind(id: string, tag: string, point: string): Promise<string | null>
  rename(id: string, title: string): Promise<void>
  remove(id: string): Promise<void>
  models(): Promise<AgentModel[]>
}

/**
 * Synchronous Service facade that dynamically imports the replay runtime on demand.
 */
export class ReplayServiceProxy implements ReplayServiceContract {
  readonly capabilities: AgentCapabilities
  state: AgentState
  private inner: ReplayServiceContract | null = null
  private loading: Promise<ReplayServiceContract> | null = null
  private closedBeforeLoad = false

  constructor(
    private d: AgentDeps,
    private provider: Provider,
    private home: string,
    private lane: string | null,
    private config: ReplayConfig,
    private storeHandle: ReplayStoreHandle
  ) {
    this.capabilities = CAPABILITIES[provider]
    this.state = offState(provider, this.capabilities)
  }

  private load(): Promise<ReplayServiceContract> {
    if (this.inner) return Promise.resolve(this.inner)
    if (!this.loading) {
      this.loading = import('./replay-agent').then(({ createReplayService }) => {
        const svc = createReplayService(
          {
            ...this.d,
            emit: (ch, payload) => {
              if (ch === 'agent:state') this.state = payload as AgentState
              this.d.emit(ch, payload)
            }
          },
          this.provider,
          this.home,
          this.lane,
          this.config,
          this.storeHandle
        )
        this.inner = svc
        this.state = svc.state
        if (this.closedBeforeLoad) {
          this.closedBeforeLoad = false
          svc.close()
        }
        return svc
      })
    }
    return this.loading
  }

  async send(a: AgentSend): Promise<string | undefined> {
    return (await this.load()).send(a)
  }
  async interrupt(): Promise<void> {
    if (this.inner) return this.inner.interrupt()
  }
  close(): void {
    if (this.inner) {
      this.inner.close()
      this.state = this.inner.state
    } else {
      this.closedBeforeLoad = true
      this.state = offState(this.provider, this.capabilities)
    }
  }
  async configure(model: string | null, effort: Effort | null): Promise<void> {
    return (await this.load()).configure(model, effort)
  }
  async setMode(mode: AgentMode): Promise<void> {
    return (await this.load()).setMode(mode)
  }
  pending(): PermissionAsk[] {
    return this.inner?.pending() ?? []
  }
  permit(p: Permit): void {
    this.inner?.permit(p)
  }
  async commands(): Promise<AgentCommand[]> {
    return (await this.load()).commands()
  }
  async mcp(): Promise<McpStatus[]> {
    return (await this.load()).mcp()
  }
  async mcpToggle(name: string, enabled: boolean): Promise<void> {
    return (await this.load()).mcpToggle(name, enabled)
  }
  async sessions(build: string): Promise<AgentSession[]> {
    return (await this.load()).sessions(build)
  }
  async history(id: string): Promise<AgentMsg[]> {
    return (await this.load()).history(id)
  }
  async historyPage(
    id: string,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    return (await this.load()).historyPage(id, opts)
  }
  async fork(id: string, tag: string, point?: string): Promise<string> {
    return (await this.load()).fork(id, tag, point)
  }
  async rewindPoints(id: string): Promise<AgentRewindPoint[]> {
    return (await this.load()).rewindPoints(id)
  }
  async rewind(id: string, tag: string, point: string): Promise<string | null> {
    return (await this.load()).rewind(id, tag, point)
  }
  async rename(id: string, title: string): Promise<void> {
    return (await this.load()).rename(id, title)
  }
  async remove(id: string): Promise<void> {
    return (await this.load()).remove(id)
  }
  async models(): Promise<AgentModel[]> {
    return (await this.load()).models()
  }
}
