// Block icons: native Hytale item icons served by `hypack://icon/<path>`, and icons a worker draws for custom
// states, rotations and blocks without a native icon.
import { useEffect, useSyncExternalStore } from 'react'
import { isEmptyBlockName, parseCellState } from '@shared/hytale-edits'
import { splitStateBlockId } from '@shared/hytale-math'
import {
  acquireResources,
  loadResources,
  releaseResources
} from '@/entities/viewer/lib/render/resources'
import type { IconBatch, IconPack } from './icons.worker'

const IDLE_MS = 30_000

/** The `hypack://icon/` URL of a block in its default state and orientation, or null when it has to be drawn.
 *  `file` is the block's own icon path, when the catalog names one. */
export function nativeIconUrl(state: string, file?: string | null): string | null {
  const { name, rot } = parseCellState(state)
  if (isEmptyBlockName(name)) return null
  if (rot || splitStateBlockId(name).stateName !== null) return null
  return file
    ? `hypack://icon/${encodeURI(file.replace(/^\/+/, ''))}`
    : `hypack://icon/${encodeURIComponent(name)}.png`
}

/** Draws one pack's icons in a worker, from the pack the 3D view has already parsed. */
export class Painter {
  private urls = new Map<string, string>()
  private asked = new Set<string>() // not drawn yet
  private missing = new Set<string>() // native icons that failed to load
  private listeners = new Set<() => void>()
  private worker: Worker | null = null
  private idle: ReturnType<typeof setTimeout> | undefined
  private users = 0

  constructor(private pack: string) {}

  retain(): void {
    this.users++
    if (this.asked.size) this.start()
  }
  /** With no picker left, stop drawing; the drawn icons stay. */
  release(): void {
    if (!--this.users) this.stop()
  }
  /** The native icon, or the drawn one without it; asks for it when it isn't drawn yet. */
  icon(state: string, file?: string | null): string | undefined {
    const native = nativeIconUrl(state, file)
    return native && !this.missing.has(native) ? native : this.get(state)
  }
  /** An icon's image failed to load: a missing native icon is drawn instead. */
  failed(url: string): void {
    if (!url.startsWith('hypack://icon/') || this.missing.has(url)) return
    this.missing.add(url)
    this.listeners.forEach((cb) => cb())
  }
  /** Asks for the drawn icon when there is none yet. */
  get(state: string): string | undefined {
    const url = this.urls.get(state)
    if (url === undefined && !this.asked.has(state)) {
      this.asked.add(state)
      if (this.worker) {
        clearTimeout(this.idle)
        this.worker.postMessage(state)
      } else if (this.users) this.start()
    }
    return url
  }
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  private start(): void {
    if (this.worker) return
    const worker = new Worker(new URL('./icons.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    const fail = (e: unknown): void => {
      console.warn('block icons', e)
      if (this.worker === worker) this.stop()
    }
    worker.onmessage = ({ data }: MessageEvent<IconBatch>) => this.drawn(data)
    worker.onerror = (e) => fail(e.message)
    for (const state of this.asked) worker.postMessage(state)
    const key = `pack:${this.pack}`
    acquireResources(key, async () => {
      const r = await fetch(this.pack)
      if (!r.ok) throw new Error(`Hytale assets: ${r.status}`)
      return loadResources(await r.arrayBuffer())
    })
      .then((res) => {
        const { data, width, height } = res.texture.image as IconPack['atlas']
        const pack: IconPack = {
          resources: res.toWorkerResources!(),
          atlas: { data, width, height }
        }
        if (this.worker === worker) worker.postMessage(pack)
        releaseResources(key)
      })
      .catch(fail)
  }
  private stop(): void {
    clearTimeout(this.idle)
    this.worker?.terminate()
    this.worker = null
  }
  private drawn(batch: IconBatch): void {
    for (const [state, url] of batch) {
      this.asked.delete(state)
      this.urls.set(state, url)
    }
    this.listeners.forEach((cb) => cb())
    clearTimeout(this.idle)
    if (!this.asked.size) this.idle = setTimeout(() => this.stop(), IDLE_MS)
  }
}

const painters = new Map<string, Painter>()
const never = (): (() => void) => () => {}

/** Keeps the icons of the Hytale pack at `pack` (a hypack:// URL) being drawn while the caller is `open`.
 *  Opening it again retries the icons that could not be drawn. */
export function useBlockIcons(pack: string | null | undefined, open: boolean): Painter | undefined {
  let painter = pack ? painters.get(pack) : undefined
  if (pack && !painter) painters.set(pack, (painter = new Painter(pack)))
  useEffect(() => {
    if (!painter || !open) return
    painter.retain()
    return () => painter.release()
  }, [painter, open])
  return painter
}

/** One icon's URL: undefined while it is being drawn or without `icons`, '' for a block that draws nothing.
 *  `file` is the block's own icon path, when the catalog names one.
 *  Only the caller re-renders when the icon arrives, so use it in the component that shows the image. */
export function useBlockIcon(
  icons: Painter | undefined,
  state = '',
  file?: string | null
): string | undefined {
  return useSyncExternalStore(icons?.subscribe ?? never, () =>
    state ? icons?.icon(state, file) : undefined
  )
}
