import type { ToolOutputChunk, ToolOutputRef } from '@shared/api'

export const TOOL_OUTPUT_CHUNK_CHARS = 16_384

export function formatOutputBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatOutputSummary(bytes: number, lines: number): string {
  const lineLabel = `${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`
  return `${formatOutputBytes(bytes)} · ${lineLabel}`
}

export function toolExportName(name: string, input: Record<string, unknown>): string {
  const rawHint =
    String(input.file_path ?? input.path ?? '')
      .split(/[\\/]/)
      .pop() ||
    (/\bbuild\.py\b/.test(String(input.command ?? '')) ? 'build-py' : '') ||
    name.replace(/^mcp__/, '')
  const slug = rawHint
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return `${slug || 'tool-output'}.log`
}

export interface LazyToolOutputState {
  status: 'idle' | 'loading' | 'loaded' | 'loading-more' | 'error'
  text: string
  hasMore: boolean
  error: string | null
}

export function createInitialToolOutputState(output?: ToolOutputRef): LazyToolOutputState {
  if (!output) return { status: 'idle', text: '', hasMore: false, error: null }
  return { status: 'loading', text: '', hasMore: true, error: null }
}

export function applyToolOutputChunk(
  prev: LazyToolOutputState,
  chunk: ToolOutputChunk
): LazyToolOutputState {
  const text = chunk.offset === 0 ? chunk.text : prev.text + chunk.text
  return {
    status: 'loaded',
    text,
    hasMore: chunk.hasMore,
    error: null
  }
}

export type ToolOutputLoader = (
  id: string,
  opts?: { offset?: number; limit?: number }
) => Promise<ToolOutputChunk>

/**
 * Ephemeral per-expansion session for lazy tool output.
 * Calling `release()` drops all loaded text and ignores any in-flight responses so repeated
 * expand/collapse cycles never accumulate strings in memory.
 */
export function createLazyToolOutputSession(
  output: ToolOutputRef,
  load: ToolOutputLoader,
  chunkChars = TOOL_OUTPUT_CHUNK_CHARS
): {
  getState: () => LazyToolOutputState
  loadInitial: () => Promise<LazyToolOutputState>
  loadMore: () => Promise<LazyToolOutputState>
  release: () => void
} {
  let disposed = false
  let state: LazyToolOutputState = createInitialToolOutputState(output)

  const run = async (
    offset: number,
    pendingStatus: 'loading' | 'loading-more'
  ): Promise<LazyToolOutputState> => {
    if (disposed) return state
    state = { ...state, status: pendingStatus, error: null }
    try {
      const chunk = await load(output.id, { offset, limit: chunkChars })
      if (disposed) return state
      state = applyToolOutputChunk(state, chunk)
      return state
    } catch (e) {
      if (disposed) return state
      state = {
        ...state,
        status: 'error',
        error: e instanceof Error ? e.message : String(e)
      }
      return state
    }
  }

  return {
    getState: () => state,
    loadInitial: () => run(0, 'loading'),
    loadMore: () => {
      if (
        disposed ||
        !state.hasMore ||
        state.status === 'loading' ||
        state.status === 'loading-more'
      )
        return Promise.resolve(state)
      return run(state.text.length, 'loading-more')
    },
    release: () => {
      disposed = true
      state = { status: 'idle', text: '', hasMore: false, error: null }
    }
  }
}
