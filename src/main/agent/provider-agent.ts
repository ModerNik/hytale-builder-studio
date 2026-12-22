import { join } from 'path'
import type {
  AgentCapabilities,
  AgentCommand,
  AgentMode,
  AgentMsg,
  AgentRewindPoint,
  AgentRewindPreview,
  AgentSend,
  AgentState,
  Effort,
  HistoryPage,
  McpStatus,
  PermissionAsk,
  Permit,
  Provider,
  ProviderDiagnostic,
  SessionRef,
  ToolOutputChunk
} from '@shared/api'
import { AgentService, NO_KEY, type AgentDeps } from './agent'
import { CodexAgent } from './codex-agent'
import { claudePrerequisites, ollamaModels, providerExecutable } from './provider-config'
import { CliLogin, signedIn } from './provider-setup'
import { findAntigravity, findCodex, findGitBash } from '../runtime/detect'
import { AntigravityAgent } from './antigravity-agent'
import { CAPABILITIES, PROVIDERS } from '@shared/constants'
import { AgentCheckpoints, type CheckpointPlan } from './agent-checkpoints'
import { ToolOutputStore } from './tool-output'
import {
  ReplayServiceProxy,
  resolveReplayEnv,
  type ReplayConfig,
  type ReplayStoreHandle
} from './replay-proxy'

/** At most this many threads hold a live session; a new one closes the oldest idle thread. */
const MAX_LIVE = 4
export type Service = AgentService | CodexAgent | AntigravityAgent | ReplayServiceProxy
const working = (s: AgentState): boolean => s.status === 'running' || s.status === 'starting'

export interface ProviderAgentOptions {
  /** Must be false in packaged builds so `BS_PROVIDER_REPLAY` can never activate in production. */
  allowReplay?: boolean
  /** Explicit development/test replay configuration overriding `BS_PROVIDER_REPLAY`. */
  replay?: ReplayConfig | null
}

/** Dispatch at the process boundary, one service per Agent panel thread (like VariantService lanes).
 * The primary service never sends: it owns Codex sign-in, stored sessions and models. VariantService lanes are
 * made here too (lane()), so they run on whichever provider is selected. */
export class ProviderAgent {
  private cliLogin = new CliLogin()
  private primary: Service
  private provider: Provider
  // least recently sent first, so eviction takes the first idle one
  private threads = new Map<string, Service>()
  private checkpoints: AgentCheckpoints
  private rewinding = new Set<string>()
  private toolOutputs: ToolOutputStore
  private replayConfig: ReplayConfig | null
  private replayStore: ReplayStoreHandle = {}

