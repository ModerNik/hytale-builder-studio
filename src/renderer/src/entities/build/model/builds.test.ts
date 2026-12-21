import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { BuildsChangedEvent, BuildSummary } from '@shared/api'

const listeners = vi.hoisted(() => [] as ((event: BuildsChangedEvent) => void)[])

vi.mock('@/shared/api/studio', () => ({
  studio: {
    builds: {
      onChanged: (cb: (event: BuildsChangedEvent) => void) => {
        listeners.push(cb)
        return () => {}
      },
      list: vi.fn(async () => [])
    }
  },
  queryClient: new QueryClient()
}))

import { applyBuildsChanged, applyBuildsDelta, matchShow } from './builds'

function buildSummary(name: string, mtime: number, displayName = name): BuildSummary {
  return {
    name,
    displayName,
    status: [],
    rounds: [],
    shipped: [],
    versions: [],
    mtime
  }
}

describe('incremental build list refresh', () => {
  it('upserts, re-sorts, removes and preserves array reference when unchanged', () => {
    const initial = [
      buildSummary('alpha', 300),
      buildSummary('beta', 200),
      buildSummary('gamma', 100)
    ]

    const unchanged = applyBuildsDelta(initial, [
      { build: 'beta', areas: ['refs'], events: ['change'] }
    ])
    expect(unchanged).toBe(initial)

    const unknownRemoval = applyBuildsDelta(initial, [
      { build: 'missing', summary: null, areas: ['summary'], events: ['unlinkDir'] }
    ])
    expect(unknownRemoval).toBe(initial)

    const updated = applyBuildsDelta(initial, [
      {
        build: 'beta',
        summary: buildSummary('beta', 500, 'Beta Revised'),
        areas: ['summary', 'out'],
        events: ['change']
      }
    ])
    expect(updated.map((b) => b.name)).toEqual(['beta', 'alpha', 'gamma'])
    expect(updated[0].displayName).toBe('Beta Revised')

    const added = applyBuildsDelta(updated, [
      {
        build: '_examples/tower',
        summary: buildSummary('_examples/tower', 400, 'Tower'),
        areas: ['summary'],
        events: ['addDir', 'add']
      }
    ])
    expect(added.map((b) => b.name)).toEqual(['beta', '_examples/tower', 'alpha', 'gamma'])

    const removed = applyBuildsDelta(added, [
      {
        build: 'alpha',
        summary: null,
        areas: ['summary', 'design', 'review', 'refs', 'out', 'site'],
        events: ['ipc']
      }
    ])
    expect(removed.map((b) => b.name)).toEqual(['beta', '_examples/tower', 'gamma'])
  })

  it('patches cached builds without refetching builds:list and invalidates only affected build queries', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const initial = [buildSummary('castle', 100), buildSummary('bridge', 200)]
    qc.setQueryData(['builds'], initial)

    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')

    applyBuildsChanged(qc, {
      kind: 'delta',
      changes: [
        {
          build: 'castle',
          summary: buildSummary('castle', 300, 'Grand Castle'),
          areas: ['summary', 'design'],
          events: ['change']
        }
      ]
    })

    const cached = qc.getQueryData<BuildSummary[]>(['builds'])
    expect(cached?.map((b) => b.name)).toEqual(['castle', 'bridge'])
    expect(cached?.[0].displayName).toBe('Grand Castle')
    expect(invalidateSpy).toHaveBeenCalledTimes(1)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['design', 'castle'] })

    invalidateSpy.mockClear()

    applyBuildsChanged(qc, {
      kind: 'delta',
      changes: [
        {
          build: 'bridge',
          areas: ['review', 'refs'],
          events: ['add']
        }
      ]
    })
    expect(qc.getQueryData(['builds'])).toBe(cached)
    expect(invalidateSpy).toHaveBeenCalledTimes(2)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['rounds', 'bridge'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['refs', 'bridge'] })
  })

  it('invalidates outSize and site_meta per build and fully reconciles on full events or missing payload', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    qc.setQueryData(['builds'], [buildSummary('castle', 100)])
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')

    applyBuildsChanged(qc, {
      kind: 'delta',
      changes: [
        {
          build: 'castle',
          summary: buildSummary('castle', 250),
          areas: ['summary', 'out', 'site'],
          events: ['change']
        }
      ]
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['outSize', 'castle'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['site_meta', 'castle'] })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['builds'] })

    invalidateSpy.mockClear()
    applyBuildsChanged(qc, { kind: 'full', reason: 'workspace-switch' })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['builds'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['design'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['rounds'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['refs'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['outSize'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['site_meta'] })

    invalidateSpy.mockClear()
    applyBuildsChanged(qc, undefined)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['builds'] })
  })

  it('does not seed a partial builds list when the cache is empty', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')

    applyBuildsChanged(qc, {
      kind: 'delta',
      changes: [
        {
          build: 'castle',
          summary: buildSummary('castle', 250),
          areas: ['summary', 'design'],
          events: ['add']
        }
      ]
    })

    expect(qc.getQueryData(['builds'])).toBeUndefined()
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['design', 'castle'] })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['builds'] })
    expect(listeners).toHaveLength(1)
  })

  it('matches show requests for single versions, sheets, and compare pairs scoped by build', () => {
    expect(
      matchShow(
        {
          path: null,
          sheet: null,
          compare: {
            base: 'builds/castle/out/v1.prefab.json',
            target: 'builds/castle/out/v2.lpf'
          },
          t: 1
        },
        'castle'
      )
    ).toEqual({
      compare: {
        base: 'builds/castle/out/v1.prefab.json',
        target: 'builds/castle/out/v2.lpf',
        mode: 'changes'
      }
    })
    expect(
      matchShow(
        {
          path: null,
          sheet: null,
          compare: {
            base: 'builds/other/out/v1.prefab.json',
            target: 'builds/castle/out/v2.lpf'
          },
          t: 1
        },
        'castle'
      )
    ).toBeNull()
  })
})
