// The Agent panel's store: one thread per conversation, several live at once, each with its transcript, open
// permission asks and agent state, fed by main's agent:* events. A thread belongs to `build`; `session` is the
// stored session its next send resumes. `primary` is the state of the provider picked for new threads (login).
// A started thread keeps its provider until the user picks another one for it.
import { errorMessage } from '@/shared/ui/feedback/errors'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  type AgentModel,
  type AgentMode,
  type AgentMsg,
  type AgentState,
  type Effort,
  type HistoryPage,
  type PermissionAsk,
  type Provider,
  type SessionRef,
  type ToolOutputChunk,
  type ToolOutputExportRequest
} from '@shared/api'
import { CAPABILITIES, EFFORTS, offState, switchNote } from '@shared/constants'
import { queryClient, studio } from '@/shared/api/studio'
import {
  associate,
  discardDraft,
  flushDrafts,
  getDraft,
  loadDrafts,
  matchingDrafts,
  reassignDraft
} from './drafts'
import {
  appendTranscriptItem,
  buildTranscript,
  findToolById,
  isBuildRun,
  jobSummary,
  patchUserPoint,
  prependOlderItems,
  reduceLive,
  type Item
} from './transcript'
import {
  beginTurnArtifacts,
  clearTurnArtifacts,
  recordBuildToolResult,
  threadArtifactScope
} from './turn-artifacts'
import { clearReadingPosition } from './reading-position'
import { sessionKey, setSettled, setUnread, useThreadMarks } from './thread-marks'

type UserItem = Extract<Item, { kind: 'user' }>
export type Thread = {
  id: string
  build: string
  session: string | null
  from?: SessionRef // another provider was picked: its new session takes over from this one, and `session` is null
  title: string | null // the next new session's title
  restoreHistory?: boolean
  historyCursor?: string | null
  hasOlderHistory?: boolean
  loadingOlderHistory?: boolean
  sending?: boolean
  compacting?: boolean // /compact was sent and its turn has not ended
  runStartedAt?: number
  runEndedAt?: number
  lastOutcome?: 'done' | 'failed' | 'canceled'
  items: Item[]
  steers?: UserItem[] // sent into the running turn, not read yet
  asks: PermissionAsk[]
  suggestion: string | null
  state: AgentState
  mode: AgentMode
}

interface AgentStore {
  active: string // '' until a build is open
  threads: Record<string, Thread> // in creation order
  primary: AgentState
  loading: boolean // main's live threads, or a stored session's history, are on their way
}

export const useAgent = create<AgentStore>(() => ({
  active: '',
  threads: {},
  loading: true,
  primary: offState('claude')
}))

/** What was last picked for a provider; null (or absent) is the default, for speed standard. */
export type ModelPick = { model: string | null; effort: Effort | null; speed: string | null }
type Prefs = {
  open: boolean
  picks: Partial<Record<Provider, Partial<ModelPick>>>
  favorites: string[] // modelKey()s, listed under the picker's star
  mode: AgentMode // the last mode picked other than plan; new threads start in it
}
export const useAgentPrefs = create<Prefs>()(
  persist<Prefs>(() => ({ open: false, picks: {}, favorites: [], mode: 'auto' }), {
    name: 'agent-prefs',
    version: 1,
    // version 0 kept the current provider's pick beside the others'
    migrate: (saved) => {
      const { provider, model, effort, ...prefs } = saved as Prefs &
        ModelPick & { provider?: Provider }
      return provider
        ? { ...prefs, picks: { ...prefs.picks, [provider]: { model, effort } } }
        : prefs
    }
  })
)
export const modelKey = (provider: Provider, model: string): string => `${provider}:${model}`

export function setPick(provider: Provider, pick: Partial<ModelPick>): void {
  useAgentPrefs.setState((s) => ({
    picks: { ...s.picks, [provider]: { ...s.picks[provider], ...pick } }
  }))
}
export function toggleFavorite(key: string): void {
  useAgentPrefs.setState(({ favorites }) => ({
    favorites: favorites.includes(key) ? favorites.filter((k) => k !== key) : [...favorites, key]
  }))
}

