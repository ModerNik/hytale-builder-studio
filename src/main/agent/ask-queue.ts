import {
  CAPABILITIES,
  type AgentCapabilities,
  type AgentState,
  type PermissionAsk,
  type Permit,
  type Provider
} from '@shared/api'

export class AskQueue {
  private asks = new Map<string, { ask: PermissionAsk; done: (p: Permit) => void }>()

  constructor(private emit: (payload: PermissionAsk | { done: string }) => void) {}

  ask(ask: PermissionAsk, signal: AbortSignal): Promise<Permit> {
    if (signal.aborted) return Promise.resolve({ id: ask.id, decision: 'deny' })
    return new Promise<Permit>((resolve) => {
      const abort = (): void => done({ id: ask.id, decision: 'deny' })
      const done = (p: Permit): void => {
        if (!this.asks.delete(ask.id)) return
        signal.removeEventListener('abort', abort)
        this.emit({ done: ask.id })
        resolve(p)
      }
      this.asks.set(ask.id, { ask, done })
      signal.addEventListener('abort', abort, { once: true })
      this.emit(ask)
    })
  }

  pending(): PermissionAsk[] {
    return [...this.asks.values()].map((a) => a.ask)
  }

  permit(p: Permit): void {
    this.asks.get(p.id)?.done(p)
  }

  denyAll(): void {
    for (const [id, { done }] of [...this.asks]) done({ id, decision: 'deny' })
  }
}

export function offState(
  provider: Provider,
  capabilities: AgentCapabilities = CAPABILITIES[provider]
): AgentState {
  return {
    provider,
    capabilities,
    build: null,
    sessionId: null,
    status: 'off',
    mode: 'default',
    model: null,
    effort: null,
    context: null,
    cost: capabilities.cost ? 0 : null,
    usage: null,
    auth: null,
    error: null
  }
}

export const targetInstruction = (version?: string): string =>
  version
    ? `\nThis build targets Hytale (${version} patchline). Use its block catalog, rotations and prefab formats.\n`
    : ''
