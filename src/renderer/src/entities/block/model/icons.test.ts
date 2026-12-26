import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Painter } from './icons'
import type { IconBatch } from './icons.worker'
import { acquireResources } from '@/entities/viewer/lib/render/resources'

const atlas = { data: new Uint8Array(4), width: 1, height: 1 }
const parsed = { texture: { image: atlas }, toWorkerResources: () => 'snapshot' }
vi.mock('@/entities/viewer/lib/render/resources', async (original) => ({
  ...(await original<object>()),
  acquireResources: vi.fn(async () => parsed),
  releaseResources: vi.fn()
}))

class FakeWorker {
  static all: FakeWorker[] = []
  onmessage: ((e: { data: IconBatch }) => void) | null = null
  onerror: ((e: { message: string }) => void) | null = null
  sent: unknown[] = []
  terminate = vi.fn()
  constructor() {
    FakeWorker.all.push(this)
  }
  postMessage(m: unknown): void {
    this.sent.push(m)
  }
}

const png = 'data:image/png;base64,eA=='

beforeEach(() => {
  vi.useFakeTimers()
  FakeWorker.all = []
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('block icon painter', () => {
  it('asks a worker once for each state and hands out the drawn icons', () => {
    const p = new Painter('hypack://pack/a.zip')
    p.get('Rock_Stone') // asked while rendering, before the picker is mounted
    expect(FakeWorker.all).toHaveLength(0)
    p.retain()
    p.get('Rock_Stone')
    p.get('Empty_Shape')
    const [w] = FakeWorker.all
    expect(w.sent).toEqual(['Rock_Stone', 'Empty_Shape'])

    const changed = vi.fn()
    p.subscribe(changed)
    w.onmessage!({
      data: [
        ['Rock_Stone', png],
        ['Empty_Shape', '']
      ]
    })
    expect(changed).toHaveBeenCalledOnce()
    expect(p.get('Rock_Stone')).toBe(png)
    expect(p.get('Empty_Shape')).toBe('')
    expect(w.sent).toHaveLength(2)
  })

  it('shows the native icon of a default block and draws it only when that is missing', () => {
    const p = new Painter('hypack://pack/a.zip')
    p.retain()
    const native = 'hypack://icon/Icons/ItemsGenerated/Stone.png'
    expect(p.icon('Rock_Stone', 'Icons/ItemsGenerated/Stone.png')).toBe(native)
    expect(p.icon('Rock_Stone')).toBe('hypack://icon/Rock_Stone.png')
    expect(FakeWorker.all).toHaveLength(0)

    const changed = vi.fn()
    p.subscribe(changed)
    p.failed(native)
    p.failed(native)
    expect(changed).toHaveBeenCalledOnce()
    expect(p.icon('Rock_Stone', 'Icons/ItemsGenerated/Stone.png')).toBeUndefined()
    expect(p.icon('Rock_Stone@r=1')).toBeUndefined() // rotated: always drawn
    expect(p.icon('*Door_State_Definitions_Open')).toBeUndefined() // so is a state
    expect(FakeWorker.all[0].sent).toEqual([
      'Rock_Stone',
      'Rock_Stone@r=1',
      '*Door_State_Definitions_Open'
    ])
  })

  it('ends the idle worker and starts another for a new state', () => {
    const p = new Painter('hypack://pack/a.zip')
    p.retain()
    p.get('Rock_Stone')
    FakeWorker.all[0].onmessage!({ data: [['Rock_Stone', png]] })
    vi.runAllTimers()
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.get('Soil_Dirt')
    expect(FakeWorker.all[1].sent).toEqual(['Soil_Dirt'])
  })

  it('stops with the last picker and asks again for what was not drawn', () => {
    const p = new Painter('hypack://pack/a.zip')
    p.retain()
    p.get('Rock_Stone')
    p.release()
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.retain()
    expect(FakeWorker.all[1].sent).toEqual(['Rock_Stone'])
  })

  it('draws from the pack the 3D view has parsed', async () => {
    const p = new Painter('hypack://pack/a.zip')
    p.retain()
    p.get('Rock_Stone@r=1')
    await vi.advanceTimersByTimeAsync(0)
    expect(acquireResources).toHaveBeenLastCalledWith(
      'pack:hypack://pack/a.zip',
      expect.any(Function)
    )
    expect(FakeWorker.all[0].sent).toEqual(['Rock_Stone@r=1', { resources: 'snapshot', atlas }])
  })

  it('retries after a failed load when the picker is opened again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const p = new Painter('hypack://pack/a.zip')
    vi.mocked(acquireResources).mockRejectedValueOnce(new Error('unreadable pack'))
    p.retain()
    p.get('Rock_Stone')
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.release()
    p.retain()
    FakeWorker.all[1].onerror!({ message: 'no WebGL' })
    expect(FakeWorker.all[1].terminate).toHaveBeenCalled()
    p.release()
    p.retain()
    expect(FakeWorker.all[2].sent).toEqual(['Rock_Stone'])
    warn.mockRestore()
  })

  it('reports a setup error in the worker to the page', async () => {
    const self = { postMessage: vi.fn(), onmessage: (e: unknown): unknown => e }
    vi.stubGlobal('self', self)
    await import('./icons.worker')
    // no OffscreenCanvas here; a rejected promise would never reach `worker.onerror`
    const resources = { sprites: [], sideMaskKeys: [], parsedModels: {} }
    expect(() => self.onmessage({ data: { resources, atlas } })).toThrow('OffscreenCanvas')
  })
})