export const agentModelsQuery = (
  provider: Provider
): { queryKey: readonly ['agent-models', Provider]; queryFn: () => Promise<AgentModel[]> } => ({
  queryKey: ['agent-models', provider],
  queryFn: () => studio.agent.models(provider)
})

export function resolveAgentPrefs(
  provider: Provider,
  pick: Partial<ModelPick> = {},
  models: AgentModel[] = []
): ModelPick & {
  efforts: readonly Effort[]
  defaultEffort: Effort | null
  speeds: NonNullable<AgentModel['speeds']>
} {
  const caps = CAPABILITIES[provider]
  const model = !caps.modelSelect
    ? (models[0]?.value ?? null)
    : (pick.model ??
      (provider === 'claude'
        ? 'sonnet'
        : (models.find((option) => option.isDefault)?.value ?? models[0]?.value ?? null)))
  const option = models.find((option) => option.value === model)
  const efforts = caps.effort ? (option?.efforts ?? EFFORTS) : []
  const defaultEffort =
    (['medium', option?.defaultEffort] as const).find((e) => e && efforts.includes(e)) ??
    efforts[0] ??
    null
  const effort = pick.effort && efforts.includes(pick.effort) ? pick.effort : defaultEffort
  const speeds = (caps.speed && option?.speeds) || []
  const speed = speeds.find((s) => s.value === pick.speed)?.value ?? null
  return { model, effort, speed, efforts, defaultEffort, speeds }
}

export const effortLabel = (effort: Effort): string =>
  effort === 'xhigh' ? 'Extra high' : effort[0].toUpperCase() + effort.slice(1)

export async function requestAgentPrefs(provider: Provider): Promise<ModelPick> {
  const models = await queryClient.ensureQueryData(agentModelsQuery(provider))
  const { model, effort, speed } = resolveAgentPrefs(
    provider,
    useAgentPrefs.getState().picks[provider],
    models
  )
  if (!model) throw new Error('No models are available. Check your provider in Settings.')
  return { model, effort, speed }
}

export const busy = (s: AgentState): boolean => s.status === 'running' || s.status === 'starting'

/** The remembered mode, where this provider offers it. */
export const startMode = (provider: Provider): AgentMode => {
  const { mode } = useAgentPrefs.getState()
  return CAPABILITIES[provider].modes.includes(mode) ? mode : 'default'
}

const blank = (id: string, build: string, provider: Provider): Thread => ({
  id,
  build,
  session: null,
  title: null,
  items: [],
  asks: [],
  suggestion: null,
  mode: startMode(provider),
  state: { ...offState(provider), build }
})
/** The stored session that holds the thread's conversation so far. */
export const sessionRef = (t: Thread): SessionRef | null =>
  t.from ?? (t.session ? { provider: t.state.provider, id: t.session } : null)
/** What its marks are filed under. A stored session's key outlives the thread that shows it; a thread without one has only its own id. */
export const threadKey = (t: Thread): string => {
  const ref = sessionRef(t)
  return ref ? sessionKey(ref) : t.id
}
/** No message sent yet, so the thread has nothing to take to another provider. */
export const unstarted = (t: Thread): boolean =>
  !t.sending &&
  !sessionRef(t) &&
  t.state.status === 'off' &&
  !t.items.some((i) => i.kind === 'user')
/** A thread nothing has happened in yet; switching away drops it. */
export const pristine = (t: Thread | undefined): boolean =>
  !!t &&
  !getDraft(t.id) &&
  !t.sending &&
  !sessionRef(t) &&
  !t.items.length &&
  t.state.status === 'off'

// the stand-in while no thread is active, cached so selectors that return it stay stable
const none: Partial<Record<Provider, Thread>> = {}
const empty = (provider: Provider): Thread => (none[provider] ??= blank('', '', provider))

/** The active thread (an empty stand-in, build '', while there is none). */
export const activeThread = (s: AgentStore): Thread =>
  s.threads[s.active] ?? empty(s.primary.provider)
/** Reads the active thread, see activeThread. */
export const useThread = <T>(selector: (t: Thread) => T): T =>
  useAgent((s) => selector(activeThread(s)))

