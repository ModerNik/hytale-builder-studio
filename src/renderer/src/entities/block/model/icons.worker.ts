import * as THREE from 'three'
import { EMPTY_BLOCK, isEmptyBlockName, parseCellState } from '@shared/hytale-edits'
import { BUCKETS, HytaleMesher, disposeChunkGeometry } from '@/entities/viewer/lib/render/mesher'
import {
  CUTOUT,
  OPAQUE,
  atlasTexture,
  createWorkerResources,
  type HytaleResources,
  type SerializedHytaleResources
} from '@/entities/viewer/lib/render/resources'

/** The parsed Hytale render pack and its atlas pixels. */
export interface IconPack {
  resources: SerializedHytaleResources
  atlas: { data: Uint8Array; width: number; height: number }
}
/** The pack once, and encoded cell states to draw, in any order. */
export type IconRequest = IconPack | string
/** Drawn icons as PNG data URLs; '' for a block that draws nothing. */
export type IconBatch = [state: string, url: string][]

const SIZE = 64
const STRIDE = 11 // the mesher's vertex layout: position, normal, uv, color
const BATCH_MS = 16 // about a frame's worth of icons per message
// the game shades faces by direction: top, bottom, north and south, east and west
const shade = (ny: number, nz: number): number =>
  ny > 0.5 ? 1 : ny < -0.5 ? 0.5 : Math.abs(nz) > 0.5 ? 0.8 : 0.6

const scene = new THREE.Scene()
// inventory angle: 30° down from the south-east
const camera = new THREE.OrthographicCamera(-0.85, 0.85, 0.85, -0.85, 0.1, 10)
camera.position.set(Math.SQRT1_2 * Math.cos(Math.PI / 6), 0.5, Math.SQRT1_2 * Math.cos(Math.PI / 6))
camera.position.multiplyScalar(4)
camera.lookAt(0, 0, 0)

function painter({ resources, atlas }: IconPack): (state: string) => Promise<string> {
  const res: HytaleResources = {
    ...createWorkerResources(resources),
    texture: atlasTexture(atlas.data, atlas.width, atlas.height),
    dispose: () => {}
  }
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  const gl = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  gl.outputColorSpace = THREE.LinearSRGBColorSpace // the viewer's look: raw texels times the shade
  gl.setClearColor(0x000000, 0)
  const materials = BUCKETS.map(
    (k) =>
      new THREE.MeshBasicMaterial({
        map: res.texture,
        vertexColors: true,
        alphaTest: k === CUTOUT ? 0.5 : k === OPAQUE ? 0 : 0.01,
        transparent: k !== OPAQUE && k !== CUTOUT
      })
  )
  return async (state) => {
    const cell = parseCellState(state)
    if (isEmptyBlockName(cell.name)) return ''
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
    if (!group.children.length) return '' // nothing to draw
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
    // called in the same task as the render, so the drawing buffer needs no preserving
    return new FileReaderSync().readAsDataURL(await canvas.convertToBlob())
  }
}

// the web tsconfig has the DOM types, not the worker ones
declare const FileReaderSync: new () => { readAsDataURL(blob: Blob): string }

const post = self.postMessage as (batch: IconBatch) => void
const queue = new Set<string>()
let paint: ReturnType<typeof painter> | null = null
let running = false

async function run(): Promise<void> {
  if (running || !paint) return
  running = true
  let batch: IconBatch = []
  let sent = performance.now()
  for (const state of queue) {
    queue.delete(state)
    let url = ''
    try {
      url = await paint(state)
    } catch (e) {
      console.warn(`block icon: ${state}`, e)
    }
    batch.push([state, url])
    if (queue.size && performance.now() - sent < BATCH_MS) continue
    post(batch)
    batch = []
    sent = performance.now()
  }
  running = false
}

// not async: an error in the setup has to reach the page's `worker.onerror`, which a rejection doesn't
self.onmessage = ({ data }: MessageEvent<IconRequest>) => {
  if (typeof data === 'string') queue.add(data)
  else paint = painter(data)
  void run()
}
