// Parallel variant sessions: A/B/C agents on one build at once, each its own agent service ("lane") on the selected
// provider. Two agents must never edit the same files, so a lane writes only builds/<build>/<stem>_<L>.<ext> and runs
// builds only with --name <name>_<L>; laneGuard (main/lanes.ts) enforces that on every tool call or approval request,
// whatever the prompt said.
import {
  CAPABILITIES,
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
  sent?: AgentSend // the last message
  stopped?: AgentState // what the user's stop interrupted: it can close the session, which clears its state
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
    private provider: () => Provider,
    private broadcast: (channel: string, payload: unknown) => void,
    private cap: () => number
  ) {}

  private get(build: string, lane: string): Service | undefined {
    return this.lanes.get(`${build}#${lane}`)?.service
  }

  private lane(build: string, lane: string, provider: Provider): Service {
    let a = this.get(build, lane)
    // a lane made for another provider is replaced
    if (!a || a.state.provider !== provider) {
      a?.close()
      // agent:msg -> variant:msg and so on, tagged with the build and lane
      const emit: AgentDeps['emit'] = (ch, data) => {
        const entry = this.lanes.get(`${build}#${lane}`)
        if (ch === 'agent:state' && entry?.parked) {
          if ((data as AgentState).status === 'off') return
          entry.parked = undefined // working again
        }
        this.broadcast(ch.replace('agent:', 'variant:'), { build, lane, data })
      }
      a = this.make(build, lane, provider, emit)
      this.lanes.set(`${build}#${lane}`, { build, lane, service: a })
    }
    return a
  }

  private running(build?: string): string[] {
    return [...this.lanes.values()]
      .filter(
        ({ build: b, service: { state } }) =>
          (!build || b === build) && (state.status === 'running' || state.status === 'starting')
      )
      .map(({ lane }) => lane)
  }

  busy(build?: string): boolean {
    return this.running(build).length > 0
  }

  private async submit(entry: LaneEntry, m: AgentSend): Promise<void> {
    const before = entry.stopped
    entry.sent = m
    entry.stopped = undefined
    try {
      await entry.service.send(m)
    } catch (e) {
      if (entry.stopped) return // the user stopped it while it started
      entry.stopped = before
      throw e
    }
  }

  /** Forks `from` (the main panel's session) per lane, or starts fresh, and sends each lane its prompt. */
  async start(v: VariantStart): Promise<void> {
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
    this.parkOthers(v.build)
    for (const { lane, text } of v.lanes) {
      const s = this.lane(v.build, lane, provider)
      const entry = this.lanes.get(`${v.build}#${lane}`)!
      entry.parked = undefined
      entry.stopped = undefined
      s.close()
      // the lane forks for itself: a Codex fork stays write-locked in the app-server that made it
      const resume = v.from ? await s.fork(v.from, `${v.build}#${lane}`) : null
      await this.submit(entry, {
        provider,
        build: v.build,
        text,
        resume: resume ? { provider, id: resume } : null,
        model: v.model,
        effort: v.effort,
        speed: v.speed,
        title: `${v.build} · variant ${lane}`,
        mode: v.mode === 'plan' ? 'default' : v.mode
      })
    }
  }

  async send(build: string, lane: string, text: string): Promise<void> {
    const entry = this.lanes.get(`${build}#${lane}`)
    const live = entry?.parked ?? entry?.service.state
    const state = live?.build ? live : entry?.stopped
    if (!entry || !state?.build) throw new Error(`no variant ${lane}`)
    const running = this.running(build)
    if (!running.includes(lane) && running.length >= this.cap())
      throw new Error(`at most ${this.cap()} variants of a build at once (Settings)`)
    this.parkOthers(build)
    const { provider, sessionId, model, effort, speed, mode } = state
    await this.submit(entry, {
      provider,
      build,
      text,
      resume: sessionId ? { provider, id: sessionId } : null,
      model,
      effort,
      speed,
      mode
    })
  }

  /** Closes the idle sessions of these builds; each lane keeps its state and resumes on the next message. */
  park(of: (build: string, service: Service) => boolean): void {
    for (const l of this.lanes.values()) {
      if (l.service.state.status !== 'idle' || !of(l.build, l.service)) continue
      l.parked = l.service.state
      l.service.close()
    }
  }

  /** Frees the other builds' idle processes, except where background work still runs: closing ends it. */
  private parkOthers(build: string): void {
    this.park((other, service) => other !== build && !service.backgroundWork)
  }

  async interrupt(build: string, lane: string): Promise<void> {
    const entry = this.lanes.get(`${build}#${lane}`)
    if (!entry) return
    const { state } = entry.service
    if (entry.sent) {
      // a session that is still starting does not report all of this yet
      const { model, effort, speed = null, mode = 'default', resume } = entry.sent
      const sessionId = state.sessionId ?? resume?.id ?? null
      entry.stopped = { ...state, build, sessionId, model, effort, speed, mode }
    }
    await entry.service.interrupt()
  }

  /** Ends the live queries of one build's lanes, or of every lane (the sessions stay resumable). */
  closeAll(build?: string): void {
    for (const l of this.lanes.values()) {
      if (build && l.build !== build) continue
      l.parked = undefined
      l.stopped = undefined
      l.service.close()
    }
  }

  reset(): void {
    this.closeAll()
    this.lanes.clear()
  }

  state(): LaneEvent<AgentState>[] {
    return [...this.lanes.values()].map(({ build, lane, service, parked }) => ({
      build,
      lane,
      data: parked ?? service.state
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
