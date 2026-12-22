import { describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({
  studio: {
    bridge: {
      call: vi.fn()
    }
  }
}))

import {
  AUTO_DIFF_BYTES,
  BackgroundDiffQueue,
  comparisonBaseline,
  isAutoDiffEligible,
  voxelDiffQueryKey
} from './diff'

describe('entities/build/model/diff', () => {
  it('builds stable query keys including both file mtimes and target Hytale patchline', () => {
    const k1 = voxelDiffQueryKey(
      { path: 'builds/castle/out/v1.prefab.json', mtime: 100 },
      { path: 'builds/castle/out/v2.lpf', mtime: 200 },
      'release'
    )
    const k2 = voxelDiffQueryKey(
      { path: 'builds/castle/out/v1.prefab.json', mtime: 100 },
      { path: 'builds/castle/out/v2.lpf', mtime: 250 },
      'release'
    )
    expect(k1).toEqual([
      'diff',
      'builds/castle/out/v1.prefab.json',
      100,
      'builds/castle/out/v2.lpf',
      200,
      'release'
    ])
    expect(k1).not.toEqual(k2)
  })

  it('picks explicit selected baseline, else newest older version, else newest other version', () => {
    const v1 = { path: 'builds/c/out/v1.prefab.json', mtime: 100 }
    const v2 = { path: 'builds/c/out/v2.prefab.json', mtime: 200 }
    const v3 = { path: 'builds/c/out/v3.lpf', mtime: 300 }
    expect(comparisonBaseline([v3, v2, v1], v3, null)).toEqual(v2)
    expect(comparisonBaseline([v3, v2, v1], v3, v1.path)).toEqual(v1)
    expect(comparisonBaseline([v3, v2, v1], v1, null)).toEqual(v3)
    expect(comparisonBaseline([v1], v1, null)).toBeNull()
    expect(comparisonBaseline([v1], null, null)).toBeNull()
  })

  it('gates automatic background diffs by AUTO_DIFF_BYTES', () => {
    expect(
      isAutoDiffEligible(
        { path: 'a', mtime: 1, size: AUTO_DIFF_BYTES },
        { path: 'b', mtime: 2, size: AUTO_DIFF_BYTES }
      )
    ).toBe(true)
    expect(
      isAutoDiffEligible(
        { path: 'a', mtime: 1, size: AUTO_DIFF_BYTES + 1 },
        { path: 'b', mtime: 2, size: 1024 }
      )
    ).toBe(false)
    expect(
      isAutoDiffEligible(
        { path: 'a', mtime: 1, size: 1024 },
        { path: 'b', mtime: 2, size: AUTO_DIFF_BYTES + 1 }
      )
    ).toBe(false)
  })

  it('bounds concurrent background diffs and promotes queued waiters cleanly on release or cancel', () => {
    const queue = new BackgroundDiffQueue(1)
    const granted: string[] = []

    const relA = queue.acquire('a', () => granted.push('a'))
    const relB = queue.acquire('b', () => granted.push('b'))
    const relC = queue.acquire('c', () => granted.push('c'))

    expect(granted).toEqual(['a'])
    expect(queue.activeCount).toBe(1)
    expect(queue.queuedCount).toBe(2)

    relB()
    expect(queue.queuedCount).toBe(1)

    relA()
    expect(granted).toEqual(['a', 'c'])
    expect(queue.activeCount).toBe(1)
    expect(queue.queuedCount).toBe(0)

    relC()
    expect(queue.activeCount).toBe(0)
  })
})