/** Another thread is working on the active thread's build: their edits can collide. */
export const useSiblingBusy = (): boolean =>
  useAgent((s) => {
    const a = s.threads[s.active]
    return (
      !!a &&
      Object.values(s.threads).some((t) => t.id !== a.id && t.build === a.build && busy(t.state))
    )
  })

function patch(id: string, f: (t: Thread) => Partial<Thread>): void {
  useAgent.setState((s) =>
    s.threads[id]
      ? { threads: { ...s.threads, [id]: { ...s.threads[id], ...f(s.threads[id]) } } }
      : s
  )
}
const fail = (id: string) => (e: unknown) =>
  patch(id, (t) => ({
    items: appendTranscriptItem(t.items, {
      kind: 'note',
      id: `err:${Date.now()}`,
      text: errorMessage(e),
      error: true
    })
  }))

async function fetchHistoryPage(
  ref: SessionRef,
  opts?: { cursor?: string | null; limit?: number }
): Promise<HistoryPage> {
  if (typeof studio.agent.historyPage === 'function') {
    return studio.agent.historyPage(ref, opts)
  }
  const messages = await studio.agent.history(ref)
  return { messages, cursor: null, hasMore: false }
}

/** Makes `id` active (adding `extra` threads first) and drops the active thread if nothing happened in it. */
export function activate(id: string, extra: Thread[] = []): void {
  openSessionSeq++
  flushDrafts()
  loadDrafts()
  useAgent.setState((s) => {
    const threads = { ...s.threads, ...Object.fromEntries(extra.map((t) => [t.id, t])) }
    if (s.active !== id && pristine(s.threads[s.active])) delete threads[s.active]
    return { active: id, threads, loading: false }
  })
  const t = useAgent.getState().threads[id]
  if (t) recent.set(t.build, id)
  if (t?.restoreHistory && t.session) {
    const seq = openSessionSeq
    useAgent.setState({ loading: true })
    void fetchHistoryPage({ provider: t.state.provider, id: t.session })
      .then(
        (page) => {
          if (seq !== openSessionSeq || !useAgent.getState().threads[id]) return
          const history = buildTranscript(page.messages)
          patch(id, (cur) => ({
            restoreHistory: false,
            historyCursor: page.cursor,
            hasOlderHistory: page.hasMore,
            loadingOlderHistory: false,
            items: cur.items.length ? [...history, ...cur.items] : history
          }))
        },
        (e) => {
          if (seq === openSessionSeq) fail(id)(e)
        }
      )
      .finally(() => {
        if (seq === openSessionSeq) useAgent.setState({ loading: false })
      })
  }
}

function receivePrimary(state: AgentState): void {
  const s = useAgent.getState()
  useAgent.setState({ primary: state })
  const t = s.threads[s.active]
  if (t && s.primary.provider !== state.provider && unstarted(t)) reprovide(t, state.provider)
}

function reprovide(t: Thread, provider: Provider): void {
  const from = sessionRef(t)
  patch(t.id, () => ({
    state: { ...offState(provider), build: t.build },
    mode: CAPABILITIES[provider].modes.includes(t.mode) ? t.mode : 'default',
    suggestion: null,
    // picked back before a message was sent: the session goes on as if nothing happened
    ...(from?.provider === provider
      ? { session: from.id, from: undefined }
      : { session: null, from: from ?? undefined })
  }))
  // a started thread's draft stays with the stored session: that is what a restart can reopen
  if (!from) reassignDraft({ ...t, state: { provider } })
}

/** Moves the thread to another provider, from the next message on. Returns what to wait for when it cannot yet. */
export function switchProvider(provider: Provider): string | null {
  const t = activeThread(useAgent.getState())
  if (!t.build || t.state.provider === provider) return null
  if (t.sending) return 'Wait for the message to be sent.'
  if (busy(t.state))
    return 'Wait for the turn to finish, or stop it, before you switch the provider.'
  if (getDraft(t.id)?.uploads.length) return 'Wait for the attachments to finish uploading.'
  reprovide(t, provider)
  return null
}
const interruptedThreads = new Map<string, number>() // when Stop was pressed
// threads stopped before their message was accepted: it returns to the composer without an error
const stoppedSends = new Set<string>()

