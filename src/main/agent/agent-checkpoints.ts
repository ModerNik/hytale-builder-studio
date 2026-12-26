import { createHash, randomUUID } from 'crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile
} from 'fs/promises'
import { dirname, join, relative, resolve, sep } from 'path'
import type { AgentRewindPointCheckpoint } from '@shared/api'
import { buildDir } from '../workspace/projects'

/**
 * Durable, deduplicated local checkpoint store for agent turns.
 *
 * Design choice — deduplicated local content-addressed store vs. hidden Git refs:
 * Hytale Builder Studio workspaces are plain directories where Git is optional (builds need not
 * live inside a Git repo, and Git is not required to run Studio). Storing SHA-256 content-addressed
 * blobs and a versioned manifest under `<userData>/providers/checkpoints` avoids touching `.git/`,
 * avoids `.git/index.lock` contention with user Git commits, preserves exact file bytes and modes
 * without `autocrlf`/`fileMode` distortion, and enforces Studio's source exclusions and
 * symlink/hardlink checks asynchronously without Git subprocess overhead.
 */

export const CHECKPOINT_SCHEMA_VERSION = 1
export const DEFAULT_MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024 // 64 MiB per build snapshot
export const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024 // 16 MiB per single source file
export const DEFAULT_MAX_ENTRIES = 10_000 // 10,000 scanned entries per build
export const DEFAULT_MAX_ENTRIES_PER_SESSION = 50
export const DEFAULT_MAX_TOTAL_ENTRIES = 500
export const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
export const DEFAULT_MAX_STORE_BYTES = 256 * 1024 * 1024 // 256 MiB deduplicated blob budget
export const DEFAULT_IN_MEMORY_STAGE_BYTES = 4 * 1024 * 1024 // 4 MiB RAM staging cap per active turn

const SCAN_CONCURRENCY = 16
const EXCLUDED = new Set(['out', 'attachments', 'refs', 'review'])

export interface StoredFileRef {
  hash: string
  size: number
  mode: number
}

export interface StoredChange {
  before: StoredFileRef | null
  after: StoredFileRef | null
}

export type CheckpointUnavailableCode =
  | 'concurrent'
  | 'too-large'
  | 'too-many-files'
  | 'symlink'
  | 'scan-error'
  | 'interrupted'
  | 'missing-blobs'

export type CheckpointRecord =
  | {
      status: 'captured'
      root: string
      session: string
      turn: string
      createdAt: number
      changes: Record<string, StoredChange>
    }
  | {
      status: 'unavailable'
      root: string
      session: string
      turn: string
      createdAt: number
      code: CheckpointUnavailableCode
      reason: string
    }

interface CheckpointManifest {
  version: typeof CHECKPOINT_SCHEMA_VERSION
  entries: CheckpointRecord[]
}

export interface RestoreJournalEntry {
  rel: string
  before: StoredFileRef | null
  after: StoredFileRef | null
}

export interface RestoreJournal {
  version: typeof CHECKPOINT_SCHEMA_VERSION
  id: string
  root: string
  session: string
  turns: string[]
  startedAt: number
  entries: RestoreJournalEntry[]
}

export interface InterruptedRestoreRecovery {
  id: string
  root: string
  status: 'rolled-back' | 'partial' | 'discarded'
  restoredFiles: string[]
  skippedFiles: string[]
  errors: string[]
}

export interface CheckpointApplyOptions {
  /** Test hook invoked right before mutating each file during apply. */
  onBeforeWrite?: (rel: string, index: number) => void | Promise<void>
}

export interface CheckpointPlan {
  files: string[]
  apply(opts?: CheckpointApplyOptions): Promise<void>
}

export interface CheckpointStoreStats {
  entries: number
  capturedEntries: number
  unavailableEntries: number
  blobCount: number
  blobBytes: number
  pendingJournals: number
}

export interface AgentCheckpointsOptions {
  storeDir?: string
  maxSnapshotBytes?: number
  maxFileBytes?: number
  maxEntries?: number
  maxEntriesPerSession?: number
  maxTotalEntries?: number
  maxAgeMs?: number
  maxStoreBytes?: number
  inMemoryStageBytes?: number
  now?: () => number
}

interface ScannedEntry {
  ref: StoredFileRef
  data?: Buffer
}

type Snapshot = Map<string, ScannedEntry>

interface PendingCapture {
  root: string
  rootKey: string
  before: Snapshot | null
  unavailable: { code: CheckpointUnavailableCode; reason: string } | null
  pinnedBlobs: Set<string>
  cancelled: boolean
  startPromise: Promise<void>
}

class CheckpointScanError extends Error {
  constructor(
    readonly code: CheckpointUnavailableCode,
    message: string
  ) {
    super(message)
  }
}

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const isRetryableRename = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

const rootKey = (root: string): string => (process.platform === 'win32' ? root.toLowerCase() : root)

const sameRef = (
  a: StoredFileRef | null | undefined,
  b: StoredFileRef | null | undefined
): boolean =>
  (!a && !b) || (!!a && !!b && a.mode === b.mode && a.size === b.size && a.hash === b.hash)

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (e) {
      if (attempt === 2 || !isRetryableRename(e)) throw e
      await new Promise((r) => setTimeout(r, 15 * (attempt + 1)))
    }
  }
}

