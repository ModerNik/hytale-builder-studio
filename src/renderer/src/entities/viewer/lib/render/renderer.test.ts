import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { CameraManager, PrefabObject, Renderer, computeClipPlanes } from './renderer'
import { createVolume, setBlock, type HytaleVolume } from './prefab'
import { createAbortError, type ParsePrefabOptions, type PrefabParser } from './prefab-worker'
import { LIQUID, OPAQUE } from './resources'

function makeTinyVolume(block: string): HytaleVolume {
  const v = createVolume([2, 2, 2], [0, 0, 0], [0, 0, 0])
  setBlock(v, 0, 0, 0, block)
  return v
}

function makeHeadlessRenderer(parser: PrefabParser): {
  renderer: Renderer
  invalidate: ReturnType<typeof vi.fn<() => void>>
} {
  const renderer = Object.create(Renderer.prototype) as Renderer & Record<string, unknown>
  const invalidate = vi.fn<() => void>()
  Object.assign(renderer, {
    scene: new THREE.Scene(),
    cameras: { setBounds: vi.fn(), dispose: vi.fn() },
    resources: null,
    colors: null,
    objects: new Map<string, PrefabObject>(),
    activeLoads: new Map<string, AbortController>(),
    parser,
    disposed: false,
    invalidate
  })
  return { renderer, invalidate }
}

function fakeDom(): HTMLElement {
  const noop = (): void => {}
  const doc = { addEventListener: noop, removeEventListener: noop }
  return {
    style: {},
    clientWidth: 1280,
    clientHeight: 960,
    ownerDocument: doc,
    addEventListener: noop,
    removeEventListener: noop,
    setPointerCapture: noop,
    releasePointerCapture: noop,
    getRootNode: () => doc
  } as unknown as HTMLElement
}

describe('computeClipPlanes', () => {
  it('keeps depth precision tight and never clips builds of any size when zoomed out', () => {
    for (const [radius, dist] of [
      [10, 40],
      [150, 500],
      [400, 1500],
      [2000, 8000]
    ]) {
      const { near, far } = computeClipPlanes('perspective', dist, dist, radius)
      expect(near).toBeGreaterThan(0.05)
      expect(near).toBeLessThan(dist - radius)
      expect(far).toBeGreaterThan(dist + radius)
      expect(far / near).toBeLessThan(500)
    }
  })

  it('shrinks near cleanly for close-up interior inspection', () => {
    const { near, far } = computeClipPlanes('perspective', 40, 8, 200)
    expect(near).toBeLessThanOrEqual(0.1)
    expect(near).toBeGreaterThanOrEqual(0.05)
    expect(far).toBeGreaterThan(200)
  })

  it('keeps isometric near positive for SSAO and expands far for huge builds', () => {
    const { near, far } = computeClipPlanes('isometric', 1500, 1500, 600)
    expect(near).toBeGreaterThan(0)
    expect(far).toBeGreaterThan(1500 + 600)
  })
})

describe('CameraManager', () => {
  it('keeps all corners of a huge build inside the frustum and clip planes when framing', () => {
    const cm = new CameraManager(fakeDom())
    const box = new THREE.Box3(new THREE.Vector3(-250, 0, -250), new THREE.Vector3(250, 120, 250))
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(
      (i) =>
        new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z
        )
    )
    for (const projection of ['isometric', 'perspective'] as const) {
      cm.setAspect(4 / 3)
      cm.frame(box, new THREE.Vector3(1, 0.7, 1), projection)
      cm.active.updateMatrixWorld(true)
      for (const c of corners) {
        const ndc = c.clone().project(cm.active)
        expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1)
        expect(ndc.z).toBeGreaterThanOrEqual(-1)
        expect(ndc.z).toBeLessThanOrEqual(1)
      }
    }
    cm.dispose()
  })

  it('pulls the orthographic camera outside the build bounds when switching from a close perspective view', () => {
    const cm = new CameraManager(fakeDom())
    const box = new THREE.Box3(new THREE.Vector3(-200, 0, -200), new THREE.Vector3(200, 100, 200))
    const center = box.getCenter(new THREE.Vector3())
    const radius = box.getSize(new THREE.Vector3()).length() / 2
    cm.setBounds(box)
    cm.lookAt(new THREE.Vector3(10, 20, 10), center)
    cm.setProjection('isometric')
    expect(cm.ortho.position.distanceTo(center)).toBeGreaterThanOrEqual(radius * 2.49)
    expect(cm.ortho.far).toBeGreaterThan(cm.ortho.position.distanceTo(center) + radius)
    cm.dispose()
  })
})