function receiveState(id: string, state: AgentState): void {
  const t = useAgent.getState().threads[id]
  // main dropping what the thread had on its earlier provider
  if (t && t.state.provider !== state.provider) return
  if (state.sessionId && state.build && (!t || state.build === t.build))
    associate(t ?? { id, build: state.build, state, session: null }, state.sessionId)
  if (!t) {
    if (state.build) {
      const now = Date.now()
      useAgent.setState((s) => ({
        threads: {
          ...s.threads,
          [id]: {
            ...blank(id, state.build!, state.provider),
            session: state.sessionId,
            state,
            mode: state.mode,
            ...(busy(state) ? { runStartedAt: now } : {}),
            ...(state.error ? { runStartedAt: now, runEndedAt: now, lastOutcome: 'failed' } : {})
          }
        }
      }))
    }
    return
  }
  patch(id, (cur) => {
    const wasBusy = busy(cur.state)
    const isBusy = busy(state)
    const now = Date.now()
    let lifecycle: Pick<Thread, 'runStartedAt' | 'runEndedAt' | 'lastOutcome'> = {}
    if (isBusy && !wasBusy) {
      interruptedThreads.delete(id)
      lifecycle = { runStartedAt: now, runEndedAt: undefined, lastOutcome: undefined }
    } else if (!isBusy && wasBusy) {
      const wasInterrupted = interruptedThreads.delete(id)
      lifecycle = {
        runStartedAt: cur.runStartedAt ?? now,
        runEndedAt: now,
        lastOutcome: state.error ? 'failed' : wasInterrupted ? 'canceled' : 'done'
      }
    } else if (!isBusy && state.error && state.error !== cur.state.error) {
      interruptedThreads.delete(id)
      lifecycle = {
        runStartedAt: cur.runStartedAt ?? now,
        runEndedAt: now,
        lastOutcome: 'failed'
      }
    }
    return {
      state,
      ...lifecycle,
      ...(wasBusy && !isBusy ? { compacting: false } : {}),
      ...(isBusy ? { suggestion: null } : {}),
      ...(state.status !== 'off' ? { mode: state.mode } : {}),
      ...(state.build === cur.build && state.sessionId
        ? { session: state.sessionId, from: undefined }
        : {})
    }
  })
  const now = useAgent.getState().threads[id]
  if (busy(state)) setUnread(threadKey(t), null)
  else if (now.runEndedAt && now.runEndedAt !== t.runEndedAt) {
    const outcome = now.lastOutcome
    setUnread(
      threadKey(now),
      outcome === 'done' || outcome === 'failed' ? { build: now.build, outcome } : null
    )
  }
}

/** Moves a waiting steer to where the agent read it, or to where the turn ended without that. */
function settleSteer(id: string, m: Extract<AgentMsg, { type: 'steer' }>): void {
  const t = useAgent.getState().threads[id]
  const item = t?.steers?.find((x) => x.id === `me:${m.id}`)
  if (!t || !item) return
  if (m.state === 'turn') {
    beginTurnArtifacts(threadArtifactScope(id), t.build)
    // a Stop pressed before the message was sent ended the previous turn, a later one stops this turn
    if ((interruptedThreads.get(id) ?? Infinity) <= (item.timestamp ?? 0))
      interruptedThreads.delete(id)
  }
  const settled: UserItem =
    m.state === 'turn'
      ? { ...item, ...(m.point ? { point: m.point } : {}) }
      : { ...item, steer: m.state }
  patch(id, (t) => ({
    steers: t.steers?.filter((x) => x.id !== item.id),
    items: appendTranscriptItem(t.items, settled),
    ...(m.state === 'turn' ? { compacting: false } : {}), // the /compact turn is over
    // main stays running between the two turns; an idle thread's run begins in receiveState
    ...(m.state === 'turn' && busy(t.state) ? { runStartedAt: Date.now() } : {})
  }))
}

