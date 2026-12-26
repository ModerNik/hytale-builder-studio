import { join } from 'path'
import { z } from 'zod'
import { SessionRefSchema } from '@shared/api'
import type {
  AgentCapabilities,
  AgentCommand,
  AgentModel,
  AgentMode,
  AgentMsg,
  AgentRewindPoint,
  AgentRewindPreview,
  AgentSend,
  AgentSession,
  AgentState,
  Effort,
  HistoryPage,
  McpStatus,
  PermissionAsk,
  Permit,
  Provider,
  ProviderDiagnostic,
  ProviderUsage,
  SessionRef,
  ToolOutputChunk
} from '@shared/api'
import { AgentService, type AgentDeps } from './agent'
import { CodexAgent } from './codex-agent'
import { claudePrerequisites, ollamaModels, providerExecutable } from './provider-config'
import { CliLogin, signedIn } from './provider-setup'
import { findAntigravity, findCodex, findGitBash } from '../runtime/detect'
import { AntigravityAgent } from './antigravity-agent'
import { CAPABILITIES, PROVIDERS, switchNote } from '@shared/constants'
import { AgentCheckpoints, type CheckpointPlan } from './agent-checkpoints'
import { ToolOutputStore } from './tool-output'
import { ChatLinks, stripHandoff, withHandoff } from './handoff'

const MAX_IDLE = 4 // idle sessions kept live; working ones are never limited
export type Service = AgentService | CodexAgent | AntigravityAgent
const working = (s: AgentState): boolean => s.status === 'running' || s.status === 'starting'
const typed = <M extends AgentMsg | AgentRewindPoint>(m: M): M =>
  'text' in m && (!('type' in m) || m.type === 'user') ? { ...m, text: stripHandoff(m.text!) } : m
/** Where the next older page starts; a chat that changed provider goes on in the session before it. */
const PageCursor = z.object({ ref: SessionRefSchema, cursor: z.string().nullable() })

/** Dispatch at the process boundary, one service per Agent panel thread (like VariantService lanes).
 * A thread runs on its own provider, whichever one is selected for new threads, until a send hands it over. */
export class ProviderAgent {
  private cliLogin = new CliLogin()
  // one per provider, made when first needed. They never send: they own Codex sign-in, stored sessions and models
  private primaries = new Map<Provider, Service>()
  // least recently sent first, so eviction takes the first idle one
  private threads = new Map<string, Service>()
  private checkpoints: AgentCheckpoints
  private rewinding = new Set<string>()
  private stopped = new Set<string>() // threads where the user pressed Stop since their last steer began
  private toolOutputs: ToolOutputStore
  private links: ChatLinks
  // per thread, the session its new one takes over from, and the new one once it has an id
  private handoffs = new Map<string, { from: SessionRef; id?: string }>()
  // sessions a rewind to before the switch opened again: removing the chat they led to must leave them
  private reopened = new Set<string>()