describe('PrefabObject', () => {
  it('keeps liquid meshes castShadow=false when toggling maskOnly', () => {
    const obj = new PrefabObject('test', createVolume([1, 1, 1]), null)
    const solidMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), obj.materials[OPAQUE])
    const liquidMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), obj.materials[LIQUID])
    obj.group.add(solidMesh, liquidMesh)

    obj.maskOnly = false
    expect(solidMesh.castShadow).toBe(true)
    expect(liquidMesh.castShadow).toBe(false)

    obj.maskOnly = true
    expect(solidMesh.castShadow).toBe(false)
    expect(liquidMesh.castShadow).toBe(false)

    obj.maskOnly = false
    expect(solidMesh.castShadow).toBe(true)
    expect(liquidMesh.castShadow).toBe(false)

    obj.dispose()
  })
})

describe('Renderer.loadPrefab cancellation & stale guards', () => {
  it('supersedes an earlier in-flight load for the same id and keeps stale results out of the scene', async () => {
    const deferred: Array<{
      signal?: AbortSignal
      resolve: (v: HytaleVolume) => void
      reject: (err: Error) => void
    }> = []

    const parser: PrefabParser = {
      parse: (_buf, opts?: ParsePrefabOptions) =>
        new Promise<HytaleVolume>((resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(createAbortError()), { once: true })
          deferred.push({ signal: opts?.signal, resolve, reject })
        }),
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    const pOld = renderer.loadPrefab('build-1', new ArrayBuffer(8))
    const pNew = renderer.loadPrefab('build-1', new ArrayBuffer(8))

    expect(deferred[0].signal?.aborted).toBe(true)
    expect(deferred[1].signal?.aborted).toBe(false)

    deferred[1].resolve(makeTinyVolume('Rock_Stone_Brick'))
    const [oldObj, newObj] = await Promise.all([pOld, pNew])

    expect(oldObj).toBeNull()
    expect(newObj).not.toBeNull()
    expect(renderer.getPrefab('build-1')?.blockAt(0, 0, 0)).toBe('Rock_Stone_Brick')
    expect(renderer.getAllPrefabs()).toHaveLength(1)
  })

  it('cancels in-flight loads on removePrefab so late results never mount', async () => {
    let signalRef: AbortSignal | undefined
    let resolveParse: ((v: HytaleVolume) => void) | null = null
    const parser: PrefabParser = {
      parse: (_buf, opts?: ParsePrefabOptions) =>
        new Promise<HytaleVolume>((resolve) => {
          signalRef = opts?.signal
          resolveParse = resolve
        }),
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    const pending = renderer.loadPrefab('overlay-1', new ArrayBuffer(4))
    renderer.removePrefab('overlay-1')
    expect(signalRef?.aborted).toBe(true)

    resolveParse!(makeTinyVolume('Wood_Oak_Planks'))
    expect(await pending).toBeNull()
    expect(renderer.getPrefab('overlay-1')).toBeUndefined()
    expect(renderer.scene.children).toHaveLength(0)
  })

  it('propagates malformed-file parse errors while returning null on external AbortSignal', async () => {
    const parser: PrefabParser = {
      parse: (_buf, opts?: ParsePrefabOptions) => {
        if (opts?.signal?.aborted) return Promise.reject(createAbortError())
        return Promise.reject(new Error('Truncated LPF header'))
      },
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    await expect(renderer.loadPrefab('bad', new ArrayBuffer(4))).rejects.toThrow(
      /Truncated LPF header/
    )

    const ac = new AbortController()
    ac.abort()
    expect(
      await renderer.loadPrefab('aborted', new ArrayBuffer(4), { signal: ac.signal })
    ).toBeNull()
  })
})
