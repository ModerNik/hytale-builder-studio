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
  const { formatReset, remaining, topLimit, usageTone } = await import('./limits')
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
  expect([0, 77, 104].map((used) => remaining(limit('Limit', used)))).toEqual([100, 23, 0])
  expect(topLimit()).toBeUndefined()
  expect([74, 75, 90].map(usageTone)).toEqual(['accent', 'warning', 'danger'])
})

it('asks again just after the next reset, and ever less often while the reset time stays old', async () => {
  const { untilNextAsk } = await import('./limits')
  const now = Date.UTC(2026, 11, 25, 12)
  const sec = 1000
  const day = 86_400 * sec
  const resets = (
    ...at: (number | null)[]
  ): { name: string; used: number; resetsAt: number | null }[] =>
    at.map((resetsAt) => ({ name: 'Limit', used: 90, resetsAt }))

  expect(untilNextAsk(undefined, 0, now)).toBe(false)
  expect(untilNextAsk(resets(null), now, now)).toBe(false)
  expect(untilNextAsk(resets(now + day, null, now + 60 * sec), now, now)).toBe(90 * sec)
  expect(untilNextAsk(resets(now + 30 * day), now, now)).toBe(2 ** 31 - 1)

  const waits: (number | false)[] = []
  for (let asked = now + 30 * sec; waits.length < 4; asked += Number(waits.at(-1)))
    waits.push(untilNextAsk(resets(now, now + day), asked, asked))
  expect(waits).toEqual([30 * sec, 60 * sec, 120 * sec, 240 * sec])
  // the first read after the reset came 8 hours late
  expect(untilNextAsk(resets(now), now + 8 * 3600 * sec, now + 8 * 3600 * sec)).toBe(1800 * sec)
  // the request is still running
  expect(untilNextAsk(resets(now), now - day, now + 31 * sec)).toBe(30 * sec)
})
