import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuildVersion } from '@/entities/build/model/workspace'
import { AUTO_DIFF_BYTES } from '@/entities/build/model/diff'
import type { Item } from './transcript'

const mockState = vi.hoisted(() => ({
  builds: [] as { name: string; versions: BuildVersion[] }[]
}))

vi.mock('@/shared/api/studio', () => ({
  queryClient: {
    getQueryData: () => mockState.builds
  },
  studio: {
    bridge: { call: vi.fn() }
  }
}))

import { isBuildRun } from './transcript'
import {
  beginTurnArtifacts,
  beginVariantRoundArtifacts,
  clearTurnArtifacts,
  deriveTurnJobArtifacts,
  recordBuildToolResult,
  syncTurnArtifactVersions,
  threadArtifactScope,
  useTurnArtifacts,
  variantArtifactScope
} from './turn-artifacts'

const ver = (
  name: string,
  mtime: number,
  size = 12_000,
  ext: 'prefab.json' | 'lpf' = 'prefab.json'
): BuildVersion => ({
  path: `builds/castle/out/${name}.${ext}`,
  mtime,
  size
})

const buildTool = (
  id: string,
  command: string,
  wrotePath?: string,
  sheetPath?: string
): Extract<Item, { kind: 'tool' }> => ({
  kind: 'tool',
  id,
  name: 'Bash',
  input: { command },
  parent: null,
  result: '',
  error: false,
  events: [
    ...(wrotePath
      ? [
          {
            v: 1,
            event: 'wrote' as const,
            path: wrotePath,
            shape: [16, 20, 16] as [number, number, number],
            paste: [0, 0, 0] as [number, number, number]
          }
        ]
      : []),
    ...(sheetPath ? [{ v: 1, event: 'sheet' as const, path: sheetPath }] : []),
    { v: 1, event: 'done' as const, seconds: 4.2 }
  ]
})

beforeEach(() => {
  mockState.builds = []
  useTurnArtifacts.setState({ byScope: {} })
})

