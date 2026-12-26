import { describe, expect, it } from 'vitest'
import { laneFiles, lanePrompt } from '@shared/variants'
import { laneState, laneSummary } from './lanes'

describe('lanePrompt', () => {
  it('names the lane’s own files and run', () => {
    const p = lanePrompt('B', 2, 'tower', 'walk', 'Make the walkway.', 'arched')
    expect(p).toContain('variant B, one of 2')
    expect(p).toContain('Your direction (variant B): arched')
    expect(p).toContain('copying builds/tower/walk.py to builds/tower/walk_B.py')
    expect(p).toContain('--name walk_B')
  })
  it('skips an empty direction', () => {
    expect(lanePrompt('A', 2, 't', 'build', 'x', '  ')).not.toContain('Your direction')
  })
})

describe('laneFiles', () => {
  it('takes the newest file per lane', () => {
    const versions = [
      { path: 'builds/t/out/walk_B.prefab.json' },
      { path: 'builds/t/out/walk.prefab.json' },
      { path: 'builds/t/out/walk_A.prefab.json' },
      { path: 'builds/t/out/old_A.prefab.json' }
    ]
    expect(laneFiles(versions, ['A', 'B', 'C'])).toEqual([
      'builds/t/out/walk_A.prefab.json',
      'builds/t/out/walk_B.prefab.json'
    ])
  })
})

describe('lane state', () => {
  it('reads Starting, Needs you, Running, Failed and Done', () => {
    const st = (
      status: string,
      error: string | null = null
    ): { status: string; error: string | null } => ({ status, error })
    expect(laneState(undefined)).toBe('queued')
    expect(laneState({ asks: [1], state: st('running') })).toBe('awaiting-approval')
    expect(laneState({ asks: [], state: st('running') })).toBe('running')
    expect(laneState({ asks: [], state: st('idle', 'boom') })).toBe('failed')
    expect(laneState({ asks: [], state: st('idle') })).toBe('done')
    // a lane whose start failed, before and after its session said anything
    expect(laneState({ asks: [], state: null, lastOutcome: 'failed' })).toBe('failed')
    expect(laneState({ asks: [], state: st('off'), lastOutcome: 'failed' })).toBe('failed')
    expect(laneSummary(['awaiting-approval', 'failed', 'done', 'running'])).toBe(
      '1 needs you · 1 failed · 1 done'
    )
  })
})
