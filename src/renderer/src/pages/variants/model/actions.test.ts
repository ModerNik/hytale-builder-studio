import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { AgentState, LaneEvent } from '@shared/api'
import { offState } from '@shared/constants'

const api = vi.hoisted(() => ({
  start: vi.fn(),
  state: vi.fn(async (): Promise<unknown[]> => []),
  onState: (() => {}) as (e: LaneEvent<AgentState>) => void
}))
vi.mock('@/shared/api/studio', () => ({
  queryClient: { getQueryData: () => undefined, invalidateQueries: async () => {} },
  studio: {
    variants: {
      onMsg: () => {},
      onAsk: () => {},
      onAct: () => {},
      onState: (cb: typeof api.onState) => (api.onState = cb),
      state: api.state,
      pending: async () => [],
      interrupt: async () => {},
      close: async () => {},
      start: api.start
    }
  }
}))
vi.mock('@/features/agent-chat/model/agent', () => ({
  busy: (s: AgentState) => s.status === 'running' || s.status === 'starting',
  requestAgentPrefs: async () => ({ model: 'fixture', effort: null, speed: null }),
  useAgent: { getState: () => ({ primary: { provider: 'claude' } }) }
}))

import { useVariants, type Lane } from '@/features/agent-chat/model/variants'
import { stopLane, useStartVariants } from './actions'

it('shows a failed start only in the lanes that did not start and that the user did not stop', async () => {
  let start!: ReturnType<typeof useStartVariants>['start']
  const Probe = (): null => {
    start = useStartVariants('tower', () => {}).start
    return null
  }
  renderToStaticMarkup(createElement(Probe))

  const report = (lane: string, state: Partial<AgentState>): void =>
    api.onState({ build: 'tower', lane, data: { ...offState('claude'), ...state } })
  api.start.mockImplementationOnce(async () => {
    report('B', { status: 'starting' })
    stopLane('tower', 'B')
    report('B', { status: 'off' })
    throw new Error("Error invoking remote method 'variants:start': Error: not signed in")
  })
  // main knows A before its first event arrives here
  api.state.mockResolvedValue([
    { build: 'tower', lane: 'A', data: { ...offState('claude'), build: 'tower' } },
    ...['B', 'C'].map((lane) => ({ build: 'tower', lane, data: offState('claude') })),
    { build: 'castle', lane: 'C', data: { ...offState('claude'), build: 'castle' } }
  ])
  await start({
    brief: 'A tower.',
    part: 'build',
    count: 3,
    letters: ['A', 'B', 'C'],
    dirs: ['', '', ''],
    attached: [],
    fork: false,
    forkable: null,
    provider: 'claude',
    mode: 'default'
  })

  const lane = (l: string): Lane => useVariants.getState().builds.tower.lanes[l]
  expect(lane('A').items).toHaveLength(1)
  expect(lane('B').items).toHaveLength(1)
  expect(lane('B').lastOutcome).toBe('canceled')
  expect(lane('C').lastOutcome).toBe('failed')
  expect(lane('C').items.at(-1)).toMatchObject({ kind: 'note', text: 'not signed in', error: true })
})