describe('turn-artifacts', () => {
  it('recognizes both primary build.py and variant lane build scripts as build runs', () => {
    expect(isBuildRun({ command: 'python builds/castle/build.py proto --name v1' })).toBe(true)
    expect(
      isBuildRun({ command: '"$HYB_PYTHON" builds/castle/build_A.py proto --name build_A' })
    ).toBe(true)
    expect(isBuildRun({ command: 'python builds/castle/tower_B.py proto --name tower_B' })).toBe(
      true
    )
    expect(isBuildRun({ command: 'python builds/castle/build.py check' })).toBe(true)
    expect(isBuildRun({ command: 'pytest tests/test_build.py' })).toBe(false)
  })

  it('associates multi-turn prefab outputs (.prefab.json and .lpf) with stable before/after pairs and rewind points', () => {
    const v1 = ver('v1', 1000, 12_000, 'prefab.json')
    const v2 = ver('v2', 2000, 14_000, 'lpf')
    const v3 = ver('v3', 3000, AUTO_DIFF_BYTES + 4096, 'lpf')

    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Draft v1', point: 'pt-1' },
      buildTool('t1', 'python builds/castle/build.py proto --name v1', v1.path),
      { kind: 'user', id: 'u2', text: 'Raise walls', point: 'pt-2' },
      buildTool('t2', 'python builds/castle/build.py proto --name v2', v2.path),
      { kind: 'user', id: 'u3', text: 'Add spire', point: 'pt-3' },
      buildTool('t3', 'python builds/castle/build.py proto --name v3', v3.path)
    ]

    const map = deriveTurnJobArtifacts({
      items,
      versions: [v3, v2, v1],
      canRewind: true
    })

    const a1 = map.get('t1')!
    expect(a1.turnIndex).toBe(0)
    expect(a1.rewindPoint).toBe('pt-1')
    expect(a1.afterName).toBe('v1')
    expect(a1.afterStatus).toBe('current')
    expect(a1.beforePath).toBeNull()
    expect(a1.diffPair).toBeNull()
    expect(a1.diffReason).toBe('initial')
    expect(a1.canView3d).toBe(true)
    expect(a1.canReview).toBe(true)

    const a2 = map.get('t2')!
    expect(a2.turnIndex).toBe(1)
    expect(a2.rewindPoint).toBe('pt-2')
    expect(a2.beforeVersion).toEqual(v1)
    expect(a2.afterVersion).toEqual(v2)
    expect(a2.diffPair).toEqual({ before: v1, after: v2 })
    expect(a2.diffReason).toBe('ready')
    expect(a2.autoDiff).toBe(true)
    expect(a2.comparePair).toEqual({ base: v1.path, target: v2.path })

    const a3 = map.get('t3')!
    expect(a3.beforeVersion).toEqual(v2)
    expect(a3.afterVersion).toEqual(v3)
    expect(a3.diffPair).toEqual({ before: v2, after: v3 })
    expect(a3.autoDiff).toBe(false)
    expect(a3.comparePair).toEqual({ base: v2.path, target: v3.path })
  })

  it('handles turns without generated output (e.g. build.py check)', () => {
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Check lint', point: 'pt-1' },
      buildTool('t1', 'python builds/castle/build.py check')
    ]

    const map = deriveTurnJobArtifacts({
      items,
      versions: [ver('v1', 1000)],
      canRewind: true
    })

    const a1 = map.get('t1')!
    expect(a1.afterPath).toBeNull()
    expect(a1.afterStatus).toBe('none')
    expect(a1.diffPair).toBeNull()
    expect(a1.comparePair).toBeNull()
    expect(a1.canView3d).toBe(false)
    expect(a1.canReview).toBe(false)
    expect(a1.rewindPoint).toBe('pt-1')
  })

  it('detects overwritten artifacts across turns and in-place overwrites without misleading diffs', () => {
    const base = ver('v0', 500)
    const protoLatest = ver('proto', 2000)

    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'First proto', point: 'pt-1' },
      buildTool('t1', 'python builds/castle/build.py proto', protoLatest.path),
      { kind: 'user', id: 'u2', text: 'Tweak proto', point: 'pt-2' },
      buildTool('t2', 'python builds/castle/build.py proto', protoLatest.path)
    ]

    const map = deriveTurnJobArtifacts({
      items,
      versions: [protoLatest, base],
      canRewind: true
    })

    const a1 = map.get('t1')!
    expect(a1.afterStatus).toBe('overwritten')
    expect(a1.diffPair).toBeNull()
    expect(a1.diffReason).toBe('overwritten-after')

    const a2 = map.get('t2')!
    expect(a2.afterStatus).toBe('current')
    expect(a2.beforeStatus).toBe('in-place')
    expect(a2.diffPair).toBeNull()
    expect(a2.diffReason).toBe('overwritten-in-place')
    expect(a2.canView3d).toBe(true)
    expect(a2.canReview).toBe(true)
    expect(a2.comparePair).toEqual({ base: base.path, target: protoLatest.path })
  })

  it('detects external disk overwrites via live mtime capture and delayed Chokidar sync', () => {
    const scope = threadArtifactScope('thread-1')
    const v1 = ver('v1', 1000)
    mockState.builds = [{ name: 'castle', versions: [v1] }]

    beginTurnArtifacts(scope, 'castle')

    const v2Path = 'builds/castle/out/v2.prefab.json'
    recordBuildToolResult(scope, 'castle', 't1', v2Path, { now: 2000 })
    expect(useTurnArtifacts.getState().byScope[scope].tools['t1'].afterMtime).toBeNull()

    const v2 = ver('v2', 2050)
    syncTurnArtifactVersions(scope, [v2, v1])
    expect(useTurnArtifacts.getState().byScope[scope].tools['t1'].afterMtime).toBe(2050)

    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Make v2', point: 'pt-1' },
      buildTool('t1', 'python builds/castle/build.py proto --name v2', v2.path)
    ]

    const fresh = deriveTurnJobArtifacts({
      items,
      versions: [v2, v1],
      captured: useTurnArtifacts.getState().byScope[scope].tools
    })
    expect(fresh.get('t1')?.diffPair).toEqual({ before: v1, after: v2 })
    expect(fresh.get('t1')?.afterStatus).toBe('current')

    const v2Edited = ver('v2', 5000)
    const edited = deriveTurnJobArtifacts({
      items,
      versions: [v2Edited, v1],
      captured: useTurnArtifacts.getState().byScope[scope].tools
    })
    expect(edited.get('t1')?.afterStatus).toBe('overwritten')
    expect(edited.get('t1')?.diffPair).toBeNull()
    expect(edited.get('t1')?.diffReason).toBe('overwritten-after')

    clearTurnArtifacts(scope)
    expect(useTurnArtifacts.getState().byScope[scope]).toBeUndefined()
  })

  it('handles missing output files and missing baseline files cleanly', () => {
    const v1 = ver('v1', 1000)
    const v2 = ver('v2', 2000)
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Draft v1', point: 'pt-1' },
      buildTool('t1', 'python builds/castle/build.py proto --name v1', v1.path),
      { kind: 'user', id: 'u2', text: 'Draft v2', point: 'pt-2' },
      buildTool('t2', 'python builds/castle/build.py proto --name v2', v2.path)
    ]

    const map = deriveTurnJobArtifacts({
      items,
      versions: [v2],
      canRewind: true
    })

    const a1 = map.get('t1')!
    expect(a1.afterStatus).toBe('missing')
    expect(a1.canView3d).toBe(false)
    expect(a1.canReview).toBe(false)
    expect(a1.comparePair).toBeNull()
    expect(a1.diffReason).toBe('missing-after')
    expect(a1.rewindPoint).toBe('pt-1')

    const a2 = map.get('t2')!
    expect(a2.afterStatus).toBe('current')
    expect(a2.beforeStatus).toBe('missing')
    expect(a2.diffPair).toBeNull()
    expect(a2.diffReason).toBe('missing-before')
    expect(a2.canView3d).toBe(true)
    expect(a2.canReview).toBe(true)
    expect(a2.comparePair).toBeNull()
  })

  it('isolates concurrent variant lanes so sibling lane outputs never become another lane baseline', () => {
    const preRound = ver('castle_v2', 1000, 12_000, 'lpf')
    const laneAFile = ver('build_A', 2000, 12_000, 'lpf')
    const laneBFile = ver('build_B', 2500, 12_000, 'lpf')
    const laneBFile2 = ver('build_B_v2', 3000, 12_000, 'lpf')

    mockState.builds = [{ name: 'castle', versions: [preRound] }]
    beginVariantRoundArtifacts('castle', ['A', 'B'], [preRound])

    mockState.builds = [{ name: 'castle', versions: [laneAFile, preRound] }]
    recordBuildToolResult(variantArtifactScope('castle', 'A'), 'castle', 'a1', laneAFile.path, {
      lane: 'A',
      otherLanes: ['B'],
      versions: [laneAFile, preRound]
    })

    mockState.builds = [{ name: 'castle', versions: [laneBFile, laneAFile, preRound] }]
    recordBuildToolResult(variantArtifactScope('castle', 'B'), 'castle', 'b1', laneBFile.path, {
      lane: 'B',
      otherLanes: ['A'],
      versions: [laneBFile, laneAFile, preRound]
    })

    beginTurnArtifacts(variantArtifactScope('castle', 'B'), 'castle', {
      lane: 'B',
      otherLanes: ['A'],
      versions: [laneBFile, laneAFile, preRound]
    })
    recordBuildToolResult(variantArtifactScope('castle', 'B'), 'castle', 'b2', laneBFile2.path, {
      lane: 'B',
      otherLanes: ['A'],
      versions: [laneBFile2, laneBFile, laneAFile, preRound]
    })

    const laneBScope = useTurnArtifacts.getState().byScope[variantArtifactScope('castle', 'B')]
    const laneBItems: Item[] = [
      { kind: 'user', id: 'u1', text: 'Try gothic roof' },
      buildTool('b1', 'python builds/castle/build_B.py proto --name build_B', laneBFile.path),
      { kind: 'user', id: 'u2', text: 'Steeper gables' },
      buildTool('b2', 'python builds/castle/build_B.py proto --name build_B_v2', laneBFile2.path)
    ]

    const derived = deriveTurnJobArtifacts({
      items: laneBItems,
      versions: [laneBFile2, laneBFile, laneAFile, preRound],
      captured: laneBScope.tools,
      roundBaselinePath: laneBScope.roundBaseline?.path ?? null,
      lane: 'B',
      otherLanes: ['A'],
      canRewind: false
    })

    expect(derived.get('b1')?.diffPair).toEqual({ before: preRound, after: laneBFile })
    expect(derived.get('b1')?.rewindPoint).toBeNull()
    expect(derived.get('b2')?.diffPair).toEqual({ before: laneBFile, after: laneBFile2 })
  })
})
