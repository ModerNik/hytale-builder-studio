// Development-only deterministic replay provider service implementing the full Service contract.
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { CAPABILITIES } from '@shared/constants'
import type {
  AgentCapabilities,
  AgentCommand,
  AgentMode,
  AgentModel,
  AgentMsg,
  AgentQuestion,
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
import { writeAtomic } from '../workspace/paths'
import type { AgentDeps } from './agent'
import { AskQueue, offState } from './ask-queue'
import { sliceHistoryMessages } from './history-page'
import { laneGuard } from './lanes'
import { guard, insideRepo, ruleAllows, suggestRule } from './permissions'
import { createTimedClock, ReplayAbortError, type ReplayClock } from './replay-clock'
import {
  DEFAULT_REPLAY_COMMANDS,
  DEFAULT_REPLAY_MCP,
  DEFAULT_REPLAY_MODELS,
  resolveReplayFixture
} from './replay-fixtures'
import type { ReplayConfig, ReplayServiceContract, ReplayStoreHandle } from './replay-proxy'
import type { ReplayFixture, ReplayStep, ReplayTurnScript } from './replay-schema'

const FREE_MODES: readonly AgentMode[] = ['auto', 'acceptEdits']

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'

function parseQuestions(
  input: Record<string, unknown>,
  provider: 'claude' | 'codex'
): AgentQuestion[] {
  if (!Array.isArray(input.questions)) return []
  return input.questions
    .filter(isRecord)
    .map((q): AgentQuestion => {
      const question = String(q.question ?? '')
      const options = Array.isArray(q.options)
        ? q.options.filter(isRecord).map((o) => ({
            label: String(o.label ?? ''),
            description: String(o.description ?? ''),
            ...(provider === 'claude' && typeof o.preview === 'string' && o.preview
              ? { preview: o.preview }
              : {})
          }))
        : []
      return provider === 'claude'
        ? {
            id: question,
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: Boolean(q.multiSelect),
            allowOther: true
          }
        : {
            id: String(q.id ?? ''),
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: false,
            allowOther: Boolean(q.isOther) || options.length === 0,
            secret: Boolean(q.isSecret)
          }
    })
    .filter((q) => q.id.length > 0 && q.question.length > 0)
}

function trimAnswers(answers: Record<string, string[]> | undefined): [string, string[]][] {
  return Object.entries(answers ?? {})
    .map(([k, v]): [string, string[]] => [k, v.map((s) => s.trim()).filter(Boolean)])
    .filter(([, v]) => v.length > 0)
}

interface StoredReplaySession {
  id: string
  provider: Provider
  workspace: string
  build: string
  title: string
  modified: number
  messages: AgentMsg[]
  turnsCompleted: number
  archived?: boolean
}

interface PersistedReplayFile {
  version: 1
  seq: number
  sessions: Record<string, StoredReplaySession>
}

interface TemplateVars {
  build: string
  lane: string
  turn: string
  session: string
  workspace: string
  feedback?: string
  revision?: string
}

function formatDeterministicUuid(seed: number, seq: number): string {
  const a = ((seed >>> 0) ^ 0x517cc1b7).toString(16).padStart(8, '0')
  const b = ((seq * 2654435761) >>> 0).toString(16).padStart(8, '0')
  const c = (seq >>> 0).toString(16).padStart(12, '0')
  return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-8000-${c}`
}

function expandString(text: string, vars: TemplateVars): string {
  return text
    .replaceAll('{{build}}', vars.build)
    .replaceAll('{{lane}}', vars.lane)
    .replaceAll('{{turn}}', vars.turn)
    .replaceAll('{{session}}', vars.session)
    .replaceAll('{{workspace}}', vars.workspace)
    .replaceAll('{{feedback}}', vars.feedback ?? '')
    .replaceAll('{{revision}}', vars.revision ?? '')
}

function expandUnknown(value: unknown, vars: TemplateVars): unknown {
  if (typeof value === 'string') return expandString(value, vars)
  if (Array.isArray(value)) return value.map((item) => expandUnknown(item, vars))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = expandUnknown(v, vars)
    }
    return out
  }
  return value
}

function expandMsg(msg: AgentMsg, vars: TemplateVars): AgentMsg {
  switch (msg.type) {
    case 'user':
    case 'text':
    case 'note':
    case 'turn-end':
    case 'tool-result':
      return { ...msg, text: expandString(msg.text, vars) }
    case 'tool':
      return { ...msg, input: expandUnknown(msg.input, vars) as Record<string, unknown> }
    case 'suggestion':
      return { ...msg, text: msg.text === null ? null : expandString(msg.text, vars) }
  }
}

/** Creates a minimal valid Hytale `.prefab.json` v8 buffer parseable by Studio's 3D viewer. */
export function buildSyntheticPrefabJson(variant: 'v1' | 'v2' | 'lane' = 'v1'): string {
  const blocks =
    variant === 'v2'
      ? [
          { x: 0, y: 0, z: 0, name: 'Rock_Stone_Brick' },
          { x: 1, y: 0, z: 0, name: 'Rock_Stone_Brick' },
          { x: 0, y: 0, z: 1, name: 'Rock_Stone_Brick' },
          { x: 1, y: 0, z: 1, name: 'Rock_Stone_Brick' },
          { x: 0, y: 1, z: 0, name: 'Wood_Oak_Planks' },
          { x: 1, y: 1, z: 0, name: 'Furniture_Crude_Torch' },
          { x: 0, y: 1, z: 1, name: 'Wood_Oak_Planks' },
          { x: 1, y: 1, z: 1, name: 'Furniture_Crude_Torch' }
        ]
      : variant === 'lane'
        ? [
            { x: 0, y: 0, z: 0, name: 'Rock_Basalt_Brick' },
            { x: 1, y: 0, z: 0, name: 'Wood_Softwood_Planks' },
            { x: 0, y: 0, z: 1, name: 'Wood_Softwood_Planks' },
            { x: 1, y: 0, z: 1, name: 'Rock_Basalt_Brick' },
            { x: 0, y: 1, z: 0, name: 'Rock_Basalt_Brick' },
            { x: 1, y: 1, z: 1, name: 'Rock_Basalt_Brick' }
          ]
        : [
            { x: 0, y: 0, z: 0, name: 'Rock_Stone_Brick' },
            { x: 1, y: 0, z: 0, name: 'Rock_Stone_Brick' },
            { x: 0, y: 0, z: 1, name: 'Rock_Stone_Brick' },
            { x: 1, y: 0, z: 1, name: 'Rock_Stone_Brick' },
            { x: 0, y: 1, z: 0, name: 'Wood_Oak_Planks' },
            { x: 1, y: 1, z: 1, name: 'Wood_Oak_Planks' }
          ]
  return JSON.stringify(
    {
      version: 8,
      blockIdVersion: 11,
      anchorX: 0,
      anchorY: 0,
      anchorZ: 0,
      blocks
    },
    null,
    2
  )
}

export class ReplayStore {
  readonly fixture: ReplayFixture
  readonly clock: ReplayClock
  private readonly seed: number
  private readonly filePath: string | null
  private seq = 1
  private sessions = new Map<string, StoredReplaySession>()
  private seededKeys = new Set<string>()
  private mcpStatus = new Map<string, McpStatus>()

  constructor(home: string, config: ReplayConfig) {
    this.fixture = resolveReplayFixture(config.spec)
    this.clock = config.clock ?? createTimedClock({ timeScale: config.timeScale ?? 0 })
    this.seed = config.seed ?? 16
    this.filePath = config.persist === false ? null : join(home, 'replay-sessions.json')
    for (const item of this.fixture.mcp ?? DEFAULT_REPLAY_MCP) {
      this.mcpStatus.set(item.name, { ...item })
    }
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedReplayFile>
      if (parsed.version !== 1 || !parsed.sessions || typeof parsed.sessions !== 'object') return
      if (typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) && parsed.seq > 0) {
        this.seq = parsed.seq
      }
      for (const [id, session] of Object.entries(parsed.sessions)) {
        if (session && typeof session.id === 'string') {
          this.sessions.set(id, session)
        }
      }
    } catch {
      /* ignore corrupt dev replay cache */
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const payload: PersistedReplayFile = {
        version: 1,
        seq: this.seq,
        sessions: Object.fromEntries(this.sessions)
      }
      writeAtomic(this.filePath, JSON.stringify(payload, null, 2))
    } catch {
      /* ignore best-effort dev persistence failures */
    }
  }

  nextUuid(): string {
    return formatDeterministicUuid(this.seed, this.seq++)
  }

  nextToken(prefix: string): string {
    return `${prefix}-${this.seq++}`
  }

  ensureSeeded(workspace: string, build: string, provider: Provider): void {
    const key = `${provider}\0${workspace}\0${build}`
    if (this.seededKeys.has(key)) return
    this.seededKeys.add(key)
    for (const seed of this.fixture.seededSessions ?? []) {
      if (seed.provider && seed.provider !== provider) continue
      if (seed.build !== '*' && seed.build !== build) continue
      if (this.sessions.has(seed.id)) continue
      const vars: TemplateVars = {
        build,
        lane: '',
        turn: 'seed',
        session: seed.id,
        workspace
      }
      this.sessions.set(seed.id, {
        id: seed.id,
        provider,
        workspace,
        build,
        title: expandString(seed.title, vars),
        modified: seed.modified,
        messages: seed.messages.map((m) => expandMsg(m, vars)),
        turnsCompleted: seed.messages.filter((m) => m.type === 'user').length
      })
    }
  }

  listSessions(workspace: string, build: string, provider: Provider): AgentSession[] {
    this.ensureSeeded(workspace, build, provider)
    return [...this.sessions.values()]
      .filter(
        (s) =>
          !s.archived && s.provider === provider && s.workspace === workspace && s.build === build
      )
      .sort((a, b) => b.modified - a.modified)
      .map((s) => ({
        provider: s.provider,
        id: s.id,
        title: s.title,
        tag: s.build,
        modified: s.modified
      }))
  }

  getOwned(id: string, workspace: string, provider: Provider, build?: string): StoredReplaySession {
    if (build) this.ensureSeeded(workspace, build, provider)
    const session = this.sessions.get(id)
    if (
      !session ||
      session.archived ||
      session.provider !== provider ||
      session.workspace !== workspace ||
      (build !== undefined && session.build !== build)
    ) {
      throw new Error('This replay session belongs to another workspace, build, or provider.')
    }
    return session
  }

  ensureSession(
    id: string | null,
    workspace: string,
    build: string,
    provider: Provider,
    title: string
  ): StoredReplaySession {
    if (id) {
      const existing = this.getOwned(id, workspace, provider, build)
      existing.modified = this.clock.now()
      this.saveToDisk()
      return existing
    }
    const nextId = this.nextUuid()
    const created: StoredReplaySession = {
      id: nextId,
      provider,
      workspace,
      build,
      title: title.trim() || `${build} session`,
      modified: this.clock.now(),
      messages: [],
      turnsCompleted: 0
    }
    this.sessions.set(nextId, created)
    this.saveToDisk()
    return created
  }

  appendMessage(sessionId: string, msg: AgentMsg): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    if (msg.type === 'text' && msg.delta) {
      const last = session.messages.at(-1)
      if (last?.type === 'text' && last.id === msg.id && last.parent === msg.parent) {
        last.text += msg.text
      } else {
        session.messages.push({ ...msg })
      }
    } else if (msg.type === 'text' && msg.replaceLive) {
      const last = session.messages.at(-1)
      if (last?.type === 'text' && last.delta && last.parent === msg.parent) {
        session.messages.pop()
      }
      session.messages.push({ ...msg, replaceLive: undefined })
    } else {
      session.messages.push({ ...msg })
    }
    session.modified = this.clock.now()
    this.saveToDisk()
  }

  markTurnComplete(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.turnsCompleted += 1
    session.modified = this.clock.now()
    this.saveToDisk()
  }

  history(id: string, workspace: string, provider: Provider): AgentMsg[] {
    const session = this.getOwned(id, workspace, provider)
    return session.messages.map((m) => ({ ...m }))
  }

  rewindPoints(id: string, workspace: string, provider: Provider): AgentRewindPoint[] {
    const session = this.getOwned(id, workspace, provider)
    return session.messages.flatMap((m) =>
      m.type === 'user' ? [{ id: m.point ?? m.id, text: m.text }] : []
    )
  }

  fork(id: string, tag: string, workspace: string, provider: Provider, point?: string): string {
    const source = this.getOwned(id, workspace, provider)
    let sliced = source.messages.map((m) => ({ ...m }))
    if (point) {
      const at = sliced.findIndex((m) => m.type === 'user' && (m.point ?? m.id) === point)
      if (at < 0) throw new Error('That turn is no longer in the conversation.')
      const nextUser = sliced.findIndex((m, idx) => idx > at && m.type === 'user')
      if (nextUser >= 0) sliced = sliced.slice(0, nextUser)
    }
    const forkId = this.nextUuid()
    const forked: StoredReplaySession = {
      id: forkId,
      provider,
      workspace,
      build: tag,
      title: source.title,
      modified: this.clock.now(),
      messages: sliced,
      turnsCompleted: sliced.filter((m) => m.type === 'user').length
    }
    this.sessions.set(forkId, forked)
    this.saveToDisk()
    return forkId
  }

  rewind(
    id: string,
    tag: string,
    point: string,
    workspace: string,
    provider: Provider
  ): string | null {
    const source = this.getOwned(id, workspace, provider)
    const at = source.messages.findIndex((m) => m.type === 'user' && (m.point ?? m.id) === point)
    if (at < 0) throw new Error('That turn is no longer in the conversation.')
    if (at === 0) return null
    const sliced = source.messages.slice(0, at).map((m) => ({ ...m }))
    const rewoundId = this.nextUuid()
    this.sessions.set(rewoundId, {
      id: rewoundId,
      provider,
      workspace,
      build: tag,
      title: source.title,
      modified: this.clock.now(),
      messages: sliced,
      turnsCompleted: sliced.filter((m) => m.type === 'user').length
    })
    this.saveToDisk()
    return rewoundId
  }

  rename(id: string, title: string, workspace: string, provider: Provider): void {
    const session = this.getOwned(id, workspace, provider)
    session.title = title
    session.modified = this.clock.now()
    this.saveToDisk()
  }

  remove(id: string, workspace: string, provider: Provider): void {
    const session = this.getOwned(id, workspace, provider)
    if (CAPABILITIES[provider].sessionRemove === 'archive') {
      session.archived = true
    } else {
      this.sessions.delete(id)
    }
    this.saveToDisk()
  }

  listMcp(): McpStatus[] {
    return [...this.mcpStatus.values()].map((m) => ({ ...m }))
  }

  toggleMcp(name: string, enabled: boolean): void {
    const existing = this.mcpStatus.get(name) ?? {
      name,
      status: 'disabled',
      scope: 'session',
      error: null
    }
    this.mcpStatus.set(name, {
      ...existing,
      status: enabled ? 'connected' : 'disabled',
      error: null
    })
  }
}

export class ReplayAgent implements ReplayServiceContract {
  readonly capabilities: AgentCapabilities
  state: AgentState
  private asks: AskQueue
  private turnAbort: AbortController | null = null
  private runningTask: Promise<void> | null = null
  private activeRunId = 0

  constructor(
    private d: AgentDeps,
    private provider: Provider,
    private store: ReplayStore,
    readonly lane: string | null = null
  ) {
    this.capabilities = CAPABILITIES[provider]
    this.state = offState(provider, this.capabilities)
    this.asks = new AskQueue((payload) => this.d.emit('agent:ask', payload))
  }

  private set(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch }
    this.d.emit('agent:state', this.state)
  }

  private emitMsg(sessionId: string, msg: AgentMsg): void {
    this.store.appendMessage(sessionId, msg)
    this.d.emit('agent:msg', msg)
  }

  private pickScript(a: AgentSend, turnIndex: number): ReplayTurnScript {
    const fixture = this.store.fixture
    const candidates: ReplayTurnScript[] = this.lane
      ? (fixture.laneTurns?.[this.lane] ?? fixture.laneTurns?.['A'] ?? fixture.turns)
      : fixture.turns
    const mode = a.mode ?? this.state.mode
    for (const script of candidates) {
      const m = script.match
      if (!m) return script
      if (m.lane !== undefined && m.lane !== (this.lane ?? '')) continue
      if (m.mode !== undefined && m.mode !== mode) continue
      if (m.turnIndex !== undefined && m.turnIndex !== turnIndex) continue
      if (m.promptIncludes !== undefined && !a.text.includes(m.promptIncludes)) continue
      if (m.promptRegex !== undefined && !new RegExp(m.promptRegex, 'i').test(a.text)) continue
      return script
    }
    return {
      id: 'fallback',
      steps: [
        { kind: 'text', text: `Replay handled prompt for ${a.build}: ${a.text}` },
        { kind: 'turn-end', text: 'done in 0.1 s · 1 turns' }
      ]
    }
  }

  async send(a: AgentSend): Promise<string | undefined> {
    const s = this.d.settings()
    const tag = this.lane ? `${a.build}#${this.lane}` : a.build
    const session = this.store.ensureSession(
      a.resume?.id ?? this.state.sessionId,
      s.workspace,
      tag,
      this.provider,
      a.title ?? a.text.slice(0, 60)
    )
    const turnId = this.store.nextUuid()
    const turnIndex = session.messages.filter((m) => m.type === 'user').length
    const mode = a.mode ?? (this.state.status === 'off' ? 'default' : this.state.mode)
    const model = a.model ?? this.state.model ?? (await this.models())[0]?.value ?? null
    const effort = a.effort ?? this.state.effort

    this.store.appendMessage(session.id, {
      type: 'user',
      id: `${turnId}:0`,
      point: turnId,
      text: a.text,
      timestamp: this.store.clock.now()
    })

    // Compact command runs deterministically as a compact boundary without executing a build script.
    if (/^\/compact(?:\s|$)/.test(a.text)) {
      this.set({
        build: a.build,
        sessionId: session.id,
        status: 'running',
        mode,
        model,
        effort,
        error: null
      })
      this.emitMsg(session.id, {
        type: 'note',
        id: this.store.nextToken('compact'),
        text: 'context compacted'
      })
      this.emitMsg(session.id, {
        type: 'turn-end',
        id: this.store.nextToken('end'),
        text: 'done in 0.1 s · 1 turns',
        error: false
      })
      this.store.markTurnComplete(session.id)
      this.set({ status: 'idle' })
      return turnId
    }

    const script = this.pickScript(a, turnIndex)
    const abort = new AbortController()
    this.turnAbort?.abort()
    this.turnAbort = abort
    const runId = ++this.activeRunId

    this.set({
      build: a.build,
      sessionId: session.id,
      status: 'running',
      mode,
      model,
      effort,
      error: null
    })

    const vars: TemplateVars = {
      build: a.build,
      lane: this.lane ?? '',
      turn: String(turnIndex + 1),
      session: session.id,
      workspace: s.workspace
    }

    this.runningTask = this.runScript(
      session.id,
      turnId,
      a.build,
      script,
      vars,
      abort.signal,
      runId
    )
    return turnId
  }

  private async runScript(
    sessionId: string,
    turnId: string,
    build: string,
    script: ReplayTurnScript,
    vars: TemplateVars,
    signal: AbortSignal,
    runId: number
  ): Promise<void> {
    let emittedTurnEnd = false
    let pendingSuggestion: AgentMsg | null = null
    try {
      const outcome = await this.executeSteps(
        sessionId,
        build,
        script.steps,
        vars,
        signal,
        (msg) => {
          if (msg.type === 'turn-end') emittedTurnEnd = true
          if (msg.type === 'suggestion') {
            pendingSuggestion = msg
            return
          }
          this.emitMsg(sessionId, msg)
        }
      )
      if (signal.aborted || this.activeRunId !== runId) return
      if (outcome === 'disconnected') return
      if (!emittedTurnEnd) {
        this.emitMsg(sessionId, {
          type: 'turn-end',
          id: this.store.nextToken('end'),
          text: 'done in 0.2 s · 1 turns',
          error: false
        })
      }
      await this.d.checkpoint?.(sessionId, turnId)
      this.store.markTurnComplete(sessionId)
      if (signal.aborted || this.activeRunId !== runId) return
      this.set({ status: 'idle', error: null })
      if (pendingSuggestion) this.d.emit('agent:msg', pendingSuggestion)
    } catch (e) {
      if (e instanceof ReplayAbortError || signal.aborted) {
        if (this.activeRunId === runId && this.state.status === 'running') {
          this.emitMsg(sessionId, {
            type: 'turn-end',
            id: this.store.nextToken('end'),
            text: 'stopped: interrupted',
            error: true
          })
          this.set({ status: 'idle' })
        }
        return
      }
      const message = e instanceof Error ? e.message : String(e)
      if (this.activeRunId === runId) {
        this.asks.denyAll()
        this.emitMsg(sessionId, {
          type: 'note',
          id: this.store.nextToken('err'),
          text: message,
          error: true
        })
        this.set({ status: 'off', error: message })
      }
    }
  }

  private async executeSteps(
    sessionId: string,
    build: string,
    steps: readonly ReplayStep[],
    vars: TemplateVars,
    signal: AbortSignal,
    sink: (msg: AgentMsg) => void
  ): Promise<'ok' | 'disconnected'> {
    const defaultDelay = this.store.fixture.defaultDelayMs
    for (const step of steps) {
      if (signal.aborted) throw new ReplayAbortError()
      if (step.kind === 'wait') {
        await this.store.clock.sleep(step.ms, signal)
        continue
      }
      const delay = step.delayMs ?? defaultDelay
      if (delay > 0) await this.store.clock.sleep(delay, signal)
      if (signal.aborted) throw new ReplayAbortError()

      switch (step.kind) {
        case 'text-delta':
          sink({
            type: 'text',
            id: step.id ? expandString(step.id, vars) : `live:${step.parent ?? ''}`,
            parent: step.parent ?? null,
            text: expandString(step.text, vars),
            delta: true
          })
          break
        case 'text':
          sink({
            type: 'text',
            id: step.id ? expandString(step.id, vars) : this.store.nextToken('txt'),
            parent: step.parent ?? null,
            text: expandString(step.text, vars),
            ...(step.replaceLive ? { replaceLive: true } : {}),
            ...(step.plan ? { plan: true } : {}),
            timestamp: this.store.clock.now()
          })
          break
        case 'tool': {
          const toolId = expandString(step.id, vars)
          const input = expandUnknown(step.input, vars) as Record<string, unknown>
          const denied = this.lane
            ? laneGuard(this.lane, build, step.name, input, this.d.settings().workspace)
            : null
          sink({
            type: 'tool',
            id: toolId,
            name: step.name,
            input,
            parent: step.parent ?? null
          })
          if (denied) {
            sink({
              type: 'tool-result',
              id: toolId,
              text: `Builder Studio: ${denied}`,
              error: true
            })
          }
          break
        }
        case 'tool-result':
          sink({
            type: 'tool-result',
            id: expandString(step.id, vars),
            text: expandString(step.text, vars),
            error: !!step.error
          })
          break
        case 'note':
          sink({
            type: 'note',
            id: step.id ? expandString(step.id, vars) : this.store.nextToken('note'),
            text: expandString(step.text, vars),
            ...(step.error ? { error: true } : {})
          })
          break
        case 'suggestion':
          sink({
            type: 'suggestion',
            id: step.id ? expandString(step.id, vars) : this.store.nextToken('sug'),
            text: step.text === null ? null : expandString(step.text, vars)
          })
          break
        case 'mode':
          if (this.capabilities.modes.includes(step.mode)) {
            this.set({ mode: step.mode })
          }
          break
        case 'usage': {
          const contextWindow = step.contextWindow ?? 200_000
          const used = step.inputTokens + step.outputTokens
          const nextCost = this.capabilities.cost
            ? Number(((this.state.cost ?? 0) + (step.costUsd ?? 0)).toFixed(6))
            : null
          this.set({
            context: { tokens: used, max: contextWindow },
            usage: {
              input: step.inputTokens,
              output: step.outputTokens,
              cacheRead: null,
              cacheWrite: null,
              reasoning: null
            },
            cost: nextCost
          })
          break
        }
        case 'write-file':
          this.applyWorkspaceWrite(
            build,
            expandString(step.path, vars),
            expandString(step.content, vars)
          )
          break
        case 'write-artifact':
          this.applyArtifactWrite(build, expandString(step.path, vars), step.variant ?? 'v1')
          break
        case 'ask': {
          const res = await this.handleAskStep(sessionId, build, step, vars, signal, sink)
          if (res === 'disconnected') return 'disconnected'
          break
        }
        case 'plan-loop': {
          const res = await this.handlePlanLoopStep(sessionId, build, step, vars, signal, sink)
          if (res === 'disconnected') return 'disconnected'
          break
        }
        case 'disconnect': {
          const message = expandString(step.message, vars)
          this.asks.denyAll()
          sink({
            type: 'note',
            id: this.store.nextToken('dc'),
            text: message,
            error: true
          })
          this.set({ status: 'off', error: message })
          return 'disconnected'
        }
        case 'turn-end':
          sink({
            type: 'turn-end',
            id: this.store.nextToken('end'),
            text: expandString(step.text, vars),
            error: !!step.error
          })
          break
      }
    }
    return 'ok'
  }

  private applyWorkspaceWrite(build: string, relPath: string, content: string): void {
    if (!this.store.fixture.writeFiles) return
    const workspace = this.d.settings().workspace
    if (!workspace || !existsSync(workspace)) return
    if (!insideRepo(workspace, relPath)) return
    if (this.lane && laneGuard(this.lane, build, 'Write', { file_path: relPath }, workspace)) return
    const abs = resolve(workspace, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeAtomic(abs, content)
  }

  private applyArtifactWrite(build: string, relPath: string, variant: 'v1' | 'v2' | 'lane'): void {
    if (!this.store.fixture.writeFiles) return
    const workspace = this.d.settings().workspace
    if (!workspace || !existsSync(workspace)) return
    if (!insideRepo(workspace, relPath)) return
    const norm = relPath.replace(/\\/g, '/')
    if (!norm.startsWith(`builds/${build}/out/`)) return
    if (this.lane) {
      const file = norm.slice(norm.lastIndexOf('/') + 1)
      const stem = file.replace(/(?:\.prefab\.json|\.[^.]+)$/i, '')
      if (!stem.endsWith(`_${this.lane}`)) return
    }
    const abs = resolve(workspace, relPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeAtomic(abs, buildSyntheticPrefabJson(variant))
  }

  private async handleAskStep(
    sessionId: string,
    build: string,
    step: Extract<ReplayStep, { kind: 'ask' }>,
    vars: TemplateVars,
    signal: AbortSignal,
    sink: (msg: AgentMsg) => void
  ): Promise<'ok' | 'disconnected'> {
    const s = this.d.settings()
    const askId = expandString(step.id, vars)
    const input = expandUnknown(step.input, vars) as Record<string, unknown>
    const askKind = step.askKind ?? 'permission'
    const interactive = askKind === 'plan' || askKind === 'question'

    // Enforce laneGuard identically to AgentService.canUseTool.
    if (this.lane) {
      const denied = laneGuard(this.lane, build, step.tool, input, s.workspace)
      if (denied) {
        if (step.onDeny?.length) {
          return this.executeSteps(sessionId, build, step.onDeny, vars, signal, sink)
        }
        sink({
          type: 'tool-result',
          id: askId,
          text: `Builder Studio: ${denied}`,
          error: true
        })
        return 'ok'
      }
    }

    const g = step.guard ?? guard(step.tool, input, s.workspace)
    const autoAllowedByMode = !interactive && !g && FREE_MODES.includes(this.state.mode)
    const autoAllowedByRule =
      !interactive &&
      !g &&
      (s.agentAllow[build] ?? []).some((r) => ruleAllows(r, step.tool, input, s.workspace))

    if (autoAllowedByMode || autoAllowedByRule) {
      if (step.onAllow?.length) {
        return this.executeSteps(sessionId, build, step.onAllow, vars, signal, sink)
      }
      return 'ok'
    }

    const rule = g || interactive ? null : (step.rule ?? suggestRule(step.tool, input, s.workspace))
    const ask: PermissionAsk = {
      id: askId,
      build,
      tool: step.tool,
      kind: askKind,
      input,
      ...(askKind === 'question'
        ? {
            questions:
              step.questions ??
              parseQuestions(input, this.provider === 'claude' ? 'claude' : 'codex')
          }
        : {}),
      title: step.title ? expandString(step.title, vars) : null,
      reason: step.reason ? expandString(step.reason, vars) : null,
      guard: g,
      rule,
      agent: step.agent ?? null
    }

    const permit = await this.asks.ask(ask, signal)
    if (signal.aborted) throw new ReplayAbortError()

    if (permit.decision === 'always' && ask.rule) {
      this.d.addRule(build, ask.rule)
    }

    if (permit.decision === 'deny') {
      if (step.onDeny?.length) {
        return this.executeSteps(sessionId, build, step.onDeny, vars, signal, sink)
      }
      return 'ok'
    }

    if (askKind === 'question') {
      const flat = trimAnswers(permit.answers)
        .map(([q, vals]) => `${q}: ${vals.join(', ')}`)
        .join('; ')
      sink({
        type: 'tool',
        id: askId,
        name: step.tool,
        input,
        parent: null
      })
      sink({
        type: 'tool-result',
        id: askId,
        text: flat || 'User answered.',
        error: false
      })
    }

    if (step.onAllow?.length) {
      return this.executeSteps(sessionId, build, step.onAllow, vars, signal, sink)
    }
    return 'ok'
  }

  private async handlePlanLoopStep(
    sessionId: string,
    build: string,
    step: Extract<ReplayStep, { kind: 'plan-loop' }>,
    vars: TemplateVars,
    signal: AbortSignal,
    sink: (msg: AgentMsg) => void
  ): Promise<'ok' | 'disconnected'> {
    const idPrefix = expandString(step.idPrefix ?? 'plan', vars)
    const maxRevisions = step.maxRevisions ?? 5
    let currentPlan = expandString(step.initialPlan, vars)

    for (let revision = 0; revision <= maxRevisions; revision++) {
      const askId = `${idPrefix}-r${revision}`
      // Emit plan tool block (and Codex plan text when provider is codex/ollama).
      if (this.provider === 'codex' || this.provider === 'ollama') {
        sink({
          type: 'text',
          id: `${askId}:plan`,
          parent: null,
          text: currentPlan,
          plan: true,
          timestamp: this.store.clock.now()
        })
      }
      sink({
        type: 'tool',
        id: askId,
        name: 'ExitPlanMode',
        input: { plan: currentPlan },
        parent: null
      })

      const ask: PermissionAsk = {
        id: askId,
        build,
        tool: 'ExitPlanMode',
        kind: 'plan',
        input: { plan: currentPlan },
        title: 'Approve build plan',
        reason: null,
        guard: null,
        rule: null,
        agent: null
      }

      const permit = await this.asks.ask(ask, signal)
      if (signal.aborted) throw new ReplayAbortError()

      if (permit.decision === 'deny') {
        const feedback =
          permit.feedback?.trim() ||
          'The user wants to keep planning. Wait for their feedback before you change the plan.'
        sink({
          type: 'tool-result',
          id: askId,
          text: feedback,
          error: true
        })
        if (revision >= maxRevisions) {
          sink({
            type: 'text',
            id: this.store.nextToken('plan-stop'),
            parent: null,
            text: 'Paused plan revisions after maximum revision rounds.',
            timestamp: this.store.clock.now()
          })
          return 'ok'
        }
        const revVars: TemplateVars = {
          ...vars,
          feedback,
          revision: String(revision + 1)
        }
        currentPlan = step.revisedPlanTemplate
          ? expandString(step.revisedPlanTemplate, revVars)
          : `${currentPlan}\n\n## Revision ${revision + 1}\n- Applied feedback: ${feedback}`
        sink({
          type: 'text',
          id: this.store.nextToken('plan-rev'),
          parent: null,
          text: `Revising the plan based on your feedback: "${feedback}".`,
          timestamp: this.store.clock.now()
        })
        continue
      }

      // Approved (with optional editedPlan and target permission mode).
      const finalPlan = permit.editedPlan !== undefined ? permit.editedPlan : currentPlan
      const nextMode: AgentMode =
        permit.mode && permit.mode !== 'plan' && this.capabilities.modes.includes(permit.mode)
          ? permit.mode
          : 'default'
      this.set({ mode: nextMode })
      sink({
        type: 'tool-result',
        id: askId,
        text:
          permit.editedPlan !== undefined
            ? `Plan approved with user edits (${finalPlan.length} chars).`
            : 'Plan approved.',
        error: false
      })
      if (step.onApproved?.length) {
        return this.executeSteps(sessionId, build, step.onApproved, vars, signal, sink)
      }
      return 'ok'
    }
    return 'ok'
  }

  async interrupt(): Promise<void> {
    if (this.state.status !== 'running' && this.state.status !== 'starting') return
    this.asks.denyAll()
    this.turnAbort?.abort()
    await this.runningTask?.catch(() => undefined)
  }

  close(): void {
    this.activeRunId += 1
    this.asks.denyAll()
    this.turnAbort?.abort()
    this.turnAbort = null
    this.runningTask = null
    this.state = offState(this.provider, this.capabilities)
    this.d.emit('agent:state', this.state)
  }

  async configure(model: string | null, effort: Effort | null): Promise<void> {
    this.set({
      ...(model !== null ? { model } : {}),
      effort
    })
  }

  async setMode(mode: AgentMode): Promise<void> {
    this.set({ mode })
  }

  pending(): PermissionAsk[] {
    return this.asks.pending()
  }

  permit(p: Permit): void {
    this.asks.permit(p)
  }

  async commands(): Promise<AgentCommand[]> {
    return (this.store.fixture.commands ?? DEFAULT_REPLAY_COMMANDS).map((c) => ({ ...c }))
  }

  async mcp(): Promise<McpStatus[]> {
    return this.store.listMcp()
  }

  async mcpToggle(name: string, enabled: boolean): Promise<void> {
    this.store.toggleMcp(name, enabled)
  }

  async sessions(build: string): Promise<AgentSession[]> {
    return this.store.listSessions(this.d.settings().workspace, build, this.provider)
  }

  async history(id: string): Promise<AgentMsg[]> {
    return this.store.history(id, this.d.settings().workspace, this.provider)
  }

  async historyPage(
    id: string,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    return sliceHistoryMessages(await this.history(id), opts)
  }

  async fork(id: string, tag: string, point?: string): Promise<string> {
    return this.store.fork(id, tag, this.d.settings().workspace, this.provider, point)
  }

  async rewindPoints(id: string): Promise<AgentRewindPoint[]> {
    return this.store.rewindPoints(id, this.d.settings().workspace, this.provider)
  }

  async rewind(id: string, tag: string, point: string): Promise<string | null> {
    return this.store.rewind(id, tag, point, this.d.settings().workspace, this.provider)
  }

  async rename(id: string, title: string): Promise<void> {
    this.store.rename(id, title, this.d.settings().workspace, this.provider)
  }

  async remove(id: string): Promise<void> {
    this.store.remove(id, this.d.settings().workspace, this.provider)
  }

  async models(): Promise<AgentModel[]> {
    return (this.store.fixture.models ?? DEFAULT_REPLAY_MODELS).map((m) => ({ ...m }))
  }
}

export function createReplayService(
  d: AgentDeps,
  provider: Provider,
  home: string,
  lane: string | null,
  config: ReplayConfig,
  storeHandle: ReplayStoreHandle
): ReplayServiceContract {
  let store: ReplayStore
  if (storeHandle.current instanceof ReplayStore) {
    store = storeHandle.current
  } else {
    store = new ReplayStore(home, config)
    storeHandle.current = store
  }
  return new ReplayAgent(d, provider, store, lane)
}
