import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { z } from 'zod'
import { CAPABILITIES, MCP_URL, offState } from '@shared/constants'
import {
  type AgentCapabilities,
  type AgentCommand,
  type AgentMode,
  type AgentModel,
  type AgentMsg,
  type AgentRewindPoint,
  type AgentSend,
  type AgentSession,
  type AgentState,
  type Effort,
  type HistoryPage,
  type McpStatus,
  type PermissionAsk,
  type Permit,
  type Settings
} from '@shared/api'
import { pythonEnv } from '../app/settings'
import { findAntigravity } from '../runtime/detect'
import { toolPath, writeAtomic } from '../workspace/paths'
import { filesText, imageType, splitAttachments } from '../workspace/refs'
import type { AgentDeps } from './agent'
import { agentResources } from './agent-resources'
import { AskQueue, questionInstruction, questionResult, targetInstruction } from './ask-queue'
import { bindChat, unbindChat } from './mcp'
import { StdioRpc, type RpcMessage } from './codex-rpc'
import { accountEnv } from './provider-setup'
import { sliceHistoryMessages } from './history-page'

const Index = z.record(
  z.uuid(),
  z.object({ workspace: z.string(), build: z.string(), title: z.string(), modified: z.number() })
)
const Models = z.object({
  currentModelId: z.string(),
  availableModels: z.array(z.object({ modelId: z.string(), name: z.string() }))
})
const Permission = z.object({
  toolCall: z.object({ title: z.string(), rawInput: z.unknown().optional() }),
  options: z.array(z.object({ optionId: z.string(), kind: z.string() }))
})
export type AcpUpdate = {
  sessionUpdate: string
  content?: unknown
  toolCallId?: string | null
  title?: string | null
  status?: string | null
  rawInput?: unknown
  rawOutput?: unknown
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isNullishString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string'
}

export function parseAcpUpdate(raw: unknown): AcpUpdate {
  if (!isPlainRecord(raw)) throw new Error('Expected ACP session/update payload to be an object')
  if (typeof raw.sessionUpdate !== 'string')
    throw new Error('Expected ACP session/update "sessionUpdate" to be a string')
  if (!isNullishString(raw.toolCallId))
    throw new Error('Expected ACP session/update "toolCallId" to be a string or null')
  if (!isNullishString(raw.title))
    throw new Error('Expected ACP session/update "title" to be a string or null')
  if (!isNullishString(raw.status))
    throw new Error('Expected ACP session/update "status" to be a string or null')
  return raw as AcpUpdate
}

const input = (v: unknown): Record<string, unknown> => (isPlainRecord(v) ? v : {})
const unsupported = (): never => {
  throw new Error('Antigravity does not support this operation in Studio.')
}

