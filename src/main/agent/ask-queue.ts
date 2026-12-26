import type { PermissionAsk, Permit } from '@shared/api'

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

export const targetInstruction = (build: string, version?: string): string =>
  `\nThis conversation belongs to builds/${build}. Agents may be working on other builds in this workspace right now, and the user may have another one open: work only on builds/${build} unless the user names another build, whatever status says is open. Never run Git commands that touch the whole workspace (stash, reset, checkout, clean, add -A); limit them to builds/${build}.\n` +
  `Your replies show Markdown images. Put renders in the reply, next to the words about them: ![Roof from the southeast](builds/${build}/out/<run>/iso_se.png), path from the workspace root, a short caption in the brackets. Use the single view files. Pictures on consecutive lines form one group, best view first. To compare options, give each option a heading and its own pictures, with the option's name in every caption. Never show the user sheet.png or views tiled into one image (render.compare): those are for your own checks. Keep show_sheet for renders the user needs before your reply, and do not repeat those in the reply.\n` +
  (version
    ? `This build targets Hytale (${version} patchline). Use its block catalog, rotations and prefab formats.\n`
    : '')
