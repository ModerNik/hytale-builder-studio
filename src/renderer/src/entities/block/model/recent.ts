// The blocks the user placed lately and the ones they starred, kept on this computer.
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

const KEEP = 32

export const useBlockPicks = create<{
  recent: string[] // block ids, newest first
  favorites: string[]
  use: (id: string) => void
  toggleFavorite: (id: string) => void
}>()(
  persist(
    (set) => ({
      recent: [],
      favorites: [],
      use: (id) =>
        set((s) => ({ recent: [id, ...s.recent.filter((r) => r !== id)].slice(0, KEEP) })),
      toggleFavorite: (id) =>
        set((s) => ({
          favorites: s.favorites.includes(id)
            ? s.favorites.filter((f) => f !== id)
            : [...s.favorites, id]
        }))
    }),
    {
      name: 'bs.blocks.picks',
      version: 1,
      // version 0 spelled the starred list 'favourites'
      migrate: (old, version) => {
        const s = old as { recent?: string[]; favorites?: string[]; favourites?: string[] }
        return {
          recent: s.recent ?? [],
          favorites: (version < 1 ? s.favourites : s.favorites) ?? []
        }
      },
      partialize: ({ recent, favorites }) => ({ recent, favorites })
    }
  )
)

/** The Recent category: starred blocks first, then the latest placed. */
export const recentIds = (s: { recent: string[]; favorites: string[] }): string[] => [
  ...s.favorites,
  ...s.recent.filter((id) => !s.favorites.includes(id))
]
