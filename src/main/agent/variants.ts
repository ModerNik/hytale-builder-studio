// Parallel variant sessions: A/B/C agents on one build at once, each its own agent service ("lane") on the selected
// provider. Two agents must never edit the same files, so a lane writes only builds/<build>/<stem>_<L>.<ext> and runs
// builds only with --name <name>_<L>; laneGuard (main/lanes.ts) enforces that on every tool call or approval request,
// whatever the prompt said.
import {
  CAPABILITIES,
  type AgentMsg,
  type AgentSend,
  type AgentState,
  type LaneEvent,
  type Permit,
  type PermissionAsk,
  type Provider,
  type VariantStart
} from '@shared/api'
import type { AgentDeps } from './agent'
import type { Service } from './provider-agent'

interface LaneEntry {
  build: string
  lane: string
  service: Service
  parked?: AgentState // its last state, while its idle session is closed to free the process
  // the last message of this round, with the session and picks the lane goes on with; closeAll ends the round
  sent?: AgentSend
  unsent?: string // the text of a message the session never took; the next one brings it along
  from?: string | null // the session to fork before the first message
  sending?: boolean // its session may not report a status yet
  said?: string // its last whole reply
  failed?: string // why the last message or turn failed, where the session's state does not say it
  stopped?: boolean // by the user, since the last message
  cost?: number // what the live session has cost
  spent?: number // what the lane's earlier sessions cost: each session counts from 0
}

/** The session's state, with the cost of the lane's earlier sessions. */
const total = ({ service: { state }, spent = 0 }: LaneEntry): AgentState => ({
  ...state,
  cost: state.cost === null ? null : spent + state.cost
})

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface LaneReport {
  lane: string
  provider: Provider
  state: 'running' | 'waiting' | 'done' | 'failed' | 'stopped'
  error?: string
  said?: string
}

export class VariantService {
  // <build>#<lane>: every build drafts its own variants, independently of the others
  private lanes = new Map<string, LaneEntry>()

  constructor(
    private make: (
      build: string,
      lane: string,
      provider: Provider,
      emit: AgentDeps['emit']
    ) => Service,
    readonly provider: () => Provider, // the one new rounds run on
    private broadcast: (channel: string, payload: unknown) => void,
    private cap: () => number
  ) {}

  private get(build: string, lane: string): Service | undefined {
    return this.lanes.get(`${build}#${lane}`)?.service
  }

  /** The lane as a new round starts it, its last session closed. */
  private lane(build: string, lane: string, provider: Provider): LaneEntry {
    const key = `${build}#${lane}`
    let service = this.get(build, lane)
    // a lane made for another provider is replaced
    if (!service || service.state.provider !== provider) {
      service?.close()
      // agent:msg -> variant:msg and so on, tagged with the build and lane
      service = this.make(build, lane, provider, (ch, data) => {
        const entry = this.lanes.get(key)
        const out = entry && ch === 'agent:state' ? this.track(entry, data as AgentState) : data
        if (!out) return
        if (ch === 'agent:msg' && entry) {
          const m = data as AgentMsg
          if (m.type === 'text' && !m.delta && !m.thought && !m.parent) entry.said = m.text
          if (m.type === 'turn-end') entry.failed = m.error ? m.text : undefined
        }
        this.broadcast(ch.replace('agent:', 'variant:'), { build, lane, data: out })
      })
    }
    const entry: LaneEntry = { build, lane, service }
    this.lanes.set(key, entry)
    service.close()
    return entry
  }

  /** Keeps what a closing session forgets; returns the state to show, or null for a parked lane's. */
  private track(entry: LaneEntry, state: AgentState): AgentState | null {
    const { cost = 0, spent = 0, sent } = entry
    if ((state.cost ?? 0) < cost) entry.spent = spent + cost
    entry.cost = state.cost ?? 0
    if (sent && state.build) {
      const { provider, sessionId, model, effort, speed, mode } = state
      const resume = sessionId ? { provider, id: sessionId } : sent.resume
      // a starting session does not report every pick yet
      const picks = state.status === 'starting' ? {} : { model, effort, speed, mode }
      entry.sent = { ...sent, resume, ...picks }
    }
    if (entry.parked && state.status === 'off') return null
    entry.parked = undefined // working again
    return total(entry)
  }

  private running(build?: string): string[] {
    return [...this.lanes.values()]
      .filter(
        ({ build: b, sending, service: { state } }) =>
          (!build || b === build) &&
          (sending || state.status === 'running' || state.status === 'starting')
      )
      .map(({ lane }) => lane)
  }

  busy(build?: string): boolean {
    return this.running(build).length > 0
  }

  /** The lanes of the build's current round. */
  round(build: string): LaneReport[] {
    const running = this.running(build)
    return [...this.lanes.values()]
      .filter((l) => l.build === build && l.sent)
      .map(({ lane, service, parked, stopped, said, failed }) => {
        const { provider } = service.state
        if (running.includes(lane))
          return { lane, provider, said, state: service.pending().length ? 'waiting' : 'running' }
        const { status, error } = parked ?? service.state
        if (error ?? failed)
          return { lane, provider, said, state: 'failed', error: error ?? failed }
        return { lane, provider, said, state: stopped || status === 'off' ? 'stopped' : 'done' }
      })
  }

