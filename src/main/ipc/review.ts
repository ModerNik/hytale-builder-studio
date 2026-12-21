import { shell } from 'electron'
import { existsSync } from 'fs'
import { isAbsolute, join, relative, resolve } from 'path'
import { z } from 'zod'
import { HytaleExportDestinationSchema, ReviewRoundSchema } from '@shared/api'
import { buildDir, createBuildDeltaEvent } from '../workspace/projects'
import { readFile } from 'fs/promises'
import { listRounds, saveRound, writeDesign } from '../workspace/review'
import { projectSettings, resolved } from '../app/settings'
import { configuredExportDestination, resolveActiveExportDir } from '../app/locations'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import {
  appendResults,
  commitBuild,
  finalizeStaged,
  resolveExportDestination,
  validateExportDir
} from '../workspace/ship'
import { under } from '../workspace/paths'
import { installedGit } from '../runtime/runtime'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

/** Review rounds, the design log and export. */
export function registerReview(ctx: IpcContext, handle: Handle): void {
  const { broadcast, jobs, reviews, idle } = ctx
  const exportedPaths = new Set<string>()
  const none = z.undefined()
  handle('review:list', z.string(), (build) => listRounds(resolved().workspace, build))
  handle(
    'review:save',
    z.object({ round: ReviewRoundSchema, requestId: z.string().nullable() }),
    async ({ round, requestId }) => {
      const repo = resolved().workspace
      const saved = await saveRound(repo, round)
      if (requestId) reviews.answer(requestId, saved)
      broadcast(
        'builds:changed',
        await createBuildDeltaEvent(repo, round.build, ['summary', 'design', 'review'])
      )
      return saved
    }
  )
  handle('review:cancel', z.string(), (id) => reviews.answer(id, null))
  handle('review:pending', none, () => reviews.list())
  handle('design:read', z.string(), (build) =>
    readFile(join(buildDir(resolved().workspace, build), 'DESIGN.md'), 'utf8').catch(() => '')
  )
  handle(
    'design:write',
    z.object({ build: z.string(), base: z.string(), md: z.string() }),
    async (a) => {
      const repo = resolved().workspace
      await writeDesign(repo, a.build, a.base, a.md)
      broadcast('builds:changed', await createBuildDeltaEvent(repo, a.build, ['summary', 'design']))
    }
  )
  handle('design:reveal', z.string(), (build) => {
    const dir = buildDir(resolved().workspace, build)
    const file = join(dir, 'DESIGN.md')
    if (existsSync(file)) shell.showItemInFolder(file)
    else void shell.openPath(dir)
  })
  handle(
    'ship:finalize',
    z.object({
      job: z.number().int(),
      targetDir: z.string().min(1).optional(),
      destination: HytaleExportDestinationSchema.optional()
    }),
    async ({ job, targetDir, destination }) => {
      const j = jobs.list().find((j) => j.id === job)
      const copied = j?.events.find((e) => e.event === 'copied')
      if (!j?.staging || j.state !== 'done' || copied?.event !== 'copied')
        throw new Error(`job ${job} is not a finished ship build`)
      if ((j.patchline ?? DEFAULT_HYTALE_PATCHLINE) !== projectSettings(j.spec.build).patchline)
        throw new Error('Build again for the project’s current Hytale patchline before exporting')
      let target: string
      if (destination) {
        target = (await resolveExportDestination(destination)).targetRoot
      } else if (targetDir) {
        target = await validateExportDir(targetDir)
      } else {
        const configured = configuredExportDestination(resolved())
        if (!configured) throw new Error('Choose an export destination in Settings → Hytale')
        target = (await resolveExportDestination(configured)).targetRoot
      }
      const staged = isAbsolute(copied.path) ? copied.path : join(resolved().workspace, copied.path)
      const dest = finalizeStaged(staged, j.staging, target)
      exportedPaths.add(resolve(dest))
      if (exportedPaths.size > 50) exportedPaths.delete(exportedPaths.values().next().value!)
      return dest
    }
  )
  handle(
    'ship:results',
    z.object({
      build: z.string(),
      title: z.string().min(1),
      rows: z.array(z.tuple([z.string(), z.string()]))
    }),
    async (a) => {
      const repo = resolved().workspace
      await appendResults(repo, a.build, a.title, a.rows)
      broadcast('builds:changed', await createBuildDeltaEvent(repo, a.build, ['summary', 'design']))
    }
  )
  handle('ship:commit', z.object({ build: z.string(), message: z.string().min(1) }), (a) => {
    idle(a.build)
    return commitBuild(
      resolved().workspace,
      a.build,
      a.message,
      installedGit(resolved().git) || 'git'
    )
  })
  handle('ship:reveal', z.string().min(1), (path) => {
    if (!isAbsolute(path)) throw new Error('Reveal path must be absolute')
    const full = resolve(path)
    const activeExport = resolveActiveExportDir(resolved())
    const inExport = !!activeExport && !!under(activeExport, relative(resolve(activeExport), full))
    if (!exportedPaths.has(full) && !inExport)
      throw new Error('Only exported prefab files can be revealed')
    if (!existsSync(full)) throw new Error(`File not found: ${path}`)
    shell.showItemInFolder(full)
  })
}