async function writeAtomicAsync(
  file: string,
  content: string | Uint8Array,
  options?: { mode?: number }
): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, content, { ...options, flag: 'wx' })
    await renameWithRetry(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

async function nearestExistingAncestorAsync(path: string): Promise<string> {
  let existing = path
  while (dirname(existing) !== existing) {
    try {
      await lstat(existing)
      return existing
    } catch (e) {
      if (!isMissing(e)) throw e
      existing = dirname(existing)
    }
  }
  return existing
}

async function canonicalPathAsync(path: string): Promise<string> {
  const full = resolve(path)
  const existing = await nearestExistingAncestorAsync(full)
  const realExisting = await realpath(existing)
  return resolve(realExisting, relative(existing, full))
}

function validateRelPath(rel: string): string[] {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || /^[a-zA-Z]:/.test(rel)) {
    throw new Error(`Invalid checkpoint file path: ${rel}`)
  }
  const parts = rel.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Invalid checkpoint file path: ${rel}`)
  }
  return parts
}

async function checkedPathAsync(root: string, rel: string): Promise<string> {
  const parts = validateRelPath(rel)
  const full = join(root, ...parts)
  if (relative(full, await canonicalPathAsync(full))) {
    throw new Error(`File path changed: ${rel}`)
  }
  for (let parent = full; parent !== root; parent = dirname(parent)) {
    let st
    try {
      st = await lstat(parent)
    } catch (e) {
      if (isMissing(e)) continue
      throw e
    }
    if (parent === full ? !st.isFile() || st.nlink !== 1 : !st.isDirectory()) {
      throw new Error(`File path changed: ${rel}`)
    }
  }
  return full
}

async function writeCheckedAsync(
  root: string,
  rel: string,
  content: { data: Buffer; mode: number } | null
): Promise<void> {
  const full = await checkedPathAsync(root, rel)
  if (!content) {
    await rm(full, { force: true })
    return
  }
  await writeAtomicAsync(full, content.data, { mode: content.mode })
}

async function mapBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (!items.length) return
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++
      await worker(items[idx])
    }
  })
  await Promise.all(runners)
}

function isValidFileRef(v: unknown): v is StoredFileRef {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    typeof o.hash === 'string' &&
    /^[a-f0-9]{64}$/.test(o.hash) &&
    typeof o.size === 'number' &&
    Number.isFinite(o.size) &&
    o.size >= 0 &&
    typeof o.mode === 'number' &&
    Number.isFinite(o.mode)
  )
}

function isValidRecord(v: unknown): v is CheckpointRecord {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  if (
    typeof o.root !== 'string' ||
    typeof o.session !== 'string' ||
    typeof o.turn !== 'string' ||
    typeof o.createdAt !== 'number'
  ) {
    return false
  }
  if (o.status === 'unavailable') {
    return typeof o.code === 'string' && typeof o.reason === 'string'
  }
  if (o.status === 'captured' && o.changes && typeof o.changes === 'object') {
    for (const [rel, change] of Object.entries(o.changes as Record<string, unknown>)) {
      if (!rel || !change || typeof change !== 'object') return false
      const c = change as Record<string, unknown>
      if (c.before !== null && !isValidFileRef(c.before)) return false
      if (c.after !== null && !isValidFileRef(c.after)) return false
    }
    return true
  }
  return false
}

function isValidJournal(v: unknown): v is RestoreJournal {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  if (
    o.version !== CHECKPOINT_SCHEMA_VERSION ||
    typeof o.id !== 'string' ||
    typeof o.root !== 'string' ||
    typeof o.session !== 'string' ||
    !Array.isArray(o.turns) ||
    typeof o.startedAt !== 'number' ||
    !Array.isArray(o.entries)
  ) {
    return false
  }
  return o.entries.every((e) => {
    if (!e || typeof e !== 'object') return false
    const item = e as Record<string, unknown>
    return (
      typeof item.rel === 'string' &&
      (item.before === null || isValidFileRef(item.before)) &&
      (item.after === null || isValidFileRef(item.after))
    )
  })
}

/**
 * Durable per-turn source checkpoint store with SHA-256 blob deduplication, async scanning,
 * conflict detection, write-ahead restore journals, crash recovery, and bounded retention.
 */
export class AgentCheckpoints {
  private readonly storeDir?: string
  private readonly maxSnapshotBytes: number
  private readonly maxFileBytes: number
  private readonly maxEntries: number
  private readonly maxEntriesPerSession: number
  private readonly maxTotalEntries: number
  private readonly maxAgeMs: number
  private readonly maxStoreBytes: number
  private readonly inMemoryStageBytes: number
  private readonly now: () => number

  private readonly pending = new Map<string, PendingCapture>()
  private readonly inFlightFinishes = new Map<string, Set<Promise<void>>>()
  private readonly restoringRoots = new Set<string>()
  private readonly knownBlobs = new Set<string>()
  private readonly memoryBlobs = new Map<string, Buffer>()

  private entries: CheckpointRecord[] = []
  private loadPromise: Promise<void> | null = null
  private ioChain: Promise<void> = Promise.resolve()
  private recoveredOnInit: InterruptedRestoreRecovery[] = []

  constructor(opts: AgentCheckpointsOptions = {}) {
    this.storeDir = opts.storeDir
    this.maxSnapshotBytes = opts.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.maxEntriesPerSession = opts.maxEntriesPerSession ?? DEFAULT_MAX_ENTRIES_PER_SESSION
    this.maxTotalEntries = opts.maxTotalEntries ?? DEFAULT_MAX_TOTAL_ENTRIES
    this.maxAgeMs = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS
    this.maxStoreBytes = opts.maxStoreBytes ?? DEFAULT_MAX_STORE_BYTES
    this.inMemoryStageBytes = opts.inMemoryStageBytes ?? DEFAULT_IN_MEMORY_STAGE_BYTES
    this.now = opts.now ?? (() => Date.now())
  }

  private indexPath(): string {
    return join(this.storeDir!, 'index.json')
  }

  private blobsDir(): string {
    return join(this.storeDir!, 'blobs')
  }

  private blobPath(hash: string): string {
    return join(this.blobsDir(), hash.slice(0, 2), hash)
  }

  private journalsDir(): string {
    return join(this.storeDir!, 'journals')
  }

  private journalPath(id: string): string {
    return join(this.journalsDir(), `${id}.json`)
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.ioChain.then(fn, fn)
    this.ioChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async ensureReady(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromDisk()
    }
    await this.loadPromise
  }

  private async loadFromDisk(): Promise<void> {
    if (!this.storeDir) return
    try {
      const raw = await readFile(this.indexPath(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<CheckpointManifest>
      if (parsed?.version === CHECKPOINT_SCHEMA_VERSION && Array.isArray(parsed.entries)) {
        this.entries = parsed.entries.filter(isValidRecord)
      } else {
        this.entries = []
      }
    } catch (e) {
      if (!isMissing(e)) this.entries = []
    }
    this.recoveredOnInit = await this.recoverInterruptedRestoresInternal()
  }

  /** Recovers any restore journals left behind by an interrupted process and returns their outcomes. */
  async recoverInterruptedRestores(): Promise<InterruptedRestoreRecovery[]> {
    await this.ensureReady()
    const fresh = await this.recoverInterruptedRestoresInternal()
    if (this.recoveredOnInit.length > 0) {
      const combined = [...this.recoveredOnInit, ...fresh]
      this.recoveredOnInit = []
      return combined
    }
    return fresh
  }

  private async recoverInterruptedRestoresInternal(): Promise<InterruptedRestoreRecovery[]> {
    if (!this.storeDir) return []
    let names: string[]
    try {
      names = (await readdir(this.journalsDir())).filter((n) => n.endsWith('.json'))
    } catch (e) {
      if (isMissing(e)) return []
      return []
    }
    const outcomes: InterruptedRestoreRecovery[] = []
    for (const file of names) {
      const jPath = join(this.journalsDir(), file)
      let journal: RestoreJournal
      try {
        const parsed = JSON.parse(await readFile(jPath, 'utf8')) as unknown
        if (!isValidJournal(parsed)) {
          await rm(jPath, { force: true }).catch(() => undefined)
          continue
        }
        journal = parsed
      } catch {
        await rm(jPath, { force: true }).catch(() => undefined)
        continue
      }

      try {
        const st = await lstat(journal.root)
        if (!st.isDirectory()) {
          await rm(jPath, { force: true }).catch(() => undefined)
          outcomes.push({
            id: journal.id,
            root: journal.root,
            status: 'discarded',
            restoredFiles: [],
            skippedFiles: [],
            errors: []
          })
          continue
        }
      } catch {
        await rm(jPath, { force: true }).catch(() => undefined)
        outcomes.push({
          id: journal.id,
          root: journal.root,
          status: 'discarded',
          restoredFiles: [],
          skippedFiles: [],
          errors: []
        })
        continue
      }

      const restoredFiles: string[] = []
      const skippedFiles: string[] = []
      const errors: string[] = []

      for (const entry of journal.entries) {
        try {
          const current = await this.readDiskRef(journal.root, entry.rel)
          if (sameRef(current, entry.after)) continue
          if (!sameRef(current, entry.before)) {
            skippedFiles.push(entry.rel)
            continue
          }
          if (entry.after === null) {
            await writeCheckedAsync(journal.root, entry.rel, null)
          } else {
            const data = await this.readBlobVerified(entry.after)
            if (!data) {
              errors.push(`Missing rollback data for ${entry.rel}`)
              continue
            }
            await writeCheckedAsync(journal.root, entry.rel, { data, mode: entry.after.mode })
          }
          restoredFiles.push(entry.rel)
        } catch (e) {
          errors.push(`${entry.rel}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }

      await rm(jPath, { force: true }).catch(() => undefined)
      outcomes.push({
        id: journal.id,
        root: journal.root,
        status: skippedFiles.length === 0 && errors.length === 0 ? 'rolled-back' : 'partial',
        restoredFiles: restoredFiles.sort(),
        skippedFiles: skippedFiles.sort(),
        errors
      })
    }
    return outcomes
  }

  private async readDiskRef(root: string, rel: string): Promise<StoredFileRef | null> {
    const full = await checkedPathAsync(root, rel)
    let st
    try {
      st = await lstat(full)
    } catch (e) {
      if (isMissing(e)) return null
      throw e
    }
    if (!st.isFile() || st.nlink !== 1) throw new Error(`File path changed: ${rel}`)
    const data = await readFile(full)
    return { hash: sha256(data), size: data.length, mode: st.mode }
  }

  private async putBlob(hash: string, data: Buffer): Promise<void> {
    if (!this.storeDir) {
      if (!this.memoryBlobs.has(hash)) this.memoryBlobs.set(hash, Buffer.from(data))
      this.knownBlobs.add(hash)
      return
    }
    if (this.knownBlobs.has(hash)) {
      try {
        const st = await stat(this.blobPath(hash))
        if (st.isFile() && st.size === data.length) return
      } catch {
        this.knownBlobs.delete(hash)
      }
    }
    const target = this.blobPath(hash)
    await mkdir(dirname(target), { recursive: true })
    try {
      const existing = await stat(target)
      if (existing.isFile() && existing.size === data.length) {
        this.knownBlobs.add(hash)
        return
      }
    } catch (e) {
      if (!isMissing(e)) throw e
    }
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, data, { flag: 'wx' })
      try {
        await renameWithRetry(tmp, target)
      } catch (e) {
        const st = await stat(target).catch(() => null)
        if (!st?.isFile() || st.size !== data.length) throw e
        await rm(tmp, { force: true }).catch(() => undefined)
      }
      this.knownBlobs.add(hash)
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined)
      throw e
    }
  }

  private async hasBlob(ref: StoredFileRef): Promise<boolean> {
    if (!this.storeDir) {
      const buf = this.memoryBlobs.get(ref.hash)
      return !!buf && buf.length === ref.size
    }
    try {
      const st = await stat(this.blobPath(ref.hash))
      return st.isFile() && st.size === ref.size
    } catch {
      return false
    }
  }

  private async readBlobVerified(ref: StoredFileRef): Promise<Buffer | null> {
    if (!this.storeDir) {
      const buf = this.memoryBlobs.get(ref.hash)
      if (!buf || buf.length !== ref.size || sha256(buf) !== ref.hash) return null
      return buf
    }
    try {
      const data = await readFile(this.blobPath(ref.hash))
      if (data.length !== ref.size || sha256(data) !== ref.hash) return null
      return data
    } catch {
      return null
    }
  }

  private async scanAsync(
    root: string,
    opts?: {
      stageFor?: PendingCapture
      diffAgainst?: Snapshot
    }
  ): Promise<Snapshot> {
    const resolvedRoot = resolve(root)
    const canonicalRoot = await canonicalPathAsync(resolvedRoot)
    if (relative(resolvedRoot, canonicalRoot)) {
      throw new CheckpointScanError('symlink', 'The build path contains a link.')
    }

    const candidates: { rel: string; full: string; size: number; mode: number }[] = []
    let bytes = 0
    let entries = 0

    const visit = async (dir: string): Promise<void> => {
      const dirEntries = await readdir(dir, { withFileTypes: true })
      for (const entry of dirEntries) {
        const lower = entry.name.toLowerCase()
        if (
          lower.startsWith('.') ||
          lower === '__pycache__' ||
          (dir === root && EXCLUDED.has(lower))
        )
          continue
        const full = join(dir, entry.name)
        const st = await lstat(full)
        if (++entries > this.maxEntries) {
          throw new CheckpointScanError(
            'too-many-files',
            'This build has too many files for checkpoints.'
          )
        }
        if (st.isDirectory()) {
          await visit(full)
          continue
        }
        if (!st.isFile() || st.nlink !== 1) continue
        if (st.size > this.maxFileBytes) {
          throw new CheckpointScanError(
            'too-large',
            'A source file is too large for file checkpoints.'
          )
        }
        bytes += st.size
        if (bytes > this.maxSnapshotBytes) {
          throw new CheckpointScanError(
            'too-large',
            'This build is too large for file checkpoints.'
          )
        }
        const rel = relative(root, full).split(sep).join('/')
        candidates.push({ rel, full, size: st.size, mode: st.mode })
      }
    }

    await visit(root)

    const files: Snapshot = new Map()
    let stagedRamBytes = 0

    await mapBounded(candidates, SCAN_CONCURRENCY, async (item) => {
      if (opts?.stageFor?.cancelled || opts?.stageFor?.unavailable) return
      const data = await readFile(item.full)
      if (data.length > this.maxFileBytes) {
        throw new CheckpointScanError(
          'too-large',
          'A source file is too large for file checkpoints.'
        )
      }
      const ref: StoredFileRef = { hash: sha256(data), size: data.length, mode: item.mode }

      if (opts?.stageFor) {
        const alreadyStored = await this.hasBlob(ref)
        if (alreadyStored) {
          opts.stageFor.pinnedBlobs.add(ref.hash)
          files.set(item.rel, { ref })
        } else if (stagedRamBytes + data.length <= this.inMemoryStageBytes) {
          stagedRamBytes += data.length
          files.set(item.rel, { ref, data })
        } else {
          await this.putBlob(ref.hash, data)
          opts.stageFor.pinnedBlobs.add(ref.hash)
          files.set(item.rel, { ref })
        }
        return
      }

      if (opts?.diffAgainst) {
        const prev = opts.diffAgainst.get(item.rel)
        if (sameRef(prev?.ref, ref)) {
          files.set(item.rel, { ref })
        } else {
          files.set(item.rel, { ref, data })
        }
        return
      }

      files.set(item.rel, { ref })
    })

    return files
  }

  private async waitForFinishes(rKey?: string): Promise<void> {
    if (rKey) {
      while (true) {
        const set = this.inFlightFinishes.get(rKey)
        if (!set || set.size === 0) break
        await Promise.all([...set])
      }
      return
    }
    while (true) {
      const all = [...this.inFlightFinishes.values()].flatMap((s) => [...s])
      if (all.length === 0) break
      await Promise.all(all)
    }
  }

  /** Wait for all in-flight checkpoint finishes and disk writes to settle. */
  async flush(): Promise<void> {
    await this.waitForFinishes()
    await this.ioChain
  }

  /**
   * Begins capturing the pre-turn state for `thread` on `build`.
   * Pending isolation is registered synchronously before any async I/O so concurrent sends
   * on the same build immediately see each other and mark both captures unisolated.
   */
  async start(thread: string, workspace: string, build: string, isolated: boolean): Promise<void> {
    if (this.pending.has(thread)) isolated = false
    this.cancel(thread)

    let root: string
    try {
      root = buildDir(workspace, build)
    } catch {
      return
    }
    const rKey = rootKey(root)

    let unavailable: { code: CheckpointUnavailableCode; reason: string } | null = isolated
      ? null
      : { code: 'concurrent', reason: 'Another turn was running on this build.' }

    for (const other of this.pending.values()) {
      if (other.rootKey !== rKey) continue
      other.before = null
      other.unavailable = { code: 'concurrent', reason: 'Another turn was running on this build.' }
      other.pinnedBlobs.clear()
      unavailable = { code: 'concurrent', reason: 'Another turn was running on this build.' }
    }

    if (this.restoringRoots.has(rKey)) {
      unavailable = { code: 'concurrent', reason: 'A file rewind was running on this build.' }
    }

    let resolveStart!: () => void
    const startPromise = new Promise<void>((r) => {
      resolveStart = r
    })

    const capture: PendingCapture = {
      root,
      rootKey: rKey,
      before: null,
      unavailable,
      pinnedBlobs: new Set(),
      cancelled: false,
      startPromise
    }
    this.pending.set(thread, capture)

    try {
      await this.ensureReady()
      await this.waitForFinishes(rKey)
      if (capture.cancelled || this.pending.get(thread) !== capture || capture.unavailable) {
        capture.pinnedBlobs.clear()
        return
      }
      const before = await this.scanAsync(root, { stageFor: capture })
      if (capture.cancelled || this.pending.get(thread) !== capture || capture.unavailable) {
        capture.pinnedBlobs.clear()
        return
      }
      capture.before = before
    } catch (e) {
      capture.before = null
      capture.pinnedBlobs.clear()
      if (e instanceof CheckpointScanError) {
        capture.unavailable = { code: e.code, reason: e.message }
      } else {
        capture.unavailable = {
          code: 'scan-error',
          reason: e instanceof Error ? e.message : String(e)
        }
      }
    } finally {
      resolveStart()
    }
  }

  /** Whether a turn's files are recorded and wait for its end. */
  capturing(thread: string): boolean {
    return this.pending.has(thread)
  }

  /** Marks an active turn capture as unavailable (e.g. a queued follow-up overlapped the turn). */
  invalidate(thread: string, code: CheckpointUnavailableCode, reason: string): void {
    const capture = this.pending.get(thread)
    if (!capture) return
    capture.before = null
    capture.unavailable = { code, reason }
    capture.pinnedBlobs.clear()
  }

  /** Discards an active turn capture without recording a turn entry (e.g. closed or aborted turn). */
  cancel(thread: string): void {
    const capture = this.pending.get(thread)
    if (!capture) return
    capture.cancelled = true
    capture.before = null
    capture.pinnedBlobs.clear()
    this.pending.delete(thread)
  }

  /** Completes a turn capture, persisting deduplicated changed blobs and manifest entries to disk. */
  async finish(thread: string, session: string, turn: string): Promise<void> {
    const capture = this.pending.get(thread)
    if (!capture) return
    this.pending.delete(thread)

    const task = (async () => {
      try {
        await capture.startPromise
        await this.ensureReady()
        if (capture.cancelled) return

        const createdAt = this.now()
        let record: CheckpointRecord

        if (capture.unavailable || !capture.before) {
          const unavailable = capture.unavailable ?? {
            code: 'scan-error' as const,
            reason: 'Pre-turn source snapshot was not captured.'
          }
          record = {
            status: 'unavailable',
            root: capture.root,
            session,
            turn,
            createdAt,
            code: unavailable.code,
            reason: unavailable.reason
          }
        } else {
          try {
            const after = await this.scanAsync(capture.root, { diffAgainst: capture.before })
            const changes: Record<string, StoredChange> = {}
            const allPaths = new Set([...capture.before.keys(), ...after.keys()])
            const writes: Promise<void>[] = []

            for (const rel of allPaths) {
              const oldEntry = capture.before.get(rel)
              const curEntry = after.get(rel)
              if (sameRef(oldEntry?.ref, curEntry?.ref)) continue
              if (oldEntry?.data) writes.push(this.putBlob(oldEntry.ref.hash, oldEntry.data))
              if (curEntry?.data) writes.push(this.putBlob(curEntry.ref.hash, curEntry.data))
              changes[rel] = {
                before: oldEntry?.ref ?? null,
                after: curEntry?.ref ?? null
              }
            }
            await Promise.all(writes)

            record = {
              status: 'captured',
              root: capture.root,
              session,
              turn,
              createdAt,
              changes
            }
          } catch (e) {
            record = {
              status: 'unavailable',
              root: capture.root,
              session,
              turn,
              createdAt,
              code: e instanceof CheckpointScanError ? e.code : 'scan-error',
              reason: e instanceof Error ? e.message : String(e)
            }
          }
        }

        const hadPinned = capture.pinnedBlobs.size > 0
        capture.before = null
        capture.pinnedBlobs.clear()

        await this.serialize(async () => {
          const rKey = rootKey(record.root)
          this.entries = this.entries.filter(
            (e) => !(rootKey(e.root) === rKey && e.session === session && e.turn === turn)
          )
          this.entries.push(record)
          const evicted = await this.pruneInternal()
          await this.persistIndexInternal()
          if (evicted || hadPinned) await this.gcBlobsInternal()
        })
      } catch {
        capture.before = null
        capture.pinnedBlobs.clear()
      }
    })()

    let set = this.inFlightFinishes.get(capture.rootKey)
    if (!set) {
      set = new Set()
      this.inFlightFinishes.set(capture.rootKey, set)
    }
    set.add(task)
    try {
      await task
    } finally {
      set.delete(task)
      if (set.size === 0) this.inFlightFinishes.delete(capture.rootKey)
    }
  }

  /**
   * Copies checkpoint metadata for surviving turns onto a forked/rewound session.
   * Since blobs are content-addressed, aliasing reuses existing blobs with zero duplication.
   */
  async aliasSessionTurns(
    workspace: string,
    build: string,
    sourceSession: string,
    targetSession: string,
    turnPairs: readonly (readonly [sourceTurn: string, targetTurn: string])[]
  ): Promise<void> {
    if (!turnPairs.length || sourceSession === targetSession) return
    const root = buildDir(workspace, build)
    const rKey = rootKey(root)
    await this.ensureReady()
    await this.waitForFinishes(rKey)
    await this.serialize(async () => {
      let changed = false
      for (const [sourceTurn, targetTurn] of turnPairs) {
        const src = this.entries.find(
          (e) => rootKey(e.root) === rKey && e.session === sourceSession && e.turn === sourceTurn
        )
        if (!src) continue
        this.entries = this.entries.filter(
          (e) => !(rootKey(e.root) === rKey && e.session === targetSession && e.turn === targetTurn)
        )
        const clone: CheckpointRecord =
          src.status === 'captured'
            ? {
                ...src,
                session: targetSession,
                turn: targetTurn,
                changes: { ...src.changes }
              }
            : {
                ...src,
                session: targetSession,
                turn: targetTurn
              }
        this.entries.push(clone)
        changed = true
      }
      if (!changed) return
      const evicted = await this.pruneInternal()
      await this.persistIndexInternal()
      if (evicted) await this.gcBlobsInternal()
    })
  }

  /** Deletes all checkpoints belonging to a removed session and garbage-collects unused blobs. */
  async removeSession(session: string): Promise<void> {
    await this.ensureReady()
    await this.waitForFinishes()
    await this.serialize(async () => {
      const before = this.entries.length
      this.entries = this.entries.filter((e) => e.session !== session)
      if (this.entries.length === before) return
      await this.persistIndexInternal()
      await this.gcBlobsInternal()
    })
  }

  /** Describes per-turn checkpoint availability for the rewind dialog turn picker. */
  async describeTurns(
    workspace: string,
    build: string,
    session: string,
    turns: readonly string[]
  ): Promise<Record<string, AgentRewindPointCheckpoint>> {
    const out: Record<string, AgentRewindPointCheckpoint> = {}
    if (!turns.length) return out
    let root: string
    try {
      root = buildDir(workspace, build)
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      for (const turn of turns) out[turn] = { status: 'unavailable', reason }
      return out
    }
    const rKey = rootKey(root)
    await this.ensureReady()
    await this.waitForFinishes(rKey)

    for (const turn of turns) {
      const record = this.entries.find(
        (e) => rootKey(e.root) === rKey && e.session === session && e.turn === turn
      )
      if (!record) {
        out[turn] = {
          status: 'unavailable',
          reason: 'Not captured or expired.'
        }
        continue
      }
      if (record.status === 'unavailable') {
        out[turn] = {
          status: 'unavailable',
          reason: record.reason
        }
        continue
      }
      const changeEntries = Object.values(record.changes)
      let missingBlob = false
      for (const change of changeEntries) {
        if (change.before && !(await this.hasBlob(change.before))) {
          missingBlob = true
          break
        }
      }
      if (missingBlob) {
        out[turn] = {
          status: 'unavailable',
          reason: 'Stored checkpoint data is missing.'
        }
      } else {
        out[turn] = {
          status: 'available',
          changedFiles: changeEntries.length
        }
      }
    }
    return out
  }

  async plan(
    workspace: string,
    build: string,
    session: string,
    turns: string[]
  ): Promise<CheckpointPlan> {
    const root = buildDir(workspace, build)
    const rKey = rootKey(root)
    if (!turns.length) throw new Error('Choose a turn to restore.')

    await this.ensureReady()
    await this.waitForFinishes(rKey)

    if (
      this.restoringRoots.has(rKey) ||
      [...this.pending.values()].some((p) => p.rootKey === rKey)
    ) {
      throw new Error('Wait for active turns on this build to finish.')
    }

    const current = await this.scanAsync(root)
    const changes = new Map<string, StoredChange>()
    const targetTurn = turns[0]

    for (const turn of turns.toReversed()) {
      const record = this.entries.find(
        (e) => rootKey(e.root) === rKey && e.session === session && e.turn === turn
      )
      const isTarget = turn === targetTurn
      if (!record) {
        throw new Error(
          isTarget
            ? 'File checkpoint is unavailable: this turn was not captured or has expired.'
            : 'File checkpoint is unavailable: a later turn was not captured or has expired.'
        )
      }
      if (record.status === 'unavailable') {
        throw new Error(
          isTarget
            ? `File checkpoint is unavailable: ${record.reason}`
            : `File checkpoint is unavailable: a later turn could not be checkpointed (${record.reason})`
        )
      }
      for (const [rel, change] of Object.entries(record.changes)) {
        if (change.before && !(await this.hasBlob(change.before))) {
          throw new Error(
            'File checkpoint is unavailable: stored checkpoint data is missing or corrupted.'
          )
        }
        const expected = changes.has(rel)
          ? changes.get(rel)!.before
          : (current.get(rel)?.ref ?? null)
        if (!sameRef(change.after, expected)) {
          throw new Error(`A newer edit to ${rel} would be overwritten.`)
        }
        changes.set(rel, { before: change.before, after: current.get(rel)?.ref ?? null })
      }
    }

    const paths = [...changes].filter(([, c]) => !sameRef(c.before, c.after))
    for (const [rel] of paths) await checkedPathAsync(root, rel)

    return {
      files: paths.map(([rel]) => rel).sort(),
      apply: async (opts?: CheckpointApplyOptions) => {
        if (
          this.restoringRoots.has(rKey) ||
          [...this.pending.values()].some((p) => p.rootKey === rKey)
        ) {
          throw new Error('Wait for active turns on this build to finish.')
        }
        this.restoringRoots.add(rKey)
        let journalFile: string | null = null
        const applied: {
          rel: string
          beforeData: Buffer | null
          afterData: Buffer | null
          change: StoredChange
        }[] = []

        try {
          const prepared: {
            rel: string
            beforeData: Buffer | null
            afterData: Buffer | null
            change: StoredChange
          }[] = []
          for (const [rel, change] of paths) {
            let beforeData: Buffer | null = null
            if (change.before) {
              beforeData = await this.readBlobVerified(change.before)
              if (!beforeData) {
                throw new Error(
                  'File checkpoint is unavailable: stored checkpoint data is missing or corrupted.'
                )
              }
            }
            const full = await checkedPathAsync(root, rel)
            let afterData: Buffer | null = null
            if (change.after) {
              const liveSt = await lstat(full).catch((e) => {
                if (isMissing(e)) return null
                throw e
              })
              if (!liveSt?.isFile() || liveSt.nlink !== 1) {
                throw new Error(`A newer edit to ${rel} would be overwritten.`)
              }
              afterData = await readFile(full)
              const liveRef: StoredFileRef = {
                hash: sha256(afterData),
                size: afterData.length,
                mode: liveSt.mode
              }
              if (!sameRef(liveRef, change.after)) {
                throw new Error(`A newer edit to ${rel} would be overwritten.`)
              }
              await this.putBlob(change.after.hash, afterData)
            } else {
              const exists = await lstat(full).catch((e) => {
                if (isMissing(e)) return null
                throw e
              })
              if (exists) throw new Error(`A newer edit to ${rel} would be overwritten.`)
            }
            prepared.push({ rel, beforeData, afterData, change })
          }

          if (this.storeDir && prepared.length > 0) {
            const id = randomUUID()
            journalFile = this.journalPath(id)
            const journal: RestoreJournal = {
              version: CHECKPOINT_SCHEMA_VERSION,
              id,
              root,
              session,
              turns: [...turns],
              startedAt: this.now(),
              entries: prepared.map((p) => ({
                rel: p.rel,
                before: p.change.before,
                after: p.change.after
              }))
            }
            await writeAtomicAsync(journalFile, JSON.stringify(journal))
          }

          try {
            for (let i = 0; i < prepared.length; i++) {
              const item = prepared[i]
              if (opts?.onBeforeWrite) await opts.onBeforeWrite(item.rel, i)
              await writeCheckedAsync(
                root,
                item.rel,
                item.change.before && item.beforeData
                  ? { data: item.beforeData, mode: item.change.before.mode }
                  : null
              )
              applied.push(item)
            }
          } catch (e) {
            const failed: string[] = []
            for (const item of applied.reverse()) {
              try {
                await writeCheckedAsync(
                  root,
                  item.rel,
                  item.change.after && item.afterData
                    ? { data: item.afterData, mode: item.change.after.mode }
                    : null
                )
              } catch {
                failed.push(item.rel)
              }
            }
            if (failed.length) {
              throw new Error(`File rewind stopped and could not roll back: ${failed.join(', ')}`, {
                cause: e
              })
            }
            if (journalFile) {
              await rm(journalFile, { force: true }).catch(() => undefined)
              journalFile = null
            }
            throw e
          }

          if (journalFile) {
            await rm(journalFile, { force: true }).catch(() => undefined)
            journalFile = null
          }
        } finally {
          this.restoringRoots.delete(rKey)
        }
      }
    }
  }

  private async activeJournalHashes(): Promise<Set<string>> {
    const hashes = new Set<string>()
    if (!this.storeDir) return hashes
    let names: string[]
    try {
      names = (await readdir(this.journalsDir())).filter((n) => n.endsWith('.json'))
    } catch {
      return hashes
    }
    for (const name of names) {
      try {
        const parsed = JSON.parse(await readFile(join(this.journalsDir(), name), 'utf8')) as unknown
        if (!isValidJournal(parsed)) continue
        for (const entry of parsed.entries) {
          if (entry.before) hashes.add(entry.before.hash)
          if (entry.after) hashes.add(entry.after.hash)
        }
      } catch {
        // Ignore unreadable journal files during GC scan.
      }
    }
    return hashes
  }

  private async pruneInternal(): Promise<boolean> {
    const originalCount = this.entries.length
    const cutoff = this.now() - this.maxAgeMs

    let kept = this.entries.filter((e) => e.createdAt >= cutoff)

    const perSessionCount = new Map<string, number>()
    const keptPerSession: CheckpointRecord[] = []
    for (let i = kept.length - 1; i >= 0; i--) {
      const rec = kept[i]
      const key = `${rootKey(rec.root)}\0${rec.session}`
      const count = perSessionCount.get(key) ?? 0
      if (count >= this.maxEntriesPerSession) continue
      perSessionCount.set(key, count + 1)
      keptPerSession.push(rec)
    }
    kept = keptPerSession.reverse()

    if (kept.length > this.maxTotalEntries) {
      kept = kept.slice(kept.length - this.maxTotalEntries)
    }

    const blobSizeByHash = new Map<string, number>()
    const hashRefCount = new Map<string, number>()
    let totalBlobBytes = 0

    const addRef = (ref: StoredFileRef | null): void => {
      if (!ref) return
      const prev = hashRefCount.get(ref.hash) ?? 0
      hashRefCount.set(ref.hash, prev + 1)
      if (prev === 0) {
        blobSizeByHash.set(ref.hash, ref.size)
        totalBlobBytes += ref.size
      }
    }
    const dropRef = (ref: StoredFileRef | null): void => {
      if (!ref) return
      const prev = hashRefCount.get(ref.hash) ?? 0
      if (prev <= 1) {
        hashRefCount.delete(ref.hash)
        totalBlobBytes -= blobSizeByHash.get(ref.hash) ?? ref.size
        blobSizeByHash.delete(ref.hash)
      } else {
        hashRefCount.set(ref.hash, prev - 1)
      }
    }

    let capturedCount = 0
    for (const rec of kept) {
      if (rec.status !== 'captured') continue
      capturedCount++
      for (const change of Object.values(rec.changes)) {
        addRef(change.before)
        addRef(change.after)
      }
    }

    if (totalBlobBytes > this.maxStoreBytes && capturedCount > 1) {
      const surviving: CheckpointRecord[] = []
      for (const rec of kept) {
        if (rec.status === 'captured' && totalBlobBytes > this.maxStoreBytes && capturedCount > 1) {
          capturedCount--
          for (const change of Object.values(rec.changes)) {
            dropRef(change.before)
            dropRef(change.after)
          }
          continue
        }
        surviving.push(rec)
      }
      kept = surviving
    }

    this.entries = kept
    return kept.length !== originalCount
  }

  private async persistIndexInternal(): Promise<void> {
    if (!this.storeDir) return
    const manifest: CheckpointManifest = {
      version: CHECKPOINT_SCHEMA_VERSION,
      entries: this.entries
    }
    await writeAtomicAsync(this.indexPath(), JSON.stringify(manifest))
  }

  private async gcBlobsInternal(): Promise<void> {
    const live = new Set<string>()
    for (const rec of this.entries) {
      if (rec.status !== 'captured') continue
      for (const change of Object.values(rec.changes)) {
        if (change.before) live.add(change.before.hash)
        if (change.after) live.add(change.after.hash)
      }
    }
    for (const p of this.pending.values()) {
      for (const h of p.pinnedBlobs) live.add(h)
    }
    for (const h of await this.activeJournalHashes()) live.add(h)

    if (!this.storeDir) {
      for (const hash of [...this.memoryBlobs.keys()]) {
        if (!live.has(hash)) {
          this.memoryBlobs.delete(hash)
          this.knownBlobs.delete(hash)
        }
      }
      return
    }

    let prefixes: string[]
    try {
      prefixes = await readdir(this.blobsDir())
    } catch (e) {
      if (isMissing(e)) return
      return
    }
    for (const prefix of prefixes) {
      const dir = join(this.blobsDir(), prefix)
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        continue
      }
      let remaining = 0
      for (const file of files) {
        if (file.includes('.tmp')) {
          remaining++
          continue
        }
        if (live.has(file)) {
          remaining++
          continue
        }
        await rm(join(dir, file), { force: true }).catch(() => undefined)
        this.knownBlobs.delete(file)
      }
      if (remaining === 0) {
        await rmdir(dir).catch(() => undefined)
      }
    }
  }

  /** Returns diagnostics for stored checkpoints, deduplicated blobs, and pending journals. */
  async stats(): Promise<CheckpointStoreStats> {
    await this.ensureReady()
    await this.waitForFinishes()
    await this.ioChain

    let blobCount = 0
    let blobBytes = 0
    let pendingJournals = 0

    if (!this.storeDir) {
      blobCount = this.memoryBlobs.size
      for (const buf of this.memoryBlobs.values()) blobBytes += buf.length
    } else {
      try {
        const prefixes = await readdir(this.blobsDir())
        for (const prefix of prefixes) {
          const dir = join(this.blobsDir(), prefix)
          const files = await readdir(dir).catch(() => [])
          for (const file of files) {
            if (file.includes('.tmp')) continue
            const st = await stat(join(dir, file)).catch(() => null)
            if (st?.isFile()) {
              blobCount++
              blobBytes += st.size
            }
          }
        }
      } catch {
        // Store not yet initialized on disk.
      }
      try {
        pendingJournals = (await readdir(this.journalsDir())).filter((n) =>
          n.endsWith('.json')
        ).length
      } catch {
        pendingJournals = 0
      }
    }

    const capturedEntries = this.entries.filter((e) => e.status === 'captured').length
    return {
      entries: this.entries.length,
      capturedEntries,
      unavailableEntries: this.entries.length - capturedEntries,
      blobCount,
      blobBytes,
      pendingJournals
    }
  }
}
