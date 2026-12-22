// Block icons: native Hytale item icons served immediately via `hypack://icon/<path>`,
// falling back to offscreen `hy-renderer` WebGL snapshots for custom states, non-zero rotations,
// or blocks whose native icon is unavailable.
import { useEffect, useSyncExternalStore } from 'react'
import type { BlockInfo } from '@shared/api'
import { parseCellState } from '@shared/hytale-edits'
import { splitStateBlockId } from '@shared/hytale-math'
import {
  THREE,
  EMPTY_BLOCK,
  acquireResources,
  loadResources,
  releaseResources,
  type HytaleResources
} from '@/entities/viewer/lib/render'
import { BUCKETS, HytaleMesher, disposeChunkGeometry } from '@/entities/viewer/lib/render/mesher'
import { CUTOUT, OPAQUE } from '@/entities/viewer/lib/render/resources'

const SIZE = 64 // pixels; tiles show them at 36 to 48
const STRIDE = 11 // the mesher's vertex layout: position, normal, uv, color
const BUDGET = 8 // milliseconds of drawing per frame
const IDLE_MS = 10_000 // the drawing context is freed this long after the last icon
// the game shades faces by direction: top, bottom, north and south, east and west
const shade = (ny: number, nz: number): number =>
  ny > 0.5 ? 1 : ny < -0.5 ? 0.5 : Math.abs(nz) > 0.5 ? 0.8 : 0.6

let gl: THREE.WebGLRenderer | null = null
let idle: ReturnType<typeof setTimeout> | undefined
function releaseSoon(): void {
  clearTimeout(idle)
  idle = setTimeout(() => {
    gl?.dispose()
    gl?.forceContextLoss()
    gl = null
  }, IDLE_MS)
}
const scene = new THREE.Scene()
// inventory angle: 30° down from the south-east
const camera = new THREE.OrthographicCamera(-0.85, 0.85, 0.85, -0.85, 0.1, 10)
camera.position.set(Math.SQRT1_2 * Math.cos(Math.PI / 6), 0.5, Math.SQRT1_2 * Math.cos(Math.PI / 6))
camera.position.multiplyScalar(4)
camera.lookAt(0, 0, 0)

/** Build a `hypack://icon/...` URL for a default-orientation base block, or null if it needs WebGL rendering. */
export function nativeIconUrl(
  encodedState: string,
  byId?: ReadonlyMap<string, BlockInfo>
): string | null {
  const cell = parseCellState(encodedState)
  if (!cell.name || cell.name === EMPTY_BLOCK) return null
  // Custom rotations or synthesized states render in WebGL so the user sees the real orientation/state.
  if (cell.rot || splitStateBlockId(cell.name).stateName !== null) return null
  const info = byId?.get(cell.name)
  if (info?.icon) {
    const clean = info.icon.replace(/^\/+/, '')
    return `hypack://icon/${encodeURI(clean)}`
  }
  return `hypack://icon/${encodeURIComponent(cell.name)}.png`
}

/** Track native `hypack://icon/` URLs that returned 404 so tiles fall back to WebGL snapshots immediately. */
const failedNativeIcons = new Set<string>()
const failedListeners = new Set<() => void>()
let failedVersion = 0

export function reportFailedIcon(url: string): void {
  if (!url.startsWith('hypack://icon/') || failedNativeIcons.has(url)) return
  failedNativeIcons.add(url)
  failedVersion++
  failedListeners.forEach((cb) => cb())
}

const subscribeFailed = (cb: () => void): (() => void) => {
  failedListeners.add(cb)
  return () => failedListeners.delete(cb)
}

