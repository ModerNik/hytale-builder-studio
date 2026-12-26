import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AgentMsg, McbEvent, SessionRef, ToolOutputChunk, ToolOutputRef } from '@shared/api'
import { extractBuildEvents } from '@shared/events'

export const TOOL_OUTPUT_INLINE_BYTES = 2048
export const DEFAULT_TOOL_OUTPUT_CHUNK_CHARS = 16_384
export const MAX_TOOL_OUTPUT_MEMORY_BYTES = 24 * 1024 * 1024
export const MAX_TOOL_OUTPUT_ENTRIES = 512
export const MAX_TOOL_OUTPUT_SPILL_BYTES = 128 * 1024 * 1024

export const isBuildCommand = (input: Record<string, unknown>): boolean => {
  const cmd = String(input.command ?? '')
  return (
    /\bbuild(?:_[A-F])?\.py\b/.test(cmd) ||
    /(?:^|[\s"'/\\])[\w-]+\.py["']?\s+(?:proto|check|full|dump)\b/.test(cmd)
  )
}

export function countOutputLines(text: string): number {
  if (!text) return 0
  let lines = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++
  }
  return lines
}

export interface ToolOutputStoreOptions {
  inlineBytes?: number
  maxMemoryBytes?: number
  maxEntries?: number
  maxSpillBytes?: number
  spillDir?: string
  reloadFromSession?: (ref: SessionRef, toolId: string) => Promise<string | null>
}

// the chat shows these results as an answers card, which needs the whole text
export const QUESTION_TOOL =
  /^(?:AskUserQuestion|request_user_input|(?:mcp__studio__)?ask_questions)$/

interface OutputMeta {
  id: string
  scope: string
  toolId: string
  bytes: number
  chars: number
  lines: number
  sessionRef?: SessionRef
  spillPath?: string
}

interface CachedOutput {
  text: string
  bytes: number
}

export interface ToolOutputStoreStats {
  entries: number
  cachedEntries: number
  memoryBytes: number
  spillEntries: number
  spillBytes: number
}

/**
 * Bounded main-process store for large tool outputs.
 * Keeps initial history and live stream payloads compact while retaining structured build events
 * for JobCard, then serves chunked reads, clipboard copy, and full file export on demand with
 * RAM LRU + optional disk spill + provider session reload fallback.
 */
export class ToolOutputStore {
  private readonly inlineBytes: number
  private readonly maxMemoryBytes: number
  private readonly maxEntries: number
  private readonly maxSpillBytes: number
  private readonly spillDir?: string
  private readonly reloadFromSession?: (ref: SessionRef, toolId: string) => Promise<string | null>

  private readonly meta = new Map<string, OutputMeta>()
  private readonly keyToId = new Map<string, string>()
  private readonly cache = new Map<string, CachedOutput>()
  private readonly spillFiles = new Map<string, { path: string; bytes: number }>()
  private readonly pendingSpills = new Map<string, Promise<void>>()
  private readonly buildToolIdsByScope = new Map<string, Set<string>>()
  private readonly openQuestions = new Set<string>()
  private memoryBytes = 0
  private spillBytes = 0

  constructor(opts: ToolOutputStoreOptions = {}) {
    this.inlineBytes = opts.inlineBytes ?? TOOL_OUTPUT_INLINE_BYTES
    this.maxMemoryBytes = opts.maxMemoryBytes ?? MAX_TOOL_OUTPUT_MEMORY_BYTES
    this.maxEntries = opts.maxEntries ?? MAX_TOOL_OUTPUT_ENTRIES
    this.maxSpillBytes = opts.maxSpillBytes ?? MAX_TOOL_OUTPUT_SPILL_BYTES
    this.spillDir = opts.spillDir
    this.reloadFromSession = opts.reloadFromSession
    if (this.spillDir) this.cleanSpillDir()
  }

  stats(): ToolOutputStoreStats {
    return {
      entries: this.meta.size,
      cachedEntries: this.cache.size,
      memoryBytes: this.memoryBytes,
      spillEntries: this.spillFiles.size,
      spillBytes: this.spillBytes
    }
  }

  observeTool(scope: string, toolId: string, input: Record<string, unknown>): void {
    if (!isBuildCommand(input)) return
    let set = this.buildToolIdsByScope.get(scope)
    if (!set) {
      set = new Set()
      this.buildToolIdsByScope.set(scope, set)
    }
    set.add(toolId)
    if (set.size > 512) {
      const oldest = set.values().next().value
      if (oldest !== undefined) set.delete(oldest)
    }
  }

  private isKnownBuildTool(scope: string, toolId: string): boolean | undefined {
    const set = this.buildToolIdsByScope.get(scope)
    if (!set) return undefined
    return set.has(toolId)
  }

  register(params: {
    scope: string
    toolId: string
    text: string
    sessionRef?: SessionRef
  }): ToolOutputRef {
    const { scope, toolId, text, sessionRef } = params
    const key = `${scope}\0${toolId}`
    const existingId = this.keyToId.get(key)
    const id = existingId ?? randomUUID()
    const bytes = Buffer.byteLength(text, 'utf8')
    const chars = text.length
    const lines = countOutputLines(text)

    if (existingId) {
      this.removeFromCache(existingId)
      this.removeSpill(existingId)
    }

    const entry: OutputMeta = {
      id,
      scope,
      toolId,
      bytes,
      chars,
      lines,
      ...(sessionRef ? { sessionRef } : {})
    }
    this.meta.set(id, entry)
    this.keyToId.set(key, id)
    this.putInCache(id, text, bytes)

    return { id, bytes, chars, lines, truncated: true }
  }

  compactMessage(
    msg: AgentMsg,
    opts: {
      scope: string
      sessionRef?: SessionRef
      isBuild?: boolean
      inlineBytes?: number
    }
  ): AgentMsg {
    if (msg.type === 'tool') {
      if (QUESTION_TOOL.test(msg.name)) this.openQuestions.add(`${opts.scope}\0${msg.id}`)
      this.observeTool(opts.scope, msg.id, msg.input)
      return msg
    }
    if (msg.type !== 'tool-result' || msg.output) return msg
    if (this.openQuestions.delete(`${opts.scope}\0${msg.id}`)) return msg

    const limit = opts.inlineBytes ?? this.inlineBytes
    const bytes = Buffer.byteLength(msg.text, 'utf8')
    if (bytes <= limit) return msg

    const isBuild = opts.isBuild ?? this.isKnownBuildTool(opts.scope, msg.id)
    let events: McbEvent[] | undefined = msg.events
    if (events === undefined && isBuild !== false) {
      const extracted = extractBuildEvents(msg.text)
      if (extracted.length > 0) events = extracted
    }

    const output = this.register({
      scope: opts.scope,
      toolId: msg.id,
      text: msg.text,
      sessionRef: opts.sessionRef
    })

    return {
      type: 'tool-result',
      id: msg.id,
      text: '',
      error: msg.error,
      ...(events && events.length > 0 ? { events } : {}),
      output
    }
  }

  compactMessages(
    messages: readonly AgentMsg[],
    opts: { scope: string; sessionRef?: SessionRef; inlineBytes?: number }
  ): AgentMsg[] {
    const buildTools = new Map<string, boolean>()
    return messages.map((msg) => {
      if (msg.type === 'tool') {
        buildTools.set(msg.id, isBuildCommand(msg.input))
        return this.compactMessage(msg, opts)
      }
      if (msg.type === 'tool-result') {
        return this.compactMessage(msg, {
          ...opts,
          isBuild: buildTools.get(msg.id)
        })
      }
      return msg
    })
  }

  async readFull(id: string): Promise<string> {
    const entry = this.meta.get(id)
    if (!entry) throw new Error('Tool output is no longer available in this session.')

    const cached = this.cache.get(id)
    if (cached !== undefined) {
      this.cache.delete(id)
      this.cache.set(id, cached)
      return cached.text
    }

    const pending = this.pendingSpills.get(id)
    if (pending) await pending

    const spilled = this.spillFiles.get(id)
    if (spilled && existsSync(spilled.path)) {
      const text = await readFile(spilled.path, 'utf8')
      this.putInCache(id, text, Buffer.byteLength(text, 'utf8'))
      return text
    }

    if (entry.sessionRef && this.reloadFromSession) {
      const reloaded = await this.reloadFromSession(entry.sessionRef, entry.toolId)
      if (reloaded !== null) {
        this.putInCache(id, reloaded, Buffer.byteLength(reloaded, 'utf8'))
        return reloaded
      }
    }

    throw new Error('Tool output is no longer available in this session.')
  }

  async read(id: string, opts?: { offset?: number; limit?: number }): Promise<ToolOutputChunk> {
    const entry = this.meta.get(id)
    if (!entry) throw new Error('Tool output is no longer available in this session.')
    const full = await this.readFull(id)
    const totalChars = full.length
    const offset = Math.min(totalChars, Math.max(0, Math.floor(opts?.offset ?? 0)))
    const limit = Math.max(1, Math.floor(opts?.limit ?? DEFAULT_TOOL_OUTPUT_CHUNK_CHARS))
    const text = full.slice(offset, offset + limit)
    return {
      text,
      offset,
      totalChars,
      totalBytes: entry.bytes,
      totalLines: entry.lines,
      hasMore: offset + text.length < totalChars
    }
  }

  clearScope(scope: string): void {
    this.buildToolIdsByScope.delete(scope)
    for (const [id, entry] of [...this.meta.entries()]) {
      if (entry.scope !== scope) continue
      this.meta.delete(id)
      this.keyToId.delete(`${entry.scope}\0${entry.toolId}`)
      this.removeFromCache(id)
      this.removeSpill(id)
    }
  }

  clearAll(): void {
    this.meta.clear()
    this.keyToId.clear()
    this.cache.clear()
    this.buildToolIdsByScope.clear()
    this.memoryBytes = 0
    for (const id of [...this.spillFiles.keys()]) this.removeSpill(id)
    this.spillBytes = 0
    if (this.spillDir) this.cleanSpillDir()
  }

  dispose(): void {
    this.clearAll()
    if (this.spillDir) {
      try {
        rmSync(this.spillDir, { recursive: true, force: true })
      } catch {
        /* ignore cleanup failures during shutdown */
      }
    }
  }

  private putInCache(id: string, text: string, bytes: number): void {
    this.removeFromCache(id)
    if (bytes > this.maxMemoryBytes) {
      this.scheduleSpill(id, text, bytes)
      return
    }
    this.cache.set(id, { text, bytes })
    this.memoryBytes += bytes
    this.evictCache()
  }

  private removeFromCache(id: string): void {
    const existing = this.cache.get(id)
    if (!existing) return
    this.cache.delete(id)
    this.memoryBytes = Math.max(0, this.memoryBytes - existing.bytes)
  }

  private evictCache(): void {
    while (this.memoryBytes > this.maxMemoryBytes || this.cache.size > this.maxEntries) {
      const oldest = this.cache.entries().next().value as [string, CachedOutput] | undefined
      if (!oldest) break
      const [id, entry] = oldest
      this.cache.delete(id)
      this.memoryBytes = Math.max(0, this.memoryBytes - entry.bytes)
      if (this.spillDir && !this.spillFiles.has(id) && !this.pendingSpills.has(id)) {
        this.scheduleSpill(id, entry.text, entry.bytes)
      }
    }
  }

  private scheduleSpill(id: string, text: string, bytes: number): void {
    if (!this.spillDir || !this.meta.has(id) || bytes > this.maxSpillBytes) return
    const task = this.spillAsync(id, text, bytes).finally(() => {
      if (this.pendingSpills.get(id) === task) this.pendingSpills.delete(id)
    })
    this.pendingSpills.set(id, task)
  }

  private async spillAsync(id: string, text: string, bytes: number): Promise<void> {
    if (!this.spillDir || !this.meta.has(id) || bytes > this.maxSpillBytes) return
    try {
      mkdirSync(this.spillDir, { recursive: true })
      const file = join(this.spillDir, `${id}.log`)
      await writeFile(file, text, 'utf8')
      if (!this.meta.has(id)) {
        try {
          unlinkSync(file)
        } catch {
          /* ignore */
        }
        return
      }
      this.spillFiles.delete(id)
      this.spillFiles.set(id, { path: file, bytes })
      this.spillBytes += bytes
      const meta = this.meta.get(id)
      if (meta) meta.spillPath = file
      this.evictSpill()
    } catch {
      /* spill is best-effort; session reload fallback remains available */
    }
  }

  private evictSpill(): void {
    while (this.spillBytes > this.maxSpillBytes) {
      const oldest = this.spillFiles.keys().next().value as string | undefined
      if (!oldest) break
      this.removeSpill(oldest)
    }
  }

  private removeSpill(id: string): void {
    const existing = this.spillFiles.get(id)
    if (!existing) return
    this.spillFiles.delete(id)
    this.spillBytes = Math.max(0, this.spillBytes - existing.bytes)
    const meta = this.meta.get(id)
    if (meta) delete meta.spillPath
    try {
      if (existsSync(existing.path)) unlinkSync(existing.path)
    } catch {
      /* ignore */
    }
  }

  private cleanSpillDir(): void {
    if (!this.spillDir || !existsSync(this.spillDir)) return
    try {
      for (const name of readdirSync(this.spillDir)) {
        if (!name.endsWith('.log')) continue
        try {
          unlinkSync(join(this.spillDir, name))
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
}
