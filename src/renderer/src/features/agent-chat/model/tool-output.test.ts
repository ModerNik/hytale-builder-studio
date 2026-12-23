import { describe, expect, it } from 'vitest'
import type { ToolOutputChunk } from '@shared/api'
import {
  applyToolOutputChunk,
  createInitialToolOutputState,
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
  it('appends later chunks and starts over from offset 0', () => {
    const chunk = (text: string, offset: number, hasMore: boolean): ToolOutputChunk => ({
      text,
      offset,
      totalChars: 6,
      totalBytes: 6,
      totalLines: 1,
      hasMore
    })
    const first = applyToolOutputChunk(createInitialToolOutputState(), chunk('abc', 0, true))
    expect(first).toEqual({ status: 'loaded', text: 'abc', hasMore: true, error: null })
    const all = applyToolOutputChunk(first, chunk('def', 3, false))
    expect(all).toMatchObject({ text: 'abcdef', hasMore: false })
    expect(applyToolOutputChunk(all, chunk('abc', 0, true)).text).toBe('abc')
  })
})
