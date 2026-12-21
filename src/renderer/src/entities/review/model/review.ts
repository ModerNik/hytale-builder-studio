// The Review screen's drafts, in their own module so a hot reload of the screen keeps them.
import { create } from 'zustand'
import type { ReviewPin, ReviewRequest } from '@shared/api'
import { studio } from '@/shared/api/studio'

export type Xyz = [number, number, number]
export interface Draft {
  requestId: string | null
  requestedAt?: number
  question: string
  files: string[] // repo-relative .prefab.json or .lpf paths
  parts: string[]
  pick: string | null
  approved: string[]
  notes: string
  pins: ReviewPin[]
  paste: Record<string, Xyz | null> // edits over what the jobs and old rounds say
}

export const blank = (files: string[] = []): Draft => ({
  requestId: null,
  requestedAt: undefined,
  question: '',
  files,
  parts: [],
  pick: null,
  approved: [],
  notes: '',
  pins: [],
  paste: {}
})

/** One draft per build, kept while the app runs; an agent request replaces it. */
export const useReview = create<{
  drafts: Record<string, Draft>
  set(build: string, d: Partial<Draft>): void
  open(r: ReviewRequest): void
}>((set) => ({
  drafts: {},
  set: (build, d) =>
    set((s) => {
      const prev = s.drafts[build] ?? blank()
      const next: Draft = {
        ...prev,
        ...d,
        ...(d.requestId === null ? { requestedAt: undefined } : {})
      }
      return { drafts: { ...s.drafts, [build]: next } }
    }),
  open: (r) =>
    set((s) => {
      const existing = s.drafts[r.build]
      const sameRequest = existing?.requestId === r.id
      return {
        drafts: {
          ...s.drafts,
          [r.build]: sameRequest
            ? existing
            : {
                ...blank(r.variants),
                requestId: r.id,
                requestedAt: Date.now(),
                question: r.question,
                parts: r.parts
              }
        }
      }
    })
}))

export async function cancelReview(build: string, requestId: string): Promise<void> {
  await studio.review.cancel(requestId)
  const current = useReview.getState().drafts[build]
  if (current?.requestId === requestId) {
    useReview.getState().set(build, { requestId: null })
  }
}

export const stem = (path: string): string =>
  path
    .split('/')
    .pop()!
    .replace(/\.(?:prefab\.json|lpf)$/, '')
