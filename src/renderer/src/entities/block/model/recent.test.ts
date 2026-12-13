import { expect, it, vi } from 'vitest'

it('keeps starred blocks saved under the old favourites key', async () => {
  const saved = new Map([
    ['bs.blocks.picks', JSON.stringify({ state: { recent: ['a'], favourites: ['b'] }, version: 0 })]
  ])
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
      removeItem: (k: string) => saved.delete(k)
    }
  })
  const { useBlockPicks } = await import('./recent')
  expect(useBlockPicks.getState()).toMatchObject({ recent: ['a'], favorites: ['b'] })
  vi.unstubAllGlobals()
})