/** Draw one icon as a PNG data URL; '' for a block that draws nothing. */
function draw(res: HytaleResources, materials: THREE.Material[], encodedState: string): string {
  clearTimeout(idle)
  const cell = parseCellState(encodedState)
  if (!cell.name || cell.name === EMPTY_BLOCK) return ''
  gl ??= new THREE.WebGLRenderer({ alpha: true, antialias: true })
  gl.setSize(SIZE, SIZE, false)
  gl.outputColorSpace = THREE.LinearSRGBColorSpace
  gl.setClearColor(0x000000, 0)
  const group = new THREE.Group()
  new HytaleMesher(
    {
      min: [0, 0, 0],
      size: [1, 1, 1],
      anchor: [0, 0, 0],
      palette: [EMPTY_BLOCK, cell.name],
      blocks: Uint16Array.of(1),
      rotations: Uint8Array.of((cell.rot ?? 0) & 63),
      fillers: Uint16Array.of(0)
    },
    res,
    null
  ).rebuild(group, materials, [[0, 0, 0]])
  if (!group.children.length) return ''
  for (const m of group.children as THREE.Mesh[]) {
    const d = (m.geometry.getAttribute('color') as THREE.InterleavedBufferAttribute).data
      .array as Float32Array
    for (let i = 0; i < d.length; i += STRIDE) {
      const k = shade(d[i + 4], d[i + 5])
      d[i + 8] *= k
      d[i + 9] *= k
      d[i + 10] *= k
    }
  }
  scene.add(group)
  gl.render(scene, camera)
  scene.remove(group)
  for (const m of group.children as THREE.Mesh[]) disposeChunkGeometry(m.geometry)
  return gl.domElement.toDataURL('image/png')
}

class Painter {
  private urls = new Map<string, string>()
  private queue = new Set<string>()
  private listeners = new Set<() => void>()
  private res: HytaleResources | null = null
  private materials: THREE.Material[] = []
  private frame: number | null = null
  private users = 0
  /** The lookup hooks hand out: a new function after each drawn batch, so memoized callers ask again. */
  lookup = (state: string): string | undefined => this.get(state)

  attach(res: HytaleResources): void {
    if (this.res === res) return
    this.res = res
    this.materials = BUCKETS.map(
      (k) =>
        new THREE.MeshBasicMaterial({
          map: res.texture,
          vertexColors: true,
          alphaTest: k === CUTOUT ? 0.5 : k === OPAQUE ? 0 : 0.01,
          transparent: k !== OPAQUE && k !== CUTOUT
        })
    )
    this.schedule()
  }
  retain(): void {
    this.users++
  }
  /** With no picker left, let the pack go; the drawn icons stay. */
  release(): void {
    if (--this.users) return
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    this.res = null
    this.materials.forEach((m) => m.dispose())
    this.materials = []
    releaseSoon()
  }
  /** The state's icon: a URL, '' when it draws nothing, undefined until drawn. */
  get(state: string): string | undefined {
    const url = this.urls.get(state)
    if (url === undefined && !this.queue.has(state)) {
      this.queue.add(state)
      this.schedule()
    }
    return url
  }
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  private schedule(): void {
    if (this.frame !== null || !this.res || !this.queue.size) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      const start = performance.now()
      for (const state of this.queue) {
        if (performance.now() - start > BUDGET) break
        this.queue.delete(state)
        let url = ''
        try {
          url = draw(this.res!, this.materials, state)
        } catch (e) {
          console.warn(`block icon: ${state}`, e)
        }
        this.urls.set(state, url)
      }
      this.notify()
      this.schedule()
    })
  }
  private notify(): void {
    this.lookup = (state) => this.get(state)
    this.listeners.forEach((cb) => cb())
    if (!this.queue.size) releaseSoon()
  }
}

const painters = new Map<string, Painter>()
const NONE = { subscribe: () => () => {}, lookup: (): undefined => undefined }

/** A lookup of block icons: instant native `hypack://icon/` for default base blocks, falling back to
 *  offscreen `hy-renderer` WebGL snapshots for rotated/state variants or missing icons. */
export function useBlockIcons(
  pack: string | null | undefined,
  byId?: ReadonlyMap<string, BlockInfo>
): (state: string) => string | undefined {
  let painter = pack ? painters.get(pack) : undefined
  if (pack && !painter) painters.set(pack, (painter = new Painter()))
  useEffect(() => {
    if (!pack || !painter) return
    const key = `pack:${pack}`
    let live = true
    painter.retain()
    acquireResources(key, async () => {
      const res = await fetch(pack)
      if (!res.ok) throw new Error(`Hytale assets: ${res.status}`)
      return loadResources(await res.arrayBuffer())
    }).then(
      (res) => live && painter.attach(res),
      () => {}
    )
    return () => {
      live = false
      releaseResources(key)
      painter.release()
    }
  }, [pack, painter])

  const p = painter ?? NONE
  const webglLookup = useSyncExternalStore(p.subscribe, () => p.lookup)
  const failedVer = useSyncExternalStore(subscribeFailed, () => failedVersion)

  return (state: string): string | undefined => {
    void failedVer
    if (pack) {
      const native = nativeIconUrl(state, byId)
      if (native && !failedNativeIcons.has(native)) return native
    }
    return webglLookup(state)
  }
}
