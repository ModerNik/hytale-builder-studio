import { expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({
  queryClient: {},
  studio: {
    availability: { onChanged: () => {} },
    runtime: { onEvent: () => {}, onState: () => {}, state: async () => null },
    agent: {
      state: async () => ({ primary: {}, threads: {} }),
      pending: async () => [],
      onState: () => {},
      onMsg: () => {},
      onAsk: () => {}
    }
  }
}))

it('says when a limit resets and picks the one closest to running out', async () => {
  const { formatReset, topLimit, usageTone } = await import('./limits')
  const now = Date.UTC(2026, 11, 25, 12)
  const min = 60_000
  expect(formatReset(now - min, now)).toBe('Resets now')
  expect(formatReset(now + 9 * min, now)).toBe('Resets in 9m')
  expect(formatReset(now + 134 * min, now)).toBe('Resets in 2h 14m')
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' })
  const soon = now + 3 * 1440 * min
  expect(formatReset(soon, now)).toContain(weekday.format(soon))
  const nextWeek = now + 7 * 1440 * min
  expect(formatReset(nextWeek, now)).not.toContain(weekday.format(nextWeek))

  const limit = (name: string, used: number): { name: string; used: number; resetsAt: null } => ({
    name,
    used,
    resetsAt: null
  })
  expect(topLimit([limit('5-hour limit', 20), limit('Weekly limit', 78)])?.name).toBe(
    'Weekly limit'
  )
  expect(topLimit()).toBeUndefined()
  expect([74, 75, 90].map(usageTone)).toEqual(['accent', 'warning', 'danger'])
})
