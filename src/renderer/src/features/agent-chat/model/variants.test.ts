import { expect, it, vi } from 'vitest'
import type { AgentState, LaneEvent, VariantAct } from '@shared/api'
import { offState } from '@shared/constants'

const on = vi.hoisted(() => ({
  act: (() => {}) as (e: VariantAct) => void,
  state: (() => {}) as (e: LaneEvent<AgentState>) => void,
  interrupt: vi.fn(),
  invalidate: vi.fn()
}))
vi.mock('@/shared/api/studio', () => ({
  queryClient: { getQueryData: () => undefined, invalidateQueries: on.invalidate },
  studio: {
    variants: {
      onMsg: () => {},
      onAsk: () => {},
      onState: (cb: typeof on.state) => (on.state = cb),
      onAct: (cb: typeof on.act) => (on.act = cb),
      state: async () => [],
      pending: async () => [],
      interrupt: on.interrupt
    }
  }
}))

import { useVariants, type Lane } from './variants'

const lane = (l: string): Lane => useVariants.getState().builds.tower.lanes[l]
const status = (l: string, s: AgentState['status']): void =>
  on.state({ build: 'tower', lane: l, data: { ...offState('claude'), status: s } })

it('shows what an agent did to the variants like the user’s own actions', () => {
  const round = { part: 'build', brief: 'A tower.', forked: false, tries: { A: 'copper' } }
  on.act({ build: 'tower', act: 'start', prompts: { A: 'old', C: 'old' }, round })
  on.act({ build: 'tower', act: 'start', prompts: { A: 'go A', B: 'go B' }, round })
  expect(useVariants.getState().builds.tower.round).toEqual(round)
  expect(Object.keys(useVariants.getState().builds.tower.lanes)).toEqual(['A', 'B'])
  expect(lane('A').items).toMatchObject([{ kind: 'user', text: 'go A' }])

  status('A', 'running')
  status('B', 'running')
  on.act({ build: 'tower', act: 'stop', lane: 'A' })
  expect(on.invalidate).not.toHaveBeenCalled()
  status('A', 'idle')
  expect(on.invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: ['agent-limits', 'claude'] })
  status('B', 'idle')
  expect(lane('A').lastOutcome).toBe('canceled')
  expect(lane('B').lastOutcome).toBe('done')
  expect(on.interrupt).not.toHaveBeenCalled() // main stops it

  on.act({ build: 'tower', act: 'send', lane: 'A', text: 'steeper' })
  expect(lane('A').items.at(-1)).toMatchObject({ kind: 'user', text: 'steeper' })
  on.act({ build: 'tower', act: 'error', lane: 'A', error: 'offline' })
  expect(lane('A')).toMatchObject({ lastOutcome: 'failed' })
  expect(lane('A').items.at(-1)).toMatchObject({ kind: 'note', text: 'offline', error: true })

  // the failed start arrives before the end of the session it closed
  status('A', 'starting')
  on.act({ build: 'tower', act: 'error', lane: 'A', error: 'offline' })
  status('A', 'off')
  expect(lane('A').lastOutcome).toBe('failed')
})