  constructor(
    private d: AgentDeps,
    private home: string,
    private openAuth: (url: string) => Promise<void>
  ) {
    this.checkpoints = new AgentCheckpoints({ storeDir: join(home, 'checkpoints') })
    this.links = new ChatLinks(join(home, 'chat-links.json'))
    void this.checkpoints.recoverInterruptedRestores().catch(() => undefined)
    this.toolOutputs = new ToolOutputStore({
      spillDir: join(home, 'tool-outputs'),
      reloadFromSession: async (ref, toolId) => {
        const raw = await this.primaryOf(ref.provider).history(ref.id)
        for (let i = raw.length - 1; i >= 0; i--) {
          const m = raw[i]
          if (m.type === 'tool-result' && m.id === toolId) return m.text
        }
        return null
      }
    })
  }
  private primaryOf(provider: Provider): Service {
    let primary = this.primaries.get(provider)
    if (!primary) this.primaries.set(provider, (primary = this.create(provider, null)))
    return primary
  }
  private get codex(): CodexAgent | undefined {
    const primary = this.primaries.get('codex')
    return primary instanceof CodexAgent ? primary : undefined
  }
  // shortcut: one app-server per thread, multiplex one connection if memory becomes a problem
  private make(
    provider: Provider,
    emit: AgentDeps['emit'],
    lane: string | null,
    checkpoint?: AgentDeps['checkpoint']
  ): Service {
    if (lane && !CAPABILITIES[provider].variants)
      throw new Error('The selected provider cannot isolate parallel variant edits.')
    if (provider === 'antigravity')
      return new AntigravityAgent({ ...this.d, emit, checkpoint }, join(this.home, 'antigravity'))
    return provider === 'claude'
      ? new AgentService({ ...this.d, emit, checkpoint }, lane)
      : new CodexAgent(
          {
            ...this.d,
            emit,
            checkpoint,
            home: join(this.home, provider),
            openAuth: this.openAuth
          },
          provider,
          lane
        )
  }
  private create(provider: Provider, thread: string | null): Service {
    let wasWorking = false
    const service: Service = this.make(
      provider,
      (ch, data) => {
        // the renderer follows one provider-wide state: the selected one's
        if (!thread && provider !== this.selected) return
        if (thread && ch === 'agent:state') {
          const state = data as AgentState
          // a turn that ended normally has already finished its capture
          if (wasWorking && !working(state)) this.checkpoints.cancel(thread)
          wasWorking = working(state)
          const handoff = this.handoffs.get(thread)
          if (handoff && !handoff.id && state.sessionId) {
            handoff.id = state.sessionId
            this.links.set(state.sessionId, handoff.from)
          }
        }
        const out =
          ch === 'agent:msg'
            ? this.toolOutputs.compactMessage(data as AgentMsg, {
                scope: thread ? `thread:${thread}` : 'primary',
                sessionRef: service.state.sessionId
                  ? { provider, id: service.state.sessionId }
                  : undefined
              })
            : data
        this.d.emit(ch, { thread, data: out })
      },
      null,
      thread
        ? async (session, turn, more) => {
            if (turn) await this.checkpoints.finish(thread, session, turn)
            if (more && service.state.build && !this.checkpoints.capturing(thread))
              await this.capture(thread, service.state.build)
          }
        : undefined
    )
    return service
  }
  /** A parallel variant lane (main/variants.ts), held to its own files. */
  lane(build: string, lane: string, provider: Provider, emit: AgentDeps['emit']): Service {
    const service: Service = this.make(
      provider,
      (ch, data) => {
        const out =
          ch === 'agent:msg'
            ? this.toolOutputs.compactMessage(data as AgentMsg, {
                scope: `lane:${build}#${lane}`,
                sessionRef: service.state.sessionId
                  ? { provider, id: service.state.sessionId }
                  : undefined
              })
            : data
        emit(ch, out)
      },
      lane
    )
    return service
  }
  /** The provider of new threads and variants. */
  get selected(): Provider {
    return this.d.settings().provider
  }
  get capabilities(): AgentCapabilities {
    return CAPABILITIES[this.selected]
  }
  state(): { primary: AgentState; threads: Record<string, AgentState> } {
    return {
      primary: this.primaryOf(this.selected).state,
      threads: Object.fromEntries([...this.threads].map(([id, t]) => [id, t.state]))
    }
  }
  get authenticating(): boolean {
    return this.cliLogin.active || !!this.codex?.authenticating
  }
  busy(): boolean {
    return (
      this.authenticating ||
      this.rewinding.size > 0 ||
      [...this.threads.values()].some((t) => working(t.state))
    )
  }
  busyOn(build: string): boolean {
    return (
      this.rewinding.has(build) ||
      // Codex reports its build only once the session has started
      [...this.threads.values()].some((t) => (t.state.build ?? build) === build && working(t.state))
    )
  }
  /** Announces the selected provider; running threads keep theirs. */
  select(): void {
    this.d.emit('agent:state', { thread: null, data: this.primaryOf(this.selected).state })
  }
  /** Program or location changes: every live session and connection used the old ones. */
  reset(): void {
    this.closeAll()
    this.closePrimaries()
    this.select()
  }
  private closePrimaries(): void {
    const primaries = [...this.primaries.values()]
    this.primaries.clear()
    for (const p of primaries) p.close()
  }
  private liveIn(id: string): string | undefined {
    return [...this.threads].find(
      ([, t]) => t.state.status !== 'off' && t.state.sessionId === id
    )?.[0]
  }
  async send(thread: string, a: AgentSend): Promise<string | undefined> {
    if (a.resume && a.resume.provider !== a.provider)
      throw new Error('Cannot resume another provider’s session.')
    const capabilities = CAPABILITIES[a.provider]
    if (this.authenticating) throw new Error('Finish or cancel provider sign-in before sending.')
    if (this.rewinding.has(a.build)) throw new Error('Wait for the conversation rewind to finish.')
    const mode = a.mode ?? 'default'
    if (!capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    if (a.effort && !capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    if (a.speed && !capabilities.speed) throw new Error('Speed is unavailable for this provider.')
    if (a.attachments?.length && !capabilities.attachments)
      throw new Error('Attachments are unavailable for this provider.')
    const isCompact = /^\/compact(?:\s|$)/.test(a.text)
    if (isCompact) {
      if (!capabilities.compact)
        throw new Error('Conversation compaction is unavailable for this provider.')
      if (a.text.trim() !== '/compact' && !capabilities.compactArgs)
        throw new Error('Compact instructions are unavailable for this provider.')
    }
    const holder = a.resume && this.liveIn(a.resume.id)
    if (holder && holder !== thread)
      throw new Error('This session is already open in another thread. Switch to that thread.')
    const from = a.handoff ?? (a.resume && this.links.continued(a.resume.id) ? a.resume : undefined)
    if (from) {
      if (isCompact) throw new Error('Send a message first: this model has nothing to compact yet.')
      a = await this.handOver(from, a)
      const live = this.threads.get(thread)
      if (live && working(live.state))
        throw new Error('Wait for the current turn to finish before switching the provider.')
      this.close(thread)
      this.handoffs.set(thread, { from })
    }
    let s = this.threads.get(thread)
    if (s && s.state.provider !== a.provider) {
      if (s.state.sessionId) throw new Error('This thread belongs to another provider.')
      this.close(thread)
      s = undefined
    }
    if (s && a.steer && working(s.state)) {
      if (isCompact) throw new Error('Wait for the current turn to finish before compacting.')
      this.stopped.delete(thread)
      try {
        await s.steer({ ...a, steer: a.steer })
        return undefined
      } catch (e) {
        // the turn ended first: the message starts the next one, unless the user pressed Stop
        if (s.state.status !== 'idle' || this.stopped.has(thread)) throw e
      }
    }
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
    s ??= this.create(a.provider, thread)
    this.threads.delete(thread)
    this.threads.set(thread, s)
    if (capabilities.checkpoints && !isCompact) await this.capture(thread, a.build)
    if (a.steer)
      this.d.emit('agent:msg', { thread, data: { type: 'steer', id: a.steer, state: 'turn' } })
    try {
      const point = await s.send(a)
      if (from) this.reopened.delete(from.id)
      return point
    } catch (e) {
      this.checkpoints.cancel(thread)
      if (from) {
        const undelivered = this.handoffs.get(thread)?.id
        if (undelivered) this.links.set(undelivered, undefined)
        this.close(thread) // left open, its later state events would move the chat to that session
      }
      throw e
    }
  }
  /** The first message of a new session that takes over from `from`, with the conversation in it. */
  private async handOver(from: SessionRef, a: AgentSend): Promise<AgentSend> {
    this.assertIdleSession(from, 'switching the provider')
    const source = (await this.primaryOf(from.provider).sessions(a.build)).find(
      (s) => s.id === from.id
    )
    if (!source) throw new Error('This conversation does not belong to the open build.')
    return {
      ...a,
      resume: null,
      handoff: undefined,
      title: source.title,
      text: withHandoff(a.text, await this.chat(from), from.provider)
    }
  }
  /** The whole chat, from its first provider on; an earlier part its provider dropped is skipped. */
  private async chat(ref: SessionRef): Promise<AgentMsg[]> {
    const from = this.links.from(ref.id)
    const earlier = from ? await this.chat(from).catch(() => []) : []
    return [...earlier, ...(await this.primaryOf(ref.provider).history(ref.id))]
  }
  /** Records the build's files before a turn. */
  private capture(thread: string, build: string): Promise<void> {
    const isolated = ![...this.threads].some(
      ([id, t]) => id !== thread && t.state.build === build && working(t.state)
    )
    return this.checkpoints.start(thread, this.d.settings().workspace, build, isolated)
  }
  private makeRoom(): void {
    const idle = [...this.threads].filter(
      ([, t]) => t.state.status === 'idle' && !t.state.background
    )
    for (const [id] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE))) this.close(id)
  }
  async interrupt(thread: string): Promise<void> {
    this.stopped.add(thread)
    await this.threads.get(thread)?.interrupt()
  }
  /** Ends the thread's live session; it stays resumable. */
  close(thread: string): void {
    this.threads.get(thread)?.close() // may still record a complete turn
    this.checkpoints.cancel(thread)
    this.threads.delete(thread)
    this.handoffs.delete(thread)
    this.stopped.delete(thread)
  }
  closeBuild(build: string): void {
    for (const [id, t] of [...this.threads]) if (t.state.build === build) this.close(id)
  }
  closeAll(): void {
    for (const id of [...this.threads.keys()]) this.close(id)
    this.toolOutputs.clearAll()
  }
  dispose(): void {
    for (const id of [...this.threads.keys()]) this.close(id)
    this.closePrimaries()
    this.toolOutputs.dispose()
  }
  private capabilitiesOf(s: Service | undefined): AgentCapabilities {
    return s ? CAPABILITIES[s.state.provider] : this.capabilities
  }
  async configure(
    thread: string,
    model: string | null,
    effort: Effort | null,
    speed: string | null = null
  ): Promise<void> {
    const s = this.threads.get(thread)
    const capabilities = this.capabilitiesOf(s)
    if (effort && !capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    if (speed && !capabilities.speed) throw new Error('Speed is unavailable for this provider.')
    if (model !== null && !capabilities.modelSelect && model !== s?.state.model)
      throw new Error('Changing the model here is unavailable for this provider.')
    await s?.configure(model, effort, speed)
  }
  async setMode(thread: string, mode: AgentMode): Promise<void> {
    const s = this.threads.get(thread)
    const capabilities = this.capabilitiesOf(s)
    if (!capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    if (s && working(s.state) && !capabilities.liveModeSwitch)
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
  commands(provider: Provider, thread: string | null): Promise<AgentCommand[]> {
    if (!CAPABILITIES[provider].skillPrefix) return Promise.resolve([])
    const live = thread && provider === 'claude' ? this.threads.get(thread) : undefined
    return (live?.state.provider === provider ? live : this.primaryOf(provider)).commands()
  }
  async mcp(thread: string | null): Promise<McpStatus[]> {
    return (await (thread ? this.threads.get(thread) : undefined)?.mcp()) ?? []
  }
  async mcpToggle(thread: string, name: string, enabled: boolean): Promise<void> {
    const s = this.threads.get(thread)
    if (!this.capabilitiesOf(s).mcpToggle)
      throw new Error('Switching MCP servers is unavailable for this provider.')
    if (!s) throw new Error('Send a message first: MCP servers start with the session.')
    return s.mcpToggle(name, enabled)
  }
  /** Every provider's sessions, a chat that changed provider once; one unreadable list does not hide the others. */
  async sessions(build: string): Promise<AgentSession[]> {
    const lists = await Promise.allSettled(PROVIDERS.map((p) => this.primaryOf(p).sessions(build)))
    const read = lists.flatMap((l) => (l.status === 'fulfilled' ? l.value : []))
    const failed = lists.find((l) => l.status === 'rejected')
    if (!read.length && failed) throw failed.reason
    const links = this.links.all()
    const continued = new Set(read.map((s) => links[s.id]?.id))
    return read.filter((s) => !continued.has(s.id)).sort((a, b) => b.modified - a.modified)
  }
  async history(ref: SessionRef): Promise<AgentMsg[]> {
    const msgs = await this.primaryOf(ref.provider).history(ref.id)
    return this.toolOutputs.compactMessages(msgs.map(typed), {
      scope: `session:${ref.provider}:${ref.id}`,
      sessionRef: ref
    })
  }
  async historyPage(
    ref: SessionRef,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    const at = opts?.cursor
      ? PageCursor.parse(JSON.parse(opts.cursor))
      : { ref, cursor: null as string | null }
    const earlier = at.ref.id !== ref.id
    let page: HistoryPage
    try {
      page = await this.primaryOf(at.ref.provider).historyPage(at.ref.id, {
        ...opts,
        cursor: at.cursor
      })
    } catch (e) {
      if (!earlier) throw e
      const text = `Earlier messages could not be loaded: ${e instanceof Error ? e.message : String(e)}`
      const note: AgentMsg = { type: 'note', id: `missing:${at.ref.id}`, text }
      return { messages: [note], cursor: null, hasMore: false }
    }
    const from = page.hasMore ? undefined : this.links.from(at.ref.id)
    const next = page.hasMore
      ? { ref: at.ref, cursor: page.cursor }
      : from && { ref: from, cursor: null }
    const messages = this.toolOutputs.compactMessages(page.messages.map(typed), {
      scope: `session:${at.ref.provider}:${at.ref.id}`,
      sessionRef: at.ref
    })
    return {
      messages: [
        ...(from && from.provider !== at.ref.provider
          ? [switchNote(at.ref.id, at.ref.provider)]
          : []),
        // turns are rewound and forked in the session that holds them, and that is no longer this one
        ...(earlier
          ? messages.map((m) => (m.type === 'user' ? { ...m, point: undefined } : m))
          : messages)
      ],
      cursor: next ? JSON.stringify(next) : null,
      hasMore: !!next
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
    const capabilities = CAPABILITIES[ref.provider]
    if (!capabilities.fork)
      throw new Error('Forking conversations is unavailable for this provider.')
    if (point) this.assertIdleSession(ref, 'forking')
    const primary = this.primaryOf(ref.provider)
    const sourcePoints =
      capabilities.checkpoints && !tag.includes('#') && !point
        ? await primary.rewindPoints(ref.id).catch(() => null)
        : null
    const id = await primary.fork(ref.id, tag, point)
    if (!tag.includes('#')) this.links.set(id, this.links.from(ref.id))
    if (sourcePoints?.length) {
      const forkedPoints = await primary.rewindPoints(id).catch(() => null)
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
    return { provider: ref.provider, id }
  }

  async rewindPoints(ref: SessionRef, build?: string): Promise<AgentRewindPoint[]> {
    const capabilities = CAPABILITIES[ref.provider]
    if (!capabilities.rewind)
      throw new Error('Rewinding conversations is unavailable for this provider.')
    this.assertIdleSession(ref)
    const points = (await this.primaryOf(ref.provider).rewindPoints(ref.id)).map(typed)
    if (!build || !capabilities.checkpoints || !points.length) return points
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
    const capabilities = CAPABILITIES[ref.provider]
    if (!capabilities.rewind)
      return { files: [], unavailable: 'Rewinding conversations is unavailable for this provider.' }
    if (!capabilities.checkpoints)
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
    const capabilities = CAPABILITIES[ref.provider]
    if (!capabilities.rewind)
      throw new Error('Rewinding conversations is unavailable for this provider.')
    if (files && !capabilities.checkpoints)
      throw new Error('File checkpoints are unavailable for this provider.')
    this.assertIdleSession(ref)
    if (this.rewinding.has(build)) throw new Error('A rewind is already running on this build.')
    const service = this.primaryOf(ref.provider)
    const owned = (await service.sessions(build)).some((session) => session.id === ref.id)
    if (!owned) throw new Error('This conversation does not belong to the open build.')
    this.assertIdleSession(ref)
    if (this.rewinding.has(build)) throw new Error('A rewind is already running on this build.')
    this.rewinding.add(build)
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
      const from = this.links.from(ref.id)
      if (id) this.links.set(id, from)
      else if (from) this.reopened.add(from.id)
      // before the first turn of a chat that changed provider comes the session it took over from
      return id ? { provider: ref.provider, id } : (from ?? null)
    } finally {
      this.rewinding.delete(build)
    }
  }
  rename(ref: SessionRef, title: string): Promise<void> {
    return this.primaryOf(ref.provider).rename(ref.id, title)
  }
  async remove(ref: SessionRef): Promise<void> {
    if (this.liveIn(ref.id)) throw new Error('Close the thread using this session first.')
    await this.primaryOf(ref.provider).remove(ref.id)
    this.toolOutputs.clearScope(`session:${ref.provider}:${ref.id}`)
    await this.checkpoints.removeSession(ref.id).catch(() => undefined)
    const from = this.links.from(ref.id)
    this.links.set(ref.id, undefined)
    // the rest of the chat goes too, unless a fork still continues it or it was opened again
    if (from && !this.links.continued(from.id) && !this.reopened.has(from.id))
      await this.remove(from)
  }
  models(provider: Provider): Promise<AgentModel[]> {
    return this.primaryOf(provider).models()
  }
  /** Plan limits belong to the account, so any live thread of the provider can answer. */
  async limits(provider: Provider): Promise<ProviderUsage> {
    const live = [...this.threads.values()].find(
      (t) => t.state.provider === provider && t.state.status !== 'off'
    )
    const service = live ?? this.primaryOf(provider)
    // shortcut: Antigravity's ACP connection has no usage call, ask it here once it does
    return service instanceof AntigravityAgent ? { plan: null, limits: [] } : service.limits()
  }
  login(): Promise<void> {
    if (this.busy()) throw new Error('Finish active turns or sign-in first.')
    const s = this.d.settings()
    if (s.provider === 'claude') return this.cliLogin.start(s.claude, true, claudePrerequisites(s))
    if (s.provider === 'antigravity') {
      const file = findAntigravity()
      if (!file) throw new Error('Install Antigravity CLI first.')
      return this.cliLogin.start(file, false)
    }
    const primary = this.primaryOf(s.provider)
    if (primary instanceof CodexAgent) return primary.loginAndWait()
    throw new Error('This provider has no sign-in.')
  }
  cancelLogin(): Promise<void> {
    this.cliLogin.cancel()
    return this.codex?.cancelLogin() ?? Promise.resolve()
  }
  async diagnose(only?: Provider): Promise<ProviderDiagnostic[]> {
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