studio.agent.onMsg(({ thread, data }) => {
  if (thread) {
    if (data.type === 'steer') return settleSteer(thread, data)
    if (data.type === 'suggestion')
      patch(thread, (t) => ({
        suggestion: !busy(t.state) && !t.asks.length ? data.text : null
      }))
    else {
      let wroteCapture: { build: string; toolId: string; path: string } | null = null
      patch(thread, (t) => {
        const items = reduceLive(t.items, data)
        if (data.type === 'tool-result') {
          const tool = findToolById(items, data.id)
          if (tool && (isBuildRun(tool.input) || tool.events?.length)) {
            const wrote = jobSummary(tool.events ?? []).wrote
            if (wrote) wroteCapture = { build: t.build, toolId: tool.id, path: wrote.path }
          }
        }
        return {
          items,
          // a /compact writes none of these, so they belong to a turn Claude started after it
          ...(data.type === 'user' || data.type === 'text' || data.type === 'tool'
            ? { suggestion: null, compacting: false }
            : {})
        }
      })
      if (wroteCapture) {
        const cap = wroteCapture as { build: string; toolId: string; path: string }
        recordBuildToolResult(threadArtifactScope(thread), cap.build, cap.toolId, cap.path)
      }
    }
  }
  if (data.type === 'turn-end') void queryClient.invalidateQueries({ queryKey: ['agent-sessions'] })
})
studio.agent.onState(({ thread, data }) => {
  if (!thread) return receivePrimary(data)
  const before = useAgent.getState().threads[thread]
  receiveState(thread, data)
  // a finished turn used some of the plan
  if (before && busy(before.state) && !busy(data))
    void queryClient.invalidateQueries({ queryKey: ['agent-limits', data.provider] })
})
studio.agent.onAsk(({ thread, data }) => {
  if (thread)
    patch(thread, (t) => ({
      asks:
        'done' in data
          ? t.asks.filter((x) => x.id !== data.done)
          : [...t.asks.filter((x) => x.id !== data.id), data],
      ...('done' in data ? {} : { suggestion: null })
    }))
})
void studio.agent
  .state()
  .then(async ({ primary, threads }) => {
    receivePrimary(primary)
    for (const [id, state] of Object.entries(threads)) receiveState(id, state)
    // the panel may have opened an empty thread before main's live ones arrived
    const s = useAgent.getState()
    const live = Object.values(s.threads).findLast((t) => t.build === s.threads[s.active]?.build)
    if (live && pristine(s.threads[s.active])) activate(live.id)
    const asks = await studio.agent.pending()
    for (const { thread, ask } of asks) {
      patch(thread, (t) => ({
        asks: [...t.asks.filter((x) => x.id !== ask.id), ask]
      }))
    }
  })
  .finally(() => useAgent.setState({ loading: false }))

/** A new empty thread on `build`, now active; its first send starts a new session titled `title`. */
export function newThread(
  build: string,
  title: string | null = null,
  provider = useAgent.getState().primary.provider
): string {
  const id = crypto.randomUUID()
  activate(id, [{ ...blank(id, build, provider), title }])
  return id
}

/** Shows a build's most recent thread, or an empty new one. Running threads keep running. */
export function follow(build: string): void {
  const s = useAgent.getState()
  if (s.threads[s.active]?.build === build) return
  const drafts = matchingDrafts(build)
  for (const d of drafts) {
    const live = s.threads[d.id]
    if (live?.session && !live.items.length && !live.asks.length && !busy(live.state))
      patch(live.id, () => ({ restoreHistory: true }))
    if (live?.session) associate(live, live.session)
  }
  const restored = drafts
    .filter((d) => !s.threads[d.id])
    .map((d) => ({
      ...blank(d.id, build, d.provider),
      session: d.session,
      restoreHistory: !!d.session
    }))
  const last = Object.values(s.threads).findLast((t) => t.build === build)
  const id = recent.get(build)
  const { settled } = useThreadMarks.getState()
  const target =
    (id && s.threads[id]?.build === build ? id : undefined) ??
    drafts.findLast((d) => !(`${d.provider}:${d.session}` in settled))?.id ??
    last?.id
  if (target) activate(target, restored)
  else newThread(build)
}

const recent = new Map<string, string>()
let openSessionSeq = 0

