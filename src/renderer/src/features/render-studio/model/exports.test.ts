import { beforeEach, describe, expect, it } from 'vitest'
import {
  cancelRenderExport,
  failRenderExport,
  finishRenderExport,
  startRenderExport,
  updateRenderExport,
  useRenderExports
} from './exports'

describe('useRenderExports', () => {
  beforeEach(() => {
    useRenderExports.setState({ exports: [] })
  })

  it('tracks concurrent render exports, progress updates, completion, and failure', () => {
    const a = startRenderExport({
      build: 'harbor',
      versionPath: 'out/v1.prefab.json',
      kind: 'batch',
      label: 'Batch export (3 images)',
      total: 3,
      cancelable: true
    })
    const b = startRenderExport({
      build: 'citadel',
      versionPath: 'out/v2.prefab.json',
      kind: 'image',
      label: 'Export render image'
    })

    updateRenderExport(a.id, { completed: 2, stage: 'Encoding 2/3…' })
    finishRenderExport(b.id, { outputPath: '/tmp/citadel.png' })
    failRenderExport(a.id, 'Disk full')

    const items = useRenderExports.getState().exports
    expect(items).toHaveLength(2)
    const itemA = items.find((x) => x.id === a.id)!
    const itemB = items.find((x) => x.id === b.id)!
    expect(itemB.state).toBe('done')
    expect(itemB.outputPath).toBe('/tmp/citadel.png')
    expect(itemA.state).toBe('failed')
    expect(itemA.error).toBe('Disk full')
  })

  it('aborts the signal on cancellation and ignores stale updates afterward', () => {
    const exp = startRenderExport({
      build: 'harbor',
      versionPath: null,
      kind: 'batch',
      label: 'Batch export (4 images)',
      total: 4,
      cancelable: true
    })
    expect(exp.signal.aborted).toBe(false)

    cancelRenderExport(exp.id)
    expect(exp.signal.aborted).toBe(true)

    updateRenderExport(exp.id, { completed: 4, stage: 'Late stage' })
    finishRenderExport(exp.id, { outputPath: '/tmp/late.png' })

    const item = useRenderExports.getState().exports.find((x) => x.id === exp.id)!
    expect(item.state).toBe('canceled')
    expect(item.outputPath).toBeUndefined()
  })
})
