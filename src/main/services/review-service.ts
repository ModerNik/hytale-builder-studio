// Shared application service for review rounds, pending reviews and DESIGN.md process-log mutations.
// Transport layers (IPC, companion MCP, embedded agents, tests/CLI) own their own transport
// validation, availability and permission checks, then delegate business logic here.
import { readFile } from 'fs/promises'
import { join, posix } from 'path'
import type { BuildChangeArea, ReviewRequest, ReviewRound, SavedRound } from '@shared/api'
import { toolPath } from '../workspace/paths'
import { buildDir, listBuilds } from '../workspace/projects'
import {
  appendDesignEntry,
  listRounds as listBuildRounds,
  ReviewQueue,
  saveRound as persistRound,
  writeDesign as persistDesign
} from '../workspace/review'
import { formatResultsTable } from '../workspace/ship'

export interface RequestReviewInput {
  build: string
  question: string
  variants: readonly string[]
  parts?: readonly string[]
}

export interface SaveReviewInput {
  round: ReviewRound
  requestId: string | null
}

export interface WriteDesignInput {
  build: string
  base: string
  md: string
}

export interface LogRoundInput {
  build: string
  markdown: string
}

export interface AppendResultsInput {
  build: string
  title: string
  rows: [string, string][]
}

export interface LoggedDesignEntry {
  build: string
  path: string
}

export interface ReviewServiceDeps {
  workspace(): string
  /** Existing queue to share across transports; creates an internal ReviewQueue when omitted. */
  queue?: ReviewQueue
  /** Resolves repo-relative `.prefab.json` / `.lpf` paths for a build; defaults to scanning builds/. */
  listVersions?(workspace: string, build: string): Promise<string[]>
  /** Used when `queue` is not injected. */
  onReviewRequest?(req: ReviewRequest): void
  /** Used when `queue` is not injected. */
  onReviewClosed?(id: string): void
  /** Notifies observers (e.g. renderer delta events) after persisted review/DESIGN.md mutations. */
  onBuildChanged?(
    workspace: string,
    build: string,
    areas: readonly BuildChangeArea[]
  ): void | Promise<void>
}

/** Validates that a logged round gist begins with a level-3 markdown heading and returns the trimmed entry. */
export function assertRoundHeading(markdown: string): string {
  const trimmed = markdown.trim()
  if (!/^###\s/.test(trimmed)) {
    throw new Error('markdown must start with a "### " heading')
  }
  return trimmed
}

/**
 * Resolves review variant stems (e.g. `tower_A`) or repo-relative `.prefab.json` / `.lpf` paths
 * against a build's actual version list, rejecting any missing variant.
 */
export function resolveReviewVariants(
  build: string,
  variants: readonly string[],
  available: readonly string[]
): string[] {
  const paths = variants.map((v) =>
    v.includes('/')
      ? v
      : (available.find(
          (p) =>
            p === `builds/${build}/out/${v}.prefab.json` || p === `builds/${build}/out/${v}.lpf`
        ) ?? `builds/${build}/out/${v}.prefab.json`)
  )
  const missing = paths.filter((p) => !available.includes(p))
  if (missing.length) {
    throw new Error(`not in builds/${build}/out: ${missing.join(', ')}`)
  }
  return paths
}

async function defaultListVersions(workspace: string, build: string): Promise<string[]> {
  const found = (await listBuilds(workspace)).find((b) => b.name === build)
  if (!found) throw new Error(`no build ${build}`)
  return found.versions.map((v) => {
    toolPath(workspace, v.path)
    return v.path
  })
}

/**
 * Transport-agnostic application service consolidating review rounds, pending review coordination,
 * and serialized `DESIGN.md` updates across IPC, companion MCP, embedded agents, and tests.
 */
export class ReviewService {
  readonly queue: ReviewQueue

  constructor(private readonly deps: ReviewServiceDeps) {
    this.queue =
      deps.queue ?? new ReviewQueue((req) => deps.onReviewRequest?.(req), deps.onReviewClosed)
  }