export async function openSession(ref: SessionRef, onBuild?: string): Promise<void> {
  const s = useAgent.getState()
  const build = onBuild ?? s.threads[s.active]?.build
  if (!build) return
  const findLive = (): Thread | undefined =>
    Object.values(useAgent.getState().threads).find(
      (t) => t.build === build && sessionRef(t)?.id === ref.id
    )
  const live = findLive()
  if (live) return activate(live.id)
  const seq = ++openSessionSeq
  useAgent.setState({ loading: true })
  let page: HistoryPage
  try {
    page = await fetchHistoryPage(ref)
  } finally {
    if (seq === openSessionSeq) useAgent.setState({ loading: false })
  }
  if (seq !== openSessionSeq) return
  const existing = findLive()
  if (existing) return activate(existing.id)
  const id =
    matchingDrafts(build).find((d) => d.provider === ref.provider && d.session === ref.id)?.id ??
    crypto.randomUUID()
  activate(id, [
    {
      ...blank(id, build, ref.provider),
      session: ref.id,
      historyCursor: page.cursor,
      hasOlderHistory: page.hasMore,
      loadingOlderHistory: false,
      items: buildTranscript(page.messages)
    }
  ])
}

/** Loads and prepends the next older page of stored history for `id`, if available. */
export async function loadOlderHistory(id: string): Promise<void> {
  const t = useAgent.getState().threads[id]
  const ref = t && sessionRef(t)
  if (!ref || !t.hasOlderHistory || !t.historyCursor || t.loadingOlderHistory) return
  const cursor = t.historyCursor
  patch(id, () => ({ loadingOlderHistory: true }))
  try {
    const page = await fetchHistoryPage(ref, { cursor })
    const cur = useAgent.getState().threads[id]
    // the cursor names its own session, so the page still fits when the provider changed meanwhile
    if (!cur || cur.historyCursor !== cursor) return
    const older = buildTranscript(page.messages)
    patch(id, (latest) => {
      if (!older.length) {
        return {
          historyCursor: page.cursor,
          hasOlderHistory: page.hasMore,
          loadingOlderHistory: false
        }
      }
      return {
        items: prependOlderItems(older, latest.items),
        historyCursor: page.cursor,
        hasOlderHistory: page.hasMore,
        loadingOlderHistory: false
      }
    })
  } catch (e) {
    patch(id, () => ({ loadingOlderHistory: false }))
    fail(id)(e)
  }
}

export function setThreadTitle(id: string, title: string): void {
  patch(id, () => ({ title }))
}

/** Sends a message; while a turn runs it joins that turn (a steer). */
export async function send(
  text: string,
  opts: { title?: string; attachments?: string[]; command?: boolean; thread?: string } = {}
): Promise<boolean> {
  const { active, threads } = useAgent.getState()
  const t = threads[active]
  if (!t || t.sending || (opts.thread && opts.thread !== active)) return false
  stoppedSends.delete(active)
  setSettled(threadKey(t), false)
  patch(active, () => ({ sending: true }))
  const attachments = opts.attachments?.length ? opts.attachments : undefined
  const uuid = crypto.randomUUID()
  const itemId = `me:${uuid}`
  const steer = !opts.command && t.state.status === 'running'
  const { provider } = t.state
  // a steer joins the turn that already took the conversation over
  const from = steer ? undefined : t.from
  const note = from && { ...switchNote(uuid, provider), kind: 'note' as const }
  const item: UserItem = {
    kind: 'user',
    id: itemId,
    text,
    timestamp: Date.now(),
    ...(attachments ? { attachments } : {})
  }
  if (steer) patch(active, (t) => ({ steers: [...(t.steers ?? []), item] }))
  else if (!opts.command) {
    beginTurnArtifacts(threadArtifactScope(active), t.build)
    patch(active, (t) => ({
      title: sessionRef(t) ? t.title : null,
      suggestion: null,
      items: appendTranscriptItem(note ? appendTranscriptItem(t.items, note) : t.items, item)
    }))
  } else patch(active, () => ({ suggestion: null, compacting: true }))
  return requestAgentPrefs(provider)
    .then((pick) => {
      if (!useAgent.getState().threads[active]) throw Error('The conversation was closed.')
      return studio.agent.send(active, {
        provider,
        build: t.build,
        text,
        resume: t.session ? { provider, id: t.session } : null,
        ...(from ? { handoff: from } : {}),
        ...pick,
        title: t.session ? undefined : (opts.title ?? t.title ?? undefined),
        mode: t.mode,
        attachments,
        ...(steer ? { steer: uuid } : {})
      })
    })
    .then((point) => {
      // earlier turns are rewound and forked in their own session, which is no longer the thread's
      if (from)
        patch(active, (cur) => ({
          items: cur.items.map((x) =>
            x.kind === 'user' && x.point ? { ...x, point: undefined } : x
          )
        }))
      if (point && !opts.command)
        patch(active, (cur) => ({
          items: patchUserPoint(cur.items, itemId, point)
        }))
      return true
    })
    .catch((e: unknown) => {
      if (from) associate({ ...t, state: from }, from.id)
      patch(active, (cur) => ({
        ...(from ? { session: null, from } : {}),
        items: cur.items.filter((x) => x.id !== itemId && x.id !== note?.id),
        steers: cur.steers?.filter((x) => x.id !== itemId),
        title: cur.title ?? t.title,
        ...(opts.command ? { compacting: false } : {})
      }))
      if (!stoppedSends.delete(active)) fail(active)(e)
      return false
    })
    .finally(() => patch(active, () => ({ sending: false })))
}

