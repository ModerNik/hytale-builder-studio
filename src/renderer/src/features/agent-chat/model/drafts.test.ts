import { describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({
  studio: {},
  queryClient: { getQueryData: () => undefined }
}))

import { parseSavedDraft } from './drafts'

const VALID_ID = '11111111-1111-4111-8111-111111111111'
const VALID_SESSION = '22222222-2222-4222-8222-222222222222'

function validDraft(): Record<string, unknown> {
  return {
    id: VALID_ID,
    build: 'castle',
    provider: 'claude',
    session: VALID_SESSION,
    text: 'Add a tower',
    selection: [0, 5, 'forward'],
    files: ['builds/castle/attachments/ref.png'],
    refIds: ['ref-1'],
    ask: {
      version: 'builds/castle/out/v1.lpf',
      mtime: 123456,
      parts: [
        {
          name: 'tower',
          blocks: 42,
          box: [
            [0, 0, 0],
            [4, 8, 4]
          ],
          sources: [['build.py', 12, 'tower']]
        }
      ]
    },
    plans: [
      {
        key: 'plan-1',
        editedText: null,
        pendingQuote: null,
        commentDraft: '',
        comments: [{ id: 'c1', quote: 'wall', text: 'make taller' }],
        note: 'keep roof slate'
      }
    ]
  }
}

describe('parseSavedDraft', () => {
  it('accepts a well-formed persisted draft', () => {
    const parsed = parseSavedDraft(validDraft())
    expect(parsed).not.toBeNull()
    expect(parsed?.id).toBe(VALID_ID)
    expect(parsed?.provider).toBe('claude')
    expect(parsed?.ask?.parts).toHaveLength(1)
    expect(parsed?.plans).toHaveLength(1)
  })

  it('rejects malformed ids, providers, selections, files, ask and plans', () => {
    expect(parseSavedDraft(null)).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), id: 'not-a-uuid' })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), build: '' })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), provider: 'unknown-provider' })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), session: 'bad-session' })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), selection: [-1, 0, 'none'] })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), selection: [0, 1.5, 'none'] })).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), selection: [0, 1, 'sideways'] })).toBeNull()
    expect(
      parseSavedDraft({ ...validDraft(), files: Array.from({ length: 11 }, (_, i) => `f${i}`) })
    ).toBeNull()
    expect(
      parseSavedDraft({ ...validDraft(), ask: { version: 'v1', mtime: 1, parts: [] } })
    ).toBeNull()
    expect(parseSavedDraft({ ...validDraft(), plans: [{ key: 'p1' }] })).toBeNull()
  })
})