  private async submit(entry: LaneEntry, m: AgentSend): Promise<void> {
    const { build, lane, service, from } = entry
    entry.unsent = m.text
    if (from) {
      // the lane forks for itself: a Codex fork stays write-locked in the app-server that made it
      const id = await service.fork(from, `${build}#${lane}`)
      m = { ...m, resume: { provider: m.provider, id } }
      entry.from = null
    }
    entry.sent = m
    entry.stopped = false
    entry.failed = undefined
    entry.sending = true
    try {
      await service.send(m)
      entry.unsent = undefined
    } catch (e) {
      if (entry.stopped) return // the user stopped it while it started
      entry.failed = errorText(e)
      throw e
    } finally {
      entry.sending = false
    }
  }

  /** Throws if the round cannot start; returns the provider it runs on. */
  check(v: VariantStart): Provider {
    const provider = this.provider()
    const capabilities = CAPABILITIES[provider]
    if (!capabilities.variants)
      throw new Error('The selected provider cannot isolate parallel variant edits.')
    if (v.from && !capabilities.fork)
      throw new Error('Forking conversations is unavailable for this provider.')
    if (v.effort && !capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    const mode = v.mode === 'plan' ? 'default' : (v.mode ?? 'default')
    if (v.speed && !capabilities.speed) throw new Error('Speed is unavailable for this provider.')
    if (!capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    const lanes: string[] = v.lanes.map((x) => x.lane)
    const busy = this.running(v.build)
    if (new Set(lanes).size !== lanes.length) throw new Error('each variant needs its own letter')
    for (const l of lanes) if (busy.includes(l)) throw new Error(`variant ${l} is still running`)
    if (busy.length + lanes.length > this.cap())
      throw new Error(
        `at most ${this.cap()} variants of a build at once (Settings); ${busy.join(', ')} still running`
      )
    return provider
  }

  /** Forks `from` (the main panel's session) per lane, or starts fresh, and sends each lane its prompt. */
  async start(v: VariantStart): Promise<void> {
    const provider = this.check(v)
    this.parkOthers(v.build)
    let error: unknown
    for (const { lane, text } of v.lanes) {
      const entry = this.lane(v.build, lane, provider)
      entry.from = v.from
      const m: AgentSend = {
        provider,
        build: v.build,
        text,
        resume: null,
        model: v.model,
        effort: v.effort,
        speed: v.speed,
        title: `${v.build} · variant ${lane}`,
        mode: v.mode === 'plan' ? 'default' : v.mode
      }
      try {
        if (error) throw error // the lanes after a failed one do not start either
        await this.submit(entry, m)
      } catch (e) {
        error = e
        // a follow-up starts the lane, with its task
        entry.sent ??= m
        entry.unsent = text
        entry.failed = errorText(e)
      }
    }
    if (error) throw error
  }

  async send(build: string, lane: string, text: string): Promise<void> {
    const entry = this.lanes.get(`${build}#${lane}`)
    if (!entry?.sent) throw new Error(`no variant ${lane}`)
    const running = this.running(build)
    if (!running.includes(lane) && running.length >= this.cap())
      throw new Error(`at most ${this.cap()} variants of a build at once (Settings)`)
    this.parkOthers(build)
    const { sent, unsent } = entry
    // without a session to resume, what it was told before is lost as well
    const missed = unsent ?? (sent.resume ? undefined : sent.text)
    await this.submit(entry, { ...sent, text: missed ? `${missed}\n\n${text}` : text })
  }

  /** Closes the idle sessions of these builds; each lane keeps its state and resumes on the next message. */
  park(of: (build: string, service: Service) => boolean): void {
    for (const l of this.lanes.values()) {
      if (l.service.state.status !== 'idle' || !of(l.build, l.service)) continue
      l.parked = total(l)
      l.service.close()
    }
  }

  /** Frees the other builds' idle processes, except where background work still runs: closing ends it. */
  private parkOthers(build: string): void {
    this.park((other, service) => other !== build && !service.state.background)
  }

  async interrupt(build: string, lane: string): Promise<void> {
    const entry = this.lanes.get(`${build}#${lane}`)
    if (!entry) return
    entry.stopped = true
    await entry.service.interrupt()
  }

  /** Ends the live queries of one build's lanes, or of every lane (the sessions stay resumable). */
  closeAll(build?: string): void {
    for (const l of this.lanes.values()) {
      if (build && l.build !== build) continue
      l.parked = undefined
      l.stopped = false
      l.sent = undefined
      l.sending = false
      l.service.close()
    }
  }

  reset(): void {
    this.closeAll()
    this.lanes.clear()
  }

  state(): LaneEvent<AgentState>[] {
    return [...this.lanes.values()].map((l) => ({
      build: l.build,
      lane: l.lane,
      data: l.parked ?? total(l)
    }))
  }

  pending(): LaneEvent<PermissionAsk>[] {
    return [...this.lanes.values()].flatMap(({ build, lane, service }) =>
      service.pending().map((data) => ({ build, lane, data }))
    )
  }

  permit(build: string, lane: string, p: Permit): void {
    this.get(build, lane)?.permit(p)
  }
}
