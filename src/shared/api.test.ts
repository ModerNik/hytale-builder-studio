import { describe, expect, it } from 'vitest'
import { BridgeCallSchema, SchematicInfoSchema } from './api'

describe('BridgeCallSchema', () => {
  it('accepts valid per-method bridge calls including info, edits_apply, and render size forms', () => {
    expect(BridgeCallSchema.parse({ method: 'ping' })).toEqual({ method: 'ping', params: {} })
    expect(
      BridgeCallSchema.parse({ method: 'info', params: { path: 'builds/a/out/a.prefab.json' } })
    ).toMatchObject({ method: 'info' })
    expect(
      BridgeCallSchema.parse({
        method: 'render',
        params: { path: 'builds/a/out/a.prefab.json', size: 1024 }
      })
    ).toMatchObject({ method: 'render', params: { size: 1024 } })
    expect(
      BridgeCallSchema.parse({
        method: 'render',
        params: { path: 'builds/a/out/a.prefab.json', size: '1280x960' }
      })
    ).toMatchObject({ method: 'render', params: { size: '1280x960' } })
    expect(
      BridgeCallSchema.parse({
        method: 'edits_apply',
        params: {
          path: 'builds/a/out/a.prefab.json',
          edits: { version: 1, states: [{ name: 'Empty' }], cells: [] }
        }
      })
    ).toMatchObject({ method: 'edits_apply' })
  })

  it('rejects missing required params, extra keys, and malformed types', () => {
    expect(() => BridgeCallSchema.parse({ method: 'bill', params: {} })).toThrow()
    expect(() =>
      BridgeCallSchema.parse({ method: 'bill', params: { path: 'a', extra: 1 } })
    ).toThrow()
    expect(() =>
      BridgeCallSchema.parse({ method: 'render', params: { path: 'a', size: 'bad' } })
    ).toThrow()
    expect(() =>
      BridgeCallSchema.parse({ method: 'site_map', params: { world: 'w', box: [0, 0] } })
    ).toThrow()
  })
})

describe('SchematicInfoSchema', () => {
  it('defaults normalized to blocks.prefab.json and accepts blocks.lpf', () => {
    expect(SchematicInfoSchema.parse({ size: [2, 2, 2], blocks: 4, warnings: [] }).normalized).toBe(
      'blocks.prefab.json'
    )
    expect(
      SchematicInfoSchema.parse({
        size: [2, 2, 2],
        blocks: 4,
        normalized: 'blocks.lpf',
        warnings: []
      }).normalized
    ).toBe('blocks.lpf')
  })
})
