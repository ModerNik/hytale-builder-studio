import { describe, expect, it, vi } from 'vitest'
import type { ToolOutputChunk, ToolOutputRef } from '@shared/api'
import {
  createLazyToolOutputSession,
  formatOutputBytes,
  formatOutputSummary,
  toolExportName
} from './tool-output'

describe('lazy tool output model', () => {
  it('formats byte sizes, summaries, and export filenames cleanly', () => {
    expect(formatOutputBytes(512)).toBe('512 B')
    expect(formatOutputBytes(2048)).toBe('2.0 KB')
    expect(formatOutputBytes(42 * 1024)).toBe('42 KB')
    expect(formatOutputBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
    expect(formatOutputSummary(1536, 1)).toBe('1.5 KB · 1 line')
    expect(formatOutputSummary(42 * 1024, 1240)).toBe('42 KB · 1,240 lines')
    expect(toolExportName('Bash', { command: 'python builds/keep/build.py full' })).toBe(
      'build-py.log'
    )
    expect(toolExportName('Read', { file_path: 'builds/keep/DESIGN.md' })).toBe('design.md.log')
    expect(toolExportName('mcp__studio__status', {})).toBe('studio__status.log')
  })

  it('loads chunks on demand, reassembles full text, and releases memory on collapse cycles', async () => {
    const full = Array.from({ length: 40 }, (_, i) => `line-${i}: ${'x'.repeat(25)}`).join('\n')
    const ref: ToolOutputRef = {
      id: 'out-1',
      bytes: Buffer.byteLength(full, 'utf8'),
      chars: full.length,
      lines: 40,
      truncated: true
    }
    const loader = vi.fn(
      async (_id: string, opts?: { offset?: number; limit?: number }): Promise<ToolOutputChunk> => {
        const offset = opts?.offset ?? 0
        const limit = opts?.limit ?? 300
        const text = full.slice(offset, offset + limit)
        return {
          text,
          offset,
          totalChars: full.length,
          totalBytes: ref.bytes,
          totalLines: ref.lines,
          hasMore: offset + text.length < full.length
        }
      }
    )

    for (let cycle = 0; cycle < 25; cycle++) {
      const session = createLazyToolOutputSession(ref, loader, 300)
      let st = await session.loadInitial()
      expect(st.status).toBe('loaded')
      while (st.hasMore) st = await session.loadMore()
      expect(st.text).toBe(full)
      expect(st.hasMore).toBe(false)

      session.release()
      expect(session.getState()).toEqual({
        status: 'idle',
        text: '',
        hasMore: false,
        error: null
      })
    }
  })

  it('ignores late responses after collapse/release and captures errors cleanly', async () => {
    const ref: ToolOutputRef = {
      id: 'out-race',
      bytes: 1000,
      chars: 1000,
      lines: 20,
      truncated: true
    }
    let resolvePending!: (chunk: ToolOutputChunk) => void
    const slowLoader = vi.fn(
      () =>
        new Promise<ToolOutputChunk>((resolve) => {
          resolvePending = resolve
        })
    )

    const session = createLazyToolOutputSession(ref, slowLoader, 200)
    const promise = session.loadInitial()
    session.release()
    resolvePending({
      text: 'late payload',
      offset: 0,
      totalChars: 1000,
      totalBytes: 1000,
      totalLines: 20,
      hasMore: true
    })
    await promise
    expect(session.getState()).toEqual({ status: 'idle', text: '', hasMore: false, error: null })

    const failing = createLazyToolOutputSession(ref, async () => {
      throw new Error('Tool output is no longer available in this session.')
    })
    const errState = await failing.loadInitial()
    expect(errState.status).toBe('error')
    expect(errState.error).toContain('no longer available')
  })
})
