import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { dialog, shell } from 'electron'
import { z } from 'zod'
import {
  BridgeCallSchema,
  HytalePatchlineSchema,
  JobSpecSchema,
  NewBuildNameSchema,
  SchematicChooseSchema,
  SchematicCommitSchema,
  SchematicInspectSchema,
  SiteSaveMetaSchema,
  ImportRequestSchema
} from '@shared/api'
import {
  ALL_BUILD_AREAS,
  archiveBuild,
  buildDir,
  deleteVersion,
  draftPatchline,
  isPrefabFile,
  listBuilds,
  outSize,
  parseBuildVersionPath,
  projectPatchline,
  renameBuild
} from '../workspace/projects'
import { toolPath, writeAtomic } from '../workspace/paths'
import { getSettings, projectSettings, pythonEnv, resolved } from '../app/settings'
import { listWorlds, savesDirs } from '../workspace/site'
import { inspectWorld } from '../world/world-reader'
import { readSiteMeta, saveSiteMeta, updateBuildOrigin } from '../world/site-meta'
import { command, installedGit } from '../runtime/runtime'
import { bootstrapWorkspace, createBuild, noLinks } from '../workspace/workspace'
import { hasSchematicParts, requireSchematicEngine } from '../workspace/schematic-import'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

/** The workspace folder, builds, schematic imports, build jobs, the engine bridge and world saves. */
export function registerWorkspace(ctx: IpcContext, handle: Handle): void {
  const {
    state,
    broadcast,
    jobs,
    bridge,
    partsBridge,
    versionBridges,
    bridgeFor,
    projects,
    workspaceReady,
    imports,
    schematicImports,
    workspaceOperation,
    buildOperation,
    buildIdle,
    agent,
    variants,
    availability,
    saveSettings,
    idle,
    trash
  } = ctx
  const none = z.undefined()
  handle('workspace:open', none, async () => {
    const error = await shell.openPath(resolved().workspace)
    if (error) throw new Error(error)
  })
  handle('workspace:pick', z.string(), async (defaultPath) => {
    const result = await dialog.showOpenDialog(state.win!, {
      title: 'Select a folder',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })
  handle('workspace:state', none, () => imports.state)
  handle('workspace:cancel', none, () => imports.cancel())
  handle('workspace:bootstrap', none, () =>
    workspaceOperation(async () => {
      if (!resolved().workspace) throw new Error('Select and save a workspace first')
      await bootstrapWorkspace(resolved().workspace, resolved().git)
    })
  )
  handle('workspace:preview', ImportRequestSchema, (request) =>
    workspaceOperation(() => imports.preview(request))
  )
  handle('workspace:recover', z.string().min(1), (destination) =>
    workspaceOperation(() => imports.recover(destination))
  )
  handle('workspace:import', z.uuid(), (id) =>
    workspaceOperation(async () => {
      if (!installedGit(resolved().git)) throw new Error('Install Git in Settings before importing')
      const destination = await imports.run(id)
      try {
        await bootstrapWorkspace(destination, resolved().git)
        saveSettings({ ...getSettings(), workspace: destination }, true)
      } catch (e) {
        throw new Error(
          `Files imported to ${destination}, but workspace activation failed. Files are preserved; select that workspace in Settings and retry Git initialization. ${e}`,
          { cause: e }
        )
      }
      return destination
    })
  )
  handle(
    'builds:create',
    z.union([
      NewBuildNameSchema,
      z.object({ name: NewBuildNameSchema, patchline: HytalePatchlineSchema.optional() })
    ]),
    (input) =>
      buildOperation(() => {
        const { name, patchline } = typeof input === 'string' ? { name: input } : input
        const s = resolved(getSettings(), patchline ?? getSettings().patchline)
        return createBuild(s, name, pythonEnv(s))
      })
  )
  handle(
    'builds:upgrade',
    z.object({ name: z.string(), patchline: HytalePatchlineSchema }),
    ({ name, patchline }) =>
      buildOperation(async () => {
        buildIdle(name)
        const { workspace } = resolved()
        const previous = projectPatchline(workspace, name)
        if (patchline === previous) throw new Error(`This project already uses ${previous}`)
        const dir = buildDir(workspace, name)
        const file = join(dir, 'hytale.json')
        await noLinks(file)
        const s = resolved(getSettings(), patchline)
        const result = await command(
          s.python,
          [join(dir, 'build.py'), 'check', '--validate-target'],
          {
            cwd: workspace,
            env: pythonEnv(s),
            timeout: 120000
          }
        )
        if (!result.includes('Hytale target validated'))
          throw new Error(
            'This project needs the standard hyb.cli.run build entry point to change version'
          )
        if (projectPatchline(workspace, name) !== previous)
          throw new Error('The project target changed during validation. Try again.')
        await noLinks(file)
        buildIdle(name) // work may have started during validation
        // keep the engine's other fields (version, blockIdVersion, assetPacks)
        const meta = existsSync(file)
          ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
          : {}
        writeAtomic(file, JSON.stringify({ ...meta, patchline }) + '\n')
        // live sessions were started for the old patchline; they stay resumable
        agent.closeBuild(name)
        variants.park((build) => build === name)
      })
  )
  handle('schematic:choose', SchematicChooseSchema, ({ build, patchline }) =>
    schematicImports.choose(build, patchline)
  )
  handle('schematic:inspect', SchematicInspectSchema, (arg) => schematicImports.inspect(arg))
  handle('schematic:commit', SchematicCommitSchema, async (arg) => {
    if (arg.name) await availability.require('newBuild')
    return buildOperation(async () => {
      const target = schematicImports.buildOf(arg.id)
      if (target) buildIdle(target)
      const result = await schematicImports.commit(arg)
      if (result.part)
        jobs.run(
          { build: result.build, part: 'proto', name: result.part, noRender: true },
          projectSettings(result.build)
        )
      return result
    })
  })
  handle('schematic:cancel', z.uuid(), (id) => schematicImports.cancel(id))
  handle('builds:list', none, () => listBuilds(resolved().workspace))
  handle('builds:deleteVersion', z.string(), async (path) => {
    const build = parseBuildVersionPath(path)?.build ?? path.split('/').slice(1, -2).join('/')
    idle(build)
    await deleteVersion(resolved().workspace, path, trash)
    await projects.notifyBuild(resolved().workspace, build, ['summary', 'out'])
  })
  handle(
    'builds:rename',
    z.object({ name: z.string(), to: NewBuildNameSchema }),
    async ({ name, to }) => {
      idle(name)
      const renamed = await renameBuild(resolved().workspace, name, to)
      await projects.notifyBuild(resolved().workspace, renamed, ['summary'])
      return renamed
    }
  )
  // the watcher holds handles on Windows, so folder moves pause it
  handle('builds:archive', z.string(), async (name) => {
    buildIdle(name)
    await projects.dispose()
    let archived = false
    try {
      const target = await archiveBuild(resolved().workspace, name, trash)
      archived = true
      return target
    } finally {
      void projects.watch(resolved().workspace)
      broadcast(
        'builds:changed',
        archived
          ? {
              kind: 'delta',
              changes: [
                {
                  build: name,
                  summary: null,
                  areas: [...ALL_BUILD_AREAS],
                  events: ['ipc']
                }
              ]
            }
          : { kind: 'full', reason: 'watcher-recovery' }
      )
    }
  })
  handle('builds:outSize', z.string(), (name) => outSize(resolved().workspace, name))
  handle('jobs:run', JobSpecSchema, async (spec) => {
    let s: ReturnType<typeof resolved>
    if (spec.part === 'dump') {
      const ws = resolved().workspace
      buildDir(ws, spec.build)
      if (!isPrefabFile(spec.path))
        throw new Error(`Dump target must be a .prefab.json or .lpf file: ${spec.path}`)
      toolPath(ws, spec.path)
      s = resolved(getSettings(), draftPatchline(ws, spec.path))
    } else {
      s = projectSettings(spec.build)
      if (await hasSchematicParts(s.workspace, spec.build))
        await requireSchematicEngine(s, pythonEnv(s))
      if (s.workspace !== resolved().workspace || s.python !== resolved().python)
        throw new Error('Settings changed. Start the job again.')
      if (s.patchline !== projectSettings(spec.build).patchline)
        throw new Error('The project Hytale patchline changed. Start the job again.')
    }
    workspaceReady()
    return jobs.run(spec, s)
  })
  handle('jobs:cancel', z.number().int(), (id) => jobs.cancel(id))
  handle('jobs:list', none, () => jobs.list())
  handle('site:worlds', none, () => {
    const s = resolved()
    return listWorlds(savesDirs(s.hytaleHome, s.patchline, s.saves))
  })
  handle('site:pick', none, async () => {
    const s = resolved()
    const r = await dialog.showOpenDialog(state.win!, {
      title: 'Choose a Hytale world folder (Saves/<save>/universe/worlds/<world>)',
      defaultPath: savesDirs(s.hytaleHome, s.patchline, s.saves)[0],
      properties: ['openDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('site:inspect', z.string().min(1), (worldPath) => inspectWorld(worldPath))
  handle('site:readMeta', z.string().min(1), (build) => readSiteMeta(resolved().workspace, build))
  handle(
    'site:saveMeta',
    SiteSaveMetaSchema,
    async ({ build, placement, updateBuildOrigin: sync }) => {
      const { workspace } = resolved()
      await saveSiteMeta(workspace, build, placement)
      const originUpdated = sync
        ? await updateBuildOrigin(workspace, build, placement.origin)
        : false
      return { originUpdated }
    }
  )
  handle('bridge:call', BridgeCallSchema, ({ method, params, requestId, patchline }) =>
    bridgeFor(method, patchline).call(
      method,
      params,
      requestId ? (progress) => broadcast('bridge:progress', { requestId, progress }) : undefined
    )
  )
  handle('bridge:log', none, () => [
    ...bridge.log.slice(-100),
    ...partsBridge.log.slice(-100),
    ...[...versionBridges.values()].flatMap((b) => b.log.slice(-100))
  ])
}