  constructor(
    private d: AgentDeps,
    private home: string,
    private openAuth: (url: string) => Promise<void>,
    options?: ProviderAgentOptions
  ) {
    this.provider = d.settings().provider
    const allowReplay = options?.allowReplay ?? false
    this.replayConfig = allowReplay
      ? (options?.replay ?? resolveReplayEnv(process.env, true))
      : null
    this.checkpoints = new AgentCheckpoints({ storeDir: join(home, 'checkpoints') })
    void this.checkpoints.recoverInterruptedRestores().catch(() => undefined)
    this.toolOutputs = new ToolOutputStore({
      spillDir: join(home, 'tool-outputs'),
      reloadFromSession: async (ref, toolId) => {
        if (ref.provider !== this.provider) return null
        const raw = await this.primary.history(ref.id)
        for (let i = raw.length - 1; i >= 0; i--) {
          const m = raw[i]
          if (m.type === 'tool-result' && m.id === toolId) return m.text
        }
        return null
      }
    })
    this.primary = this.create(null)
  }
  // shortcut: one app-server per thread, multiplex one connection if memory becomes a problem
  private make(
    emit: AgentDeps['emit'],
    lane: string | null,
    checkpoint?: AgentDeps['checkpoint']
  ): Service {
    if (lane && !CAPABILITIES[this.provider].variants)
      throw new Error('The selected provider cannot isolate parallel variant edits.')
    if (this.replayConfig) {
      return new ReplayServiceProxy(
        { ...this.d, emit, checkpoint },
        this.provider,
        join(this.home, 'replay'),
        lane,
        this.replayConfig,
        this.replayStore
      )
    }
    if (this.provider === 'antigravity')
      return new AntigravityAgent({ ...this.d, emit, checkpoint }, join(this.home, 'antigravity'))
    return this.provider === 'claude'
      ? new AgentService({ ...this.d, emit, checkpoint }, lane)
      : new CodexAgent(
          {
            ...this.d,
            emit,
            checkpoint,
            home: join(this.home, this.provider),
            openAuth: this.openAuth
          },
          this.provider,
          lane
        )
  }
  private create(thread: string | null): Service {
    let wasWorking = false
    const service: Service = this.make(
      (ch, data) => {
        if (thread && ch === 'agent:state') {
          const state = data as AgentState
          if (state.status === 'off' && wasWorking) this.checkpoints.cancel(thread)
          wasWorking = working(state)
        }
        const out =
          ch === 'agent:msg'
            ? this.toolOutputs.compactMessage(data as AgentMsg, {
                scope: thread ? `thread:${thread}` : 'primary',
                sessionRef: service.state.sessionId
                  ? { provider: this.provider, id: service.state.sessionId }
                  : undefined
              })
            : data
        this.d.emit(ch, { thread, data: out })
      },
      null,
      thread ? (session, turn) => this.checkpoints.finish(thread, session, turn) : undefined
    )
    return service
  }
  /** A parallel variant lane (main/variants.ts) on the selected provider, held to its own files. */
  lane(lane: string, emit: AgentDeps['emit']): Service {
    const service: Service = this.make((ch, data) => {
      const out =
        ch === 'agent:msg'
          ? this.toolOutputs.compactMessage(data as AgentMsg, {
              scope: `lane:${lane}`,
              sessionRef: service.state.sessionId
                ? { provider: this.provider, id: service.state.sessionId }
                : undefined
            })
          : data
      emit(ch, out)
    }, lane)
    return service
  }
  get selected(): Provider {
    return this.provider
  }
  get isReplay(): boolean {
    return this.replayConfig !== null
  }
  get capabilities(): AgentCapabilities {
    return this.primary.capabilities ?? CAPABILITIES[this.provider]
  }
  state(): { primary: AgentState; threads: Record<string, AgentState> } {
    return {
      primary: this.primary.state,
      threads: Object.fromEntries([...this.threads].map(([id, t]) => [id, t.state]))
    }
  }
  get authenticating(): boolean {
    return (
      this.cliLogin.active || (this.primary instanceof CodexAgent && this.primary.authenticating)
    )
  }
  busy(): boolean {
    return (
      this.authenticating ||
      this.rewinding.size > 0 ||
      [...this.threads.values()].some((t) => working(t.state))
    )
  }
  select(): void {
    this.closeAll()
    this.primary.close()
    this.provider = this.d.settings().provider
    this.primary = this.create(null)
    this.d.emit('agent:state', { thread: null, data: this.primary.state })
  }
  private check(ref: SessionRef): void {
    if (ref.provider !== this.provider)
      throw new Error('Select this session’s provider in Settings before opening it.')
  }
  private liveIn(id: string): string | undefined {
    return [...this.threads].find(
      ([, t]) => t.state.status !== 'off' && t.state.sessionId === id
    )?.[0]
  }
  async send(thread: string, a: AgentSend): Promise<string | undefined> {
    if (a.provider !== this.provider)
      throw new Error('Provider changed. Reopen the Agent panel before sending.')
    if (a.resume) this.check(a.resume)
    if (this.authenticating) throw new Error('Finish or cancel provider sign-in before sending.')
    if (this.rewinding.has(a.build)) throw new Error('Wait for the conversation rewind to finish.')
    const mode = a.mode ?? 'default'
    if (!this.capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    if (a.effort && !this.capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    if (a.attachments?.length && !this.capabilities.attachments)
      throw new Error('Attachments are unavailable for this provider.')
    const isCompact = /^\/compact(?:\s|$)/.test(a.text)
    if (isCompact) {
      if (!this.capabilities.compact)
        throw new Error('Conversation compaction is unavailable for this provider.')
      if (a.text.trim() !== '/compact' && !this.capabilities.compactArgs)
        throw new Error('Compact instructions are unavailable for this provider.')
    }
    const holder = a.resume && this.liveIn(a.resume.id)
    if (holder && holder !== thread)
      throw new Error('This session is already open in another thread. Switch to that thread.')
    let s = this.threads.get(thread)
    if (s && working(s.state)) {
      if (s instanceof AgentService) {
        this.checkpoints.invalidate(
          thread,
          'concurrent',
          'A follow-up message ran before the previous turn finished.'
        )
      }
      return s.send(a)
    }
    if (!s || s.state.status === 'off') this.makeRoom()
    s ??= this.create(thread)
    this.threads.delete(thread)
    this.threads.set(thread, s)
    if (this.capabilities.checkpoints && !isCompact) {
      const isolated = ![...this.threads].some(
        ([id, t]) => id !== thread && t.state.build === a.build && working(t.state)
      )
      await this.checkpoints.start(thread, this.d.settings().workspace, a.build, isolated)
    }
    try {
      return await s.send(a)
    } catch (e) {
      this.checkpoints.cancel(thread)
      throw e
    }
  }
  private makeRoom(): void {
    const live = [...this.threads.values()].filter((t) => t.state.status !== 'off')
    if (live.length < MAX_LIVE) return
    const idle = [...this.threads].find(([, t]) => t.state.status === 'idle')
    if (!idle)
      throw new Error(
        `${MAX_LIVE} agent threads are working. Wait for one to finish or stop one, then send again.`
      )
    this.close(idle[0])
  }
  async interrupt(thread: string): Promise<void> {
    await this.threads.get(thread)?.interrupt()
  }
  /** Ends the thread's live session; it stays resumable. */
  close(thread: string): void {
    this.checkpoints.cancel(thread)
    this.threads.get(thread)?.close()
    this.threads.delete(thread)
  }
  closeAll(): void {
    for (const id of [...this.threads.keys()]) this.close(id)
    this.toolOutputs.clearAll()
  }
  dispose(): void {
    for (const id of [...this.threads.keys()]) this.close(id)
    this.toolOutputs.dispose()
  }
  async configure(thread: string, model: string | null, effort: Effort | null): Promise<void> {
    if (effort && !this.capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    const s = this.threads.get(thread)
    if (model !== null && !this.capabilities.modelSelect && model !== s?.state.model)
      throw new Error('Changing the model here is unavailable for this provider.')
    await s?.configure(model, effort)
  }
  async setMode(thread: string, mode: AgentMode): Promise<void> {
    if (!this.capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    const s = this.threads.get(thread)
    if (s && working(s.state) && !this.capabilities.liveModeSwitch)
      throw new Error('Wait for the current turn to finish before changing the mode.')
    await s?.setMode(mode)
  }
  pending(): { thread: string; ask: PermissionAsk }[] {
    return [...this.threads].flatMap(([thread, t]) => t.pending().map((ask) => ({ thread, ask })))
  }
  permit(thread: string, p: Permit): void {
    this.threads.get(thread)?.permit(p)
  }
  /** Claude asks the thread's live session; Codex lists the workspace skills, the same for every thread. */
  commands(thread: string | null): Promise<AgentCommand[]> {
    if (!this.capabilities.skillPrefix) return Promise.resolve([])
    const live = thread && this.provider === 'claude' ? this.threads.get(thread) : undefined
    return (live ?? this.primary).commands()
  }
  async mcp(thread: string | null): Promise<McpStatus[]> {
    return (await (thread ? this.threads.get(thread) : this.primary)?.mcp()) ?? []
  }
  async mcpToggle(thread: string, name: string, enabled: boolean): Promise<void> {
    if (!this.capabilities.mcpToggle)
      throw new Error('Switching MCP servers is unavailable for this provider.')
    const s = this.threads.get(thread)
    if (!s) throw new Error('Send a message first: MCP servers start with the session.')
    return s.mcpToggle(name, enabled)
  }
  sessions(build: string): ReturnType<AgentService['sessions']> {
    return this.primary.sessions(build)
  }
  async history(ref: SessionRef): Promise<AgentMsg[]> {
    this.check(ref)
    const msgs = await this.primary.history(ref.id)
    return this.toolOutputs.compactMessages(msgs, {
      scope: `session:${ref.provider}:${ref.id}`,
      sessionRef: ref
    })
  }
  async historyPage(
    ref: SessionRef,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    this.check(ref)
    const page = await this.primary.historyPage(ref.id, opts)
    return {
      ...page,
      messages: this.toolOutputs.compactMessages(page.messages, {
        scope: `session:${ref.provider}:${ref.id}`,
        sessionRef: ref
      })
    }
  }
  readToolOutput(id: string, opts?: { offset?: number; limit?: number }): Promise<ToolOutputChunk> {
    return this.toolOutputs.read(id, opts)
  }
  readFullToolOutput(id: string): Promise<string> {
    return this.toolOutputs.readFull(id)
  }
  /** tag: the build, or `<build>#<lane>` for a variant lane, so lanes stay out of the panel's list. */
  async fork(ref: SessionRef, tag: string, point?: string): Promise<SessionRef> {
    this.check(ref)
    if (!this.capabilities.fork)
      throw new Error('Forking conversations is unavailable for this provider.')
    if (point) this.assertIdleSession(ref, 'forking')
    const sourcePoints =
      this.capabilities.checkpoints && !tag.includes('#') && !point
        ? await this.primary.rewindPoints(ref.id).catch(() => null)
        : null
    const id = await this.primary.fork(ref.id, tag, point)
    if (sourcePoints?.length) {
      const forkedPoints = await this.primary.rewindPoints(id).catch(() => null)
      if (forkedPoints && forkedPoints.length === sourcePoints.length) {
        await this.checkpoints
          .aliasSessionTurns(
            this.d.settings().workspace,
            tag,
            ref.id,
            id,
            sourcePoints.map((p, idx) => [p.id, forkedPoints[idx].id] as const)
          )
          .catch(() => undefined)
      }
    }
    return { provider: this.provider, id }
  }

  async rewindPoints(ref: SessionRef, build?: string): Promise<AgentRewindPoint[]> {
    this.check(ref)
    if (!this.capabilities.rewind)
      throw new Error('Rewinding conversations is unavailable for this provider.')
    this.assertIdleSession(ref)
    const points = await this.primary.rewindPoints(ref.id)
    if (!build || !this.capabilities.checkpoints || !points.length) return points
    const statusByTurn = await this.checkpoints.describeTurns(
      this.d.settings().workspace,
      build,
      ref.id,
      points.map((p) => p.id)
    )
    return points.map((p) => ({
      ...p,
      checkpoint: statusByTurn[p.id]
    }))
  }

  private assertIdleSession(ref: SessionRef, action = 'rewinding'): void {
    const live = this.liveIn(ref.id)
    if (live && working(this.threads.get(live)!.state))
      throw new Error(`Wait for the current turn to finish before ${action}.`)
  }

  private async rewindTurns(
    ref: SessionRef,
    point: string
  ): Promise<{ turns: string[]; keptTurns: string[] }> {
    const points = await this.rewindPoints(ref)
    const at = points.findIndex((p) => p.id === point)
    if (at < 0) throw new Error('That turn is no longer in the conversation.')
    return {
      turns: points.slice(at).map((p) => p.id),
      keptTurns: points.slice(0, at).map((p) => p.id)
    }
  }

  async rewindPreview(ref: SessionRef, build: string, point: string): Promise<AgentRewindPreview> {
    if (!this.capabilities.rewind)
      return { files: [], unavailable: 'Rewinding conversations is unavailable for this provider.' }
    if (!this.capabilities.checkpoints)
      return { files: [], unavailable: 'File checkpoints are unavailable for this provider.' }
    try {
      const { turns } = await this.rewindTurns(ref, point)
      const { files } = await this.checkpoints.plan(
        this.d.settings().workspace,
        build,
        ref.id,
        turns
      )
      return { files, unavailable: null }
    } catch (e) {
      return { files: [], unavailable: e instanceof Error ? e.message : String(e) }
    }
  }

  async rewind(
    ref: SessionRef,
    build: string,
    point: string,
    files: string[] | null,
    assertIdle: () => void
  ): Promise<SessionRef | null> {
    this.check(ref)
    if (!this.capabilities.rewind)
      throw new Error('Rewinding conversations is unavailable for this provider.')
    if (files && !this.capabilities.checkpoints)
      throw new Error('File checkpoints are unavailable for this provider.')
    this.assertIdleSession(ref)
    if (this.rewinding.has(build)) throw new Error('A rewind is already running on this build.')
    const owned = (await this.sessions(build)).some((session) => session.id === ref.id)
    if (!owned) throw new Error('This conversation does not belong to the open build.')
    this.assertIdleSession(ref)
    if (this.rewinding.has(build)) throw new Error('A rewind is already running on this build.')
    this.rewinding.add(build)
    const service = this.primary
    try {
      const workspace = this.d.settings().workspace
      const { turns, keptTurns } = files
        ? await this.rewindTurns(ref, point)
        : { turns: [] as string[], keptTurns: [] as string[] }
      const plan = async (): Promise<CheckpointPlan> => {
        assertIdle()
        if ([...this.threads.values()].some((t) => t.state.build === build && working(t.state)))
          throw new Error('Wait for active turns on this build to finish.')
        return this.checkpoints.plan(workspace, build, ref.id, turns)
      }
      const verify = async (): Promise<CheckpointPlan> => {
        const current = await plan()
        if (JSON.stringify(current.files) !== JSON.stringify(files))
          throw new Error('The file checkpoint changed. Preview it again.')
        return current
      }
      if (files) await verify()
      const id = await service.rewind(ref.id, build, point)
      try {
        if (files) await (await verify()).apply()
      } catch (e) {
        if (id) await service.remove(id).catch(() => undefined)
        throw e
      }
      if (id && files && keptTurns.length > 0) {
        const forkedPoints = await service.rewindPoints(id).catch(() => null)
        if (forkedPoints && forkedPoints.length === keptTurns.length) {
          await this.checkpoints
            .aliasSessionTurns(
              workspace,
              build,
              ref.id,
              id,
              keptTurns.map((srcTurn, idx) => [srcTurn, forkedPoints[idx].id] as const)
            )
            .catch(() => undefined)
        }
      }
      return id ? { provider: ref.provider, id } : null
    } finally {
      this.rewinding.delete(build)
    }
  }
  rename(ref: SessionRef, title: string): Promise<void> {
    this.check(ref)
    return this.primary.rename(ref.id, title)
  }
  async remove(ref: SessionRef): Promise<void> {
    this.check(ref)
    if (this.liveIn(ref.id)) throw new Error('Close the thread using this session first.')
    await this.primary.remove(ref.id)
    this.toolOutputs.clearScope(`session:${ref.provider}:${ref.id}`)
    await this.checkpoints.removeSession(ref.id).catch(() => undefined)
  }
  models(): ReturnType<AgentService['models']> {
    return this.primary.models()
  }
  login(): Promise<void> {
    if (this.replayConfig) return Promise.resolve()
    if (this.busy()) throw new Error('Finish active turns or sign-in first.')
    const s = this.d.settings()
    if (this.provider === 'claude') {
      if (s.claudeAuth !== 'cli')
        throw new Error('Select Claude Code instead of API key billing first.')
      return this.cliLogin.start(s.claude, true, claudePrerequisites(s))
    }
    if (this.provider === 'antigravity') {
      const file = findAntigravity()
      if (!file) throw new Error('Install Antigravity CLI first.')
      return this.cliLogin.start(file, false)
    }
    if (this.primary instanceof CodexAgent) return this.primary.loginAndWait()
    throw new Error('This provider has no sign-in.')
  }
  cancelLogin(): Promise<void> {
    if (this.replayConfig) return Promise.resolve()
    this.cliLogin.cancel()
    return this.primary instanceof CodexAgent ? this.primary.cancelLogin() : Promise.resolve()
  }
  async diagnose(only?: Provider): Promise<ProviderDiagnostic[]> {
    if (this.replayConfig) {
      return (only ? [only] : PROVIDERS).map((provider) => ({
        provider,
        ok: true,
        detail: 'Replay fixture active (development only; no live agent account).'
      }))
    }
    const s = this.d.settings()
    return Promise.all(
      (only ? [only] : PROVIDERS).map(async (provider) => {
        let probe: CodexAgent | undefined
        try {
          if (provider === 'antigravity') {
            const file = findAntigravity()
            if (!file)
              return {
                provider,
                ok: false,
                install: 'antigravity' as const,
                detail: 'Install the Google Antigravity CLI with WinGet.'
              }
            const ok = await signedIn(file, false)
            return {
              provider,
              ok,
              signIn: !ok,
              detail: ok
                ? 'Signed in through Antigravity CLI. Google determines model access.'
                : 'Sign in through Antigravity CLI with your Google account.'
            }
          }
          if (provider === 'claude') {
            if (!s.claude)
              return {
                provider,
                ok: false,
                install: 'claude' as const,
                detail: 'Install Claude Code with WinGet.'
              }
            if (process.platform === 'win32' && !s.gitBash && !findGitBash(s.git))
              return {
                provider,
                ok: false,
                install: 'gitBash' as const,
                detail: 'Install Git for Windows with WinGet for Git Bash.'
              }
            const bash = claudePrerequisites(s)
            if (s.claudeAuth === 'cli') {
              const ok = await signedIn(s.claude, true, bash)
              return {
                provider,
                ok,
                signIn: !ok,
                detail: ok
                  ? 'Signed in through Claude Code. Your Claude plan limits apply.'
                  : 'Sign in to Claude Code on this PC.'
              }
            }
            if (!this.d.apiKey()) throw new Error(NO_KEY)
            return {
              provider,
              ok: true,
              detail: `Claude Code found and your Anthropic API key is set${bash ? `; Git Bash: ${bash}` : ''}. The key is verified by a real turn.`
            }
          }
          if (!s.codex && !findCodex())
            return {
              provider,
              ok: false,
              install: 'codex' as const,
              detail: 'Install Codex CLI with WinGet. Ollama also uses Codex.'
            }
          providerExecutable(s)
          if (provider === 'ollama') {
            const models = await ollamaModels(s)
            if (!s.ollamaModel || !models.includes(s.ollamaModel))
              throw new Error(
                'Set an already-installed Ollama model in Settings. No models are downloaded by Hytale Builder Studio.'
              )
          }
          probe = new CodexAgent(
            { ...this.d, emit: () => {}, home: join(this.home, provider), openAuth: this.openAuth },
            provider
          )
          // A protocol handshake is checked for both providers; no inference or model download.
          await probe.checkConnection()
          if (provider === 'codex' && !(await probe.account()))
            return {
              provider,
              ok: false,
              signIn: true,
              detail: 'Sign in with ChatGPT for this app. Your terminal login stays separate.'
            }
          return {
            provider,
            ok: true,
            detail:
              provider === 'ollama'
                ? 'Endpoint and installed model found. A real turn must verify Responses/tool compatibility.'
                : 'Signed in through Codex. Your account determines model access.'
          }
        } catch (e) {
          return { provider, ok: false, detail: e instanceof Error ? e.message : String(e) }
        } finally {
          probe?.close()
        }
      })
    )
  }
}