  private requireWorkspace(): string {
    const repo = this.deps.workspace()
    if (!repo) throw new Error('Choose a writable workspace')
    return repo
  }

  private assertBuildInsideWorkspace(repo: string, build: string): string {
    const dir = buildDir(repo, build)
    toolPath(repo, posix.join('builds', build))
    return dir
  }

  async listVersions(build: string): Promise<string[]> {
    const repo = this.requireWorkspace()
    if (this.deps.listVersions) {
      return this.deps.listVersions(repo, build)
    }
    return defaultListVersions(repo, build)
  }

  async listRounds(build: string): Promise<ReviewRound[]> {
    const repo = this.requireWorkspace()
    this.assertBuildInsideWorkspace(repo, build)
    return listBuildRounds(repo, build)
  }

  pendingReviews(): ReviewRequest[] {
    return this.queue.list()
  }

  askReview(req: Omit<ReviewRequest, 'id'>, signal?: AbortSignal): Promise<SavedRound | null> {
    return this.queue.ask(req, signal)
  }

  async requestReview(input: RequestReviewInput, signal?: AbortSignal): Promise<SavedRound | null> {
    const have = await this.listVersions(input.build)
    const variants = resolveReviewVariants(input.build, input.variants, have)
    return this.queue.ask(
      {
        build: input.build,
        question: input.question,
        variants,
        parts: [...(input.parts ?? [])]
      },
      signal
    )
  }

  async saveRound({ round, requestId }: SaveReviewInput): Promise<SavedRound> {
    const repo = this.requireWorkspace()
    this.assertBuildInsideWorkspace(repo, round.build)
    const prefix = `${posix.join('builds', round.build)}/`
    for (const rel of [
      ...round.files.flatMap((f) => [f.path, f.sheet]),
      ...round.pins.map((p) => ('sheet' in p ? p.sheet : null))
    ]) {
      if (!rel) continue
      if (!rel.startsWith(prefix)) throw new Error(`${rel} is not in ${prefix}`)
      toolPath(repo, rel)
    }
    const saved = await persistRound(repo, round)
    if (requestId) this.queue.answer(requestId, saved)
    await this.deps.onBuildChanged?.(repo, round.build, ['summary', 'design', 'review'])
    return saved
  }

  cancelReview(requestId: string): void {
    this.queue.answer(requestId, null)
  }

  async readDesign(build: string): Promise<string> {
    const repo = this.requireWorkspace()
    const dir = this.assertBuildInsideWorkspace(repo, build)
    toolPath(repo, posix.join('builds', build, 'DESIGN.md'))
    return readFile(join(dir, 'DESIGN.md'), 'utf8').catch(() => '')
  }

  async writeDesign({ build, base, md }: WriteDesignInput): Promise<void> {
    const repo = this.requireWorkspace()
    this.assertBuildInsideWorkspace(repo, build)
    toolPath(repo, posix.join('builds', build, 'DESIGN.md'))
    await persistDesign(repo, build, base, md)
    await this.deps.onBuildChanged?.(repo, build, ['summary', 'design'])
  }

  async logRound({ build, markdown }: LogRoundInput): Promise<LoggedDesignEntry> {
    const trimmed = assertRoundHeading(markdown)
    const repo = this.requireWorkspace()
    this.assertBuildInsideWorkspace(repo, build)
    toolPath(repo, posix.join('builds', build, 'DESIGN.md'))
    const path = await appendDesignEntry(repo, build, trimmed)
    await this.deps.onBuildChanged?.(repo, build, ['summary', 'design'])
    return { build, path }
  }

  async appendResults({ build, title, rows }: AppendResultsInput): Promise<LoggedDesignEntry> {
    const repo = this.requireWorkspace()
    this.assertBuildInsideWorkspace(repo, build)
    toolPath(repo, posix.join('builds', build, 'DESIGN.md'))
    const path = await appendDesignEntry(repo, build, formatResultsTable(title, rows))
    await this.deps.onBuildChanged?.(repo, build, ['summary', 'design'])
    return { build, path }
  }
}