// ACP v1. The CLI owns Google sign-in, model execution, workspace permissions and native sessions.
export class AntigravityAgent {
  readonly backgroundWork = false // this provider does not report any
  readonly capabilities: AgentCapabilities = CAPABILITIES.antigravity
  state = offState('antigravity')
  private rpc?: StdioRpc
  private asks: AskQueue
  private chatKey?: string
  private quizCalls = new Set<string>()
  private abort = new AbortController()
  private messages: AgentMsg[] = []
  private textId: string = randomUUID()
  private prompts = 0 // unanswered ones: the turn's own and its steers
  private indexPath: string
  constructor(
    private d: AgentDeps,
    private home: string
  ) {
    this.asks = new AskQueue((ask) => d.emit('agent:ask', ask))
    this.indexPath = join(home, 'sessions.json')
  }
  private set(change: Partial<AgentState>): void {
    this.state = { ...this.state, ...change }
    this.d.emit('agent:state', this.state)
  }
  private index(): z.infer<typeof Index> {
    return existsSync(this.indexPath)
      ? Index.parse(JSON.parse(readFileSync(this.indexPath, 'utf8')))
      : {}
  }
  private owned(id: string, build?: string): z.infer<typeof Index>[string] {
    const item = this.index()[z.uuid().parse(id)]
    if (
      !item ||
      item.workspace !== this.d.settings().workspace ||
      (build !== undefined && item.build !== build)
    )
      throw new Error('This Antigravity session belongs to another workspace or build.')
    return item
  }
  private save(): void {
    const { sessionId: id } = this.state
    if (!id) return
    const index = this.index()
    if (!index[id]) return
    index[id].modified = Date.now()
    writeAtomic(join(this.home, id + '.json'), JSON.stringify(this.messages))
    writeAtomic(this.indexPath, JSON.stringify(index))
  }
  async sessions(build: string): Promise<AgentSession[]> {
    const workspace = this.d.settings().workspace
    return Object.entries(this.index())
      .filter(([, v]) => v.workspace === workspace && v.build === build)
      .map(([id, v]): AgentSession => ({
        provider: 'antigravity',
        id,
        title: v.title,
        tag: build,
        modified: v.modified
      }))
      .sort((a, b) => b.modified - a.modified)
  }
  async history(id: string): Promise<AgentMsg[]> {
    this.owned(id)
    return JSON.parse(readFileSync(join(this.home, id + '.json'), 'utf8'))
  }
  async historyPage(
    id: string,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    return sliceHistoryMessages(await this.history(id), opts)
  }
  async rename(id: string, title: string): Promise<void> {
    this.owned(id)
    const index = this.index()
    index[id].title = title
    writeAtomic(this.indexPath, JSON.stringify(index))
  }
  async remove(id: string): Promise<void> {
    this.owned(id)
    const index = this.index()
    delete index[id]
    writeAtomic(this.indexPath, JSON.stringify(index))
  }
  private connect(s: Settings, live: boolean): StdioRpc {
    const file = findAntigravity()
    if (!file) throw new Error('Install Antigravity CLI first.')
    mkdirSync(this.home, { recursive: true })
    const rpc = new StdioRpc(
      file,
      ['acp'],
      { cwd: live ? s.workspace : this.home, env: accountEnv(pythonEnv(s)) },
      (m) => {
        if (live && rpc === this.rpc)
          void this.receive(rpc, m).catch((e) => {
            if (this.rpc === rpc) this.fail(e)
          })
        else if (m.id !== undefined) rpc.reject(m.id, 'No active turn')
      },
      (e) => {
        if (this.rpc === rpc) this.fail(e)
      },
      true
    )
    return rpc
  }
  private async open(
    rpc: StdioRpc,
    s: Settings,
    build: string | null, // null only lists the models
    sessionId?: string
  ): Promise<{ sessionId?: string; models?: unknown }> {
    const result = await rpc.request<{ protocolVersion: number }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'hytale-builder-studio', version: '1' }
    })
    if (result.protocolVersion !== 1) throw new Error('Unsupported Antigravity ACP version.')
    const headers: { name: string; value: string }[] = []
    if (build !== null) {
      if (this.rpc !== rpc) throw new Error('Antigravity session closed.')
      this.chatKey = randomUUID()
      headers.push(
        bindChat(this.chatKey, async (questions, signal) => {
          if (this.rpc !== rpc || this.state.status !== 'running')
            throw new Error('No active turn.')
          const turn = this.abort.signal
          const replies = await this.asks.quiz(
            build,
            questions,
            signal ? AbortSignal.any([signal, turn]) : turn
          )
          // ACP tool titles and raw output are optional. Keep the actual answers in our local history.
          const id = randomUUID()
          this.textId = randomUUID()
          this.emit({ type: 'tool', id, name: 'ask_questions', input: { questions }, parent: null })
          this.emit({
            type: 'tool-result',
            id,
            error: false,
            text: JSON.stringify(questionResult(questions, replies))
          })
          return replies
        })
      )
    }
    return rpc.request(sessionId ? 'session/resume' : 'session/new', {
      sessionId,
      cwd: build === null ? this.home : s.workspace,
      mcpServers: build === null ? [] : [{ name: 'studio', type: 'http', url: MCP_URL, headers }],
      _meta:
        build === null
          ? undefined
          : {
              antigravity: {
                systemPrompt: {
                  append:
                    agentResources(s).instructions +
                    targetInstruction(build, s.patchline) +
                    questionInstruction('ask_questions on the studio MCP server')
                },
                eagerMcpServers: ['studio']
              }
            }
    })
  }
  async models(): Promise<AgentModel[]> {
    const s = this.d.settings(),
      rpc = this.connect(s, false)
    try {
      const models = Models.parse((await this.open(rpc, s, null)).models)
      return models.availableModels.map((m) => ({
        value: m.modelId,
        name: m.name,
        isDefault: m.modelId === models.currentModelId
      }))
    } finally {
      rpc.close()
    }
  }
  private emit(m: AgentMsg): void {
    const last = this.messages.at(-1)
    if (m.type === 'text' && last?.type === 'text' && m.id === last.id) last.text += m.text
    else this.messages.push({ ...m })
    this.d.emit('agent:msg', m)
  }
  private async receive(rpc: StdioRpc, m: RpcMessage): Promise<void> {
    if (m.id !== undefined) {
      if (
        m.method !== 'session/request_permission' ||
        !this.state.sessionId ||
        m.params.sessionId !== this.state.sessionId ||
        this.state.status !== 'running'
      )
        return rpc.reject(m.id, 'Unsupported request')
      const { toolCall, options } = Permission.parse(m.params)
      const signal = this.abort.signal
      const answer = await this.asks.ask(
        {
          id: randomUUID(),
          build: this.state.build!,
          tool: toolCall.title,
          input: input(toolCall.rawInput),
          title: toolCall.title,
          guard: 'Decide for this action only.',
          reason: null,
          rule: null,
          agent: null
        },
        signal
      )
      if (this.rpc !== rpc) return
      const option = options.find(
        (o) => o.kind === (answer.decision === 'allow' ? 'allow_once' : 'reject_once')
      )
      rpc.respond(m.id, {
        outcome:
          option && !signal.aborted
            ? { outcome: 'selected', optionId: option.optionId }
            : { outcome: 'cancelled' }
      })
      return
    }
    if (m.method !== 'session/update' || m.params.sessionId !== this.state.sessionId) return
    const u = parseAcpUpdate(m.params.update)
    // The session-bound MCP handler already records the quiz with the user's answers.
    if (
      u.toolCallId &&
      u.sessionUpdate === 'tool_call' &&
      /^(?:mcp__studio__|studio[.: ]+)?ask_questions$/i.test(u.title ?? '')
    ) {
      this.quizCalls.add(u.toolCallId)
    }
    if (u.toolCallId && this.quizCalls.has(u.toolCallId)) {
      if (u.status === 'completed' || u.status === 'failed') this.quizCalls.delete(u.toolCallId)
      return
    }
    const thought = u.sessionUpdate === 'agent_thought_chunk'
    if (
      (thought || u.sessionUpdate === 'agent_message_chunk') &&
      isPlainRecord(u.content) &&
      u.content.type === 'text' &&
      typeof u.content.text === 'string'
    ) {
      // chunks carry no id: a switch between thinking and answering starts a new text, also when a
      // tool's result came in between
      const last = this.messages.findLast((x) => x.type === 'text')
      if (last && !!last.thought !== thought) this.textId = randomUUID()
      this.emit({
        type: 'text',
        id: this.textId,
        parent: null,
        delta: true,
        text: u.content.text,
        ...(thought ? { thought } : {})
      })
    }
    if (u.sessionUpdate === 'tool_call' && u.toolCallId) {
      this.textId = randomUUID()
      this.emit({
        type: 'tool',
        id: u.toolCallId,
        name: u.title ?? 'Antigravity',
        parent: null,
        input: input(u.rawInput)
      })
    }
    if (u.toolCallId && (u.status === 'completed' || u.status === 'failed')) {
      const parts = Array.isArray(u.content)
        ? u.content.map((c) => input(input(c).content).text).filter((t) => typeof t === 'string')
        : []
      this.emit({
        type: 'tool-result',
        id: u.toolCallId,
        text: parts.join('\n') || String(typeof u.rawOutput === 'string' ? u.rawOutput : u.status),
        error: u.status === 'failed'
      })
    }
  }
  private content(a: AgentSend, workspace: string): Record<string, unknown>[] {
    const { images, files } = splitAttachments(workspace, a.attachments ?? [])
    for (const file of files) toolPath(workspace, file)
    return [
      { type: 'text', text: a.text + filesText(files) },
      ...images.map((f) => ({
        type: 'image',
        mimeType: imageType(f),
        data: readFileSync(toolPath(workspace, f)).toString('base64')
      }))
    ]
  }
  /** Antigravity moves its running turn on to a prompt sent meanwhile, so the last answer ends the turn. */
  private prompt(rpc: StdioRpc, prompt: Record<string, unknown>[]): void {
    this.prompts++
    void rpc
      .request<{ stopReason: string }>('session/prompt', {
        sessionId: this.state.sessionId,
        prompt
      })
      .then(({ stopReason }) => {
        if (this.rpc !== rpc || --this.prompts > 0) return
        this.quizCalls.clear()
        this.abort.abort()
        const error =
          stopReason === 'end_turn' || stopReason === 'cancelled'
            ? null
            : 'Antigravity stopped: ' + stopReason
        this.emit({
          type: 'turn-end',
          id: randomUUID(),
          text: error ?? (stopReason === 'cancelled' ? 'Stopped' : stopReason),
          error: !!error
        })
        this.save()
        this.set({ status: 'idle', error })
      })
      .catch((e) => {
        if (this.rpc === rpc) this.fail(e)
      })
  }
  /** Adds a message to the running turn. */
  async steer(a: AgentSend & { steer: string }): Promise<void> {
    const rpc = this.rpc
    if (!rpc || this.state.status !== 'running' || this.abort.signal.aborted)
      throw new Error('No turn is running.')
    if (this.asks.pending().length)
      throw new Error('Answer the open request first, then send again.')
    const content = this.content(a, this.d.settings().workspace)
    this.messages.push({
      type: 'user',
      id: a.steer,
      text: a.text,
      timestamp: Date.now(),
      steer: true
    })
    this.save()
    this.textId = randomUUID()
    this.prompt(rpc, content)
    // ACP does not report when the agent reads it
    this.d.emit('agent:msg', { type: 'steer', id: a.steer, state: 'read' })
  }
  async send(a: AgentSend): Promise<undefined> {
    if (this.state.status === 'starting' || this.state.status === 'running')
      throw new Error('Wait for Antigravity to finish.')
    const s = this.d.projectSettings?.(a.build) ?? this.d.settings()
    if (
      !s.workspace ||
      a.provider !== 'antigravity' ||
      (a.resume && a.resume.provider !== 'antigravity')
    )
      throw new Error('Select the Antigravity workspace first.')
    if (a.resume) this.owned(a.resume.id, a.build)
    const content = this.content(a, s.workspace)
    if (this.state.build !== a.build || this.state.sessionId !== a.resume?.id) this.close()
    const fresh = !this.rpc
    const rpc = (this.rpc ??= this.connect(s, true))
    this.abort = new AbortController()
    this.set({ status: 'starting', build: a.build, error: null })
    try {
      if (fresh) {
        const session = await this.open(rpc, s, a.build, a.resume?.id)
        if (this.rpc !== rpc) return
        const id = z.uuid().parse(session.sessionId ?? a.resume?.id)
        if (a.resume && id !== a.resume.id)
          throw new Error('Antigravity resumed an unexpected conversation.')
        this.messages = a.resume ? await this.history(id) : []
        if (this.rpc !== rpc) return
        if (!a.resume) {
          const index = this.index()
          index[id] = {
            workspace: s.workspace,
            build: a.build,
            title: a.title || a.text.slice(0, 90),
            modified: Date.now()
          }
          writeAtomic(this.indexPath, JSON.stringify(index))
        }
        this.set({ sessionId: id })
      }
      await this.configure(a.model, a.effort)
      if (this.rpc !== rpc) return
      await this.setMode(a.mode ?? 'default')
      if (this.rpc !== rpc) return
      this.messages.push({ type: 'user', id: randomUUID(), text: a.text, timestamp: Date.now() })
      this.save()
      this.textId = randomUUID()
      this.set({ status: 'running' })
      this.prompt(rpc, content)
    } catch (e) {
      if (this.rpc === rpc) this.fail(e)
      throw e
    }
  }
  private fail(e: unknown): void {
    const error = e instanceof Error ? e.message : String(e)
    if (this.state.status === 'running')
      this.emit({ type: 'turn-end', id: randomUUID(), text: error, error: true })
    this.close()
    this.set({ error })
  }
  close(): void {
    if (this.chatKey) unbindChat(this.chatKey)
    this.chatKey = undefined
    this.quizCalls.clear()
    if (this.state.status === 'running') {
      try {
        this.save()
      } catch {
        /* Always release the CLI if the transcript cannot be saved. */
      }
    }
    this.abort.abort()
    this.rpc?.close()
    this.rpc = undefined
    this.prompts = 0
    this.set(offState('antigravity'))
  }
  async interrupt(): Promise<void> {
    if (this.state.status === 'starting') return this.close()
    if (this.state.status !== 'running') return
    this.abort.abort()
    const signal = this.abort.signal
    this.rpc?.notify('session/cancel', { sessionId: this.state.sessionId })
    setTimeout(() => {
      if (this.abort.signal !== signal || this.state.status !== 'running') return
      this.emit({ type: 'turn-end', id: randomUUID(), text: 'Stopped', error: false })
      this.close()
    }, 5000).unref()
  }
  pending(): PermissionAsk[] {
    return this.asks.pending()
  }
  permit(p: Permit): void {
    this.asks.permit(p)
  }
  async configure(model: string | null, effort: Effort | null): Promise<void> {
    if (effort) unsupported()
    if (this.state.status === 'running') return // the next turn starts with its own pick
    const rpc = this.rpc
    if (rpc && this.state.sessionId && model && model !== this.state.model) {
      await rpc.request('session/set_model', { sessionId: this.state.sessionId, modelId: model })
      if (this.rpc === rpc) this.set({ model })
    }
  }
  async setMode(mode: AgentMode): Promise<void> {
    const rpc = this.rpc
    if (!rpc || !this.state.sessionId) return
    await rpc.request('session/set_mode', {
      sessionId: this.state.sessionId,
      modeId: mode === 'acceptEdits' ? 'accept-edits' : mode
    })
    if (this.rpc === rpc) this.set({ mode })
  }
  async commands(): Promise<AgentCommand[]> {
    return []
  }
  async mcp(): Promise<McpStatus[]> {
    return this.state.sessionId
      ? [{ name: 'studio', scope: 'session', status: 'configured', error: null }]
      : []
  }
  async mcpToggle(): Promise<void> {
    unsupported()
  }
  async rewindPoints(): Promise<AgentRewindPoint[]> {
    return []
  }
  async rewind(): Promise<never> {
    return unsupported()
  }
  async fork(): Promise<never> {
    return unsupported()
  }
}