/** The active thread's mode; a live thread switches now, an idle one on its next send. */
export async function setMode(mode: AgentMode): Promise<void> {
  const { active, threads } = useAgent.getState()
  const t = threads[active]
  if (!t || !t.state.capabilities.modes.includes(mode)) return
  patch(active, () => ({ mode }))
  if (mode !== 'plan') useAgentPrefs.setState({ mode })
  if (t.state.status !== 'off') await studio.agent.setMode(active, mode).catch(fail(active))
}

/** Clears the active thread's ghost-text prompt suggestion. */
export function dismissSuggestion(): void {
  const { active } = useAgent.getState()
  if (active) patch(active, () => ({ suggestion: null }))
}

/** Implements a Codex plan (with optional user edits), switching back to the remembered working mode. */
export async function implementPlan(editedPlan?: string): Promise<boolean> {
  const thread = useAgent.getState().active
  await setMode(startMode(activeThread(useAgent.getState()).state.provider))
  return send(
    editedPlan !== undefined
      ? `Implement this updated plan:\n\n${editedPlan}`
      : 'Implement the plan.',
    { thread }
  )
}

/** Sends revision feedback for a Codex plan while staying in Plan mode. */
export async function revisePlan(feedback: string): Promise<boolean> {
  const thread = useAgent.getState().active
  const text = feedback.trim()
  if (!text) return false
  if (activeThread(useAgent.getState()).mode !== 'plan') await setMode('plan')
  return send(text, { thread })
}

/** Stops a specific thread's turn; its session stays live. */
export async function interruptThread(id: string): Promise<void> {
  if (!id) return
  interruptedThreads.set(id, Date.now())
  if (useAgent.getState().threads[id]?.sending) stoppedSends.add(id)
  await studio.agent.interrupt(id)
}

/** Stops the active thread's turn; its session stays live. */
export async function interrupt(): Promise<void> {
  const { active } = useAgent.getState()
  if (active) await interruptThread(active)
}

export function readToolOutput(
  id: string,
  opts?: { offset?: number; limit?: number }
): Promise<ToolOutputChunk> {
  return studio.agent.toolOutput(id, opts)
}

export function copyToolOutput(id: string): Promise<void> {
  return studio.agent.copyToolOutput(id)
}

export function exportToolOutput(req: ToolOutputExportRequest): Promise<string | null> {
  return studio.agent.exportToolOutput(req)
}

/** Ends a thread's live session (it stays resumable from the session list) and drops it from the panel. */
export async function closeThread(id: string, keepDraft = false): Promise<void> {
  const t = useAgent.getState().threads[id]
  if (!t) return
  await studio.agent.close(id)
  if (!keepDraft) discardDraft(id, true)
  if (!t.session) setUnread(id, null)
  clearReadingPosition(id)
  clearTurnArtifacts(threadArtifactScope(id))
  useAgent.setState((s) => {
    const threads = { ...s.threads }
    delete threads[id]
    return { threads, active: s.active === id ? '' : s.active }
  })
  if (!useAgent.getState().active) {
    if (keepDraft) newThread(t.build)
    else follow(t.build)
  }
}
