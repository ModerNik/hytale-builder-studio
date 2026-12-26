import { isAbsolute, resolve } from 'path'
import { z } from 'zod'
import { SitePlacementSchema, type WorldInfo } from '@shared/api'
import {
  boxDimensions,
  buildBoxFromOrigin,
  computeGroundStats,
  normalizeBox,
  originFromArea,
  type Box2D,
  type GroundStats,
  type Vec3
} from '@shared/placement'
import { decodeLowresTile, NO_HEIGHT, type LowresTileData } from '@shared/world-tiles'
import { resolveReviewVariants } from '../../services/review-service'
import { toolPath } from '../../workspace/paths'
import { buildDir } from '../../workspace/projects'
import { saveSiteMeta, updateBuildOrigin } from '../../world/site-meta'
import { inspectWorld } from '../../world/world-reader'
import { toExactArrayBuffer } from '../../world/world-worker-pool'
import { defineTool, text, type BuildDeps, type StudioTool } from '../studio-tool'

const MAX_SIDE = 2048 // SITE_MAX of the engine's hyb/bridge.py

// not z.tuple: its JSON schema has no `items`, which some model APIs refuse
const Area = z.array(z.int32()).length(4)
const Origin = z.array(z.int32()).length(3)

function checkedBox(area: number[]): Box2D {
  const box = normalizeBox(area as Box2D)
  if (Math.max(...boxDimensions(box)) > MAX_SIDE)
    throw new Error(`the area is too big: at most ${MAX_SIDE} blocks a side`)
  return box
}

async function openWorld(build: BuildDeps, world: string): Promise<WorldInfo> {
  if (!isAbsolute(world))
    throw new Error(`world must be the full path of a world folder (see list_worlds): ${world}`)
  // opening a network path signs in to that machine, and inspect_world asks nobody first
  if (/^[\\/]{2}/.test(world) && !(await build.worlds()).some((w) => w.path === world))
    throw new Error(`a world on a network path must be one from list_worlds: ${world}`)
  return inspectWorld(resolve(world))
}

/** Top-block heights over the box; emptyPercent: columns with no generated chunk (or only void). */
async function readGround(
  build: BuildDeps,
  world: string,
  box: Box2D,
  signal?: AbortSignal
): Promise<{ ground: GroundStats | null; emptyPercent: number }> {
  const { cache } = build.settings()
  const tiles = new Map<string, LowresTileData>()
  const reads: Promise<void>[] = []
  for (let rx = box[0] >> 9; rx <= box[2] >> 9; rx++)
    for (let rz = box[1] >> 9; rz <= box[3] >> 9; rz++)
      reads.push(
        build.terrain.readLowres(world, 'overworld', rx, rz, cache, signal).then((bytes) => {
          if (bytes) tiles.set(`${rx},${rz}`, decodeLowresTile(toExactArrayBuffer(bytes)))
        })
      )
  await Promise.all(reads)
  let columns = 0
  let empty = 0
  const ground = computeGroundStats(box, (x, z) => {
    columns++
    const tile = tiles.get(`${x >> 9},${z >> 9}`)
    const y = tile
      ? tile.surfaceY[
          Math.floor((z & 511) / tile.step) * tile.grid + Math.floor((x & 511) / tile.step)
        ]
      : NO_HEIGHT
    if (y !== NO_HEIGHT) return y
    empty++
    return null
  })
  return { ground, emptyPercent: Math.round((100 * empty) / columns) }
}

/** World blocks [x1, z1, x2, z2] around the generated 512-block tiles, or null when there are none. */
function covered(regions: [number, number][]): Box2D | null {
  if (!regions.length) return null
  const xs = regions.map(([rx]) => rx)
  const zs = regions.map(([, rz]) => rz)
  return [
    Math.min(...xs) * 512,
    Math.min(...zs) * 512,
    Math.max(...xs) * 512 + 511,
    Math.max(...zs) * 512 + 511
  ]
}

export const locationTools: StudioTool[] = [
  defineTool({
    name: 'list_worlds',
    mcpName: 'list_worlds',
    description: 'The Hytale worlds on this computer: name (<save> / <world>) and path.',
    shape: {},
    async run(d) {
      await d.build.ready('browse')
      return text(await d.build.worlds())
    }
  }),
  defineTool({
    name: 'inspect_world',
    mcpName: 'inspect_world',
    description:
      'A Hytale world: name, spawn, player position and covers, the block bounds [x1, z1, x2, z2] of its generated chunks. ' +
      'With area ([x1, z1, x2, z2] in blocks, at most 2048 a side) also its ground: min, max and median y of the top block, ' +
      'and emptyPercent, the share with no generated chunk. world: a path from list_worlds.',
    shape: { world: z.string(), area: Area.optional() },
    async run(d, { world, area }, signal) {
      await d.build.ready('browse')
      const box = area && checkedBox(area)
      const info = await openWorld(d.build, world)
      return text({
        name: info.name,
        path: info.path,
        spawn: info.spawn,
        player: info.player,
        covers: covered(info.regions.overworld),
        ...(box && { area: { box, ...(await readGround(d.build, info.path, box, signal)) } })
      })
    }
  }),
  defineTool({
    name: 'save_location',
    mcpName: 'save_location',
    description:
      'Save where a build sits in a Hytale world, like "Save location" on the Location screen: writes data/site.json, ' +
      'data/terrain.npz and ORIGIN in build.py. Only when the user asks for it. ' +
      'Before the build has a version, pass area ([x1, z1, x2, z2] in blocks): the origin becomes its north-west corner, ' +
      'one block above the median ground. With a version, pass origin ([x, y, z], the lowest north-west corner) and ' +
      'optionally rotation; version: a file stem in builds/<build>/out/ or a repo-relative .prefab.json or .lpf path, default the newest. ' +
      'world: a path from list_worlds. margin: blocks of terrain kept around the box, default 48. ' +
      'If terrain.npz already exists nothing is saved: ask the user, then call again with overwrite: true.',
    shape: {
      build: z.string(),
      world: z.string(),
      area: Area.optional(),
      origin: Origin.optional(),
      rotation: z.literal([0, 90, 180, 270]).optional(),
      version: z.string().optional(),
      margin: z.int32().min(0).optional(),
      overwrite: z.boolean().optional()
    },
    requiresApproval: true,
    async run(
      d,
      { build, world, area, origin, rotation = 0, version, margin = 48, overwrite = false },
      signal
    ) {
      await d.build.ready('browse')
      const { workspace } = d.build.settings()
      buildDir(workspace, build)
      toolPath(workspace, `builds/${build}/data/terrain.npz`)

      if (!origin && version) throw new Error('version needs an origin [x, y, z]')
      if (!origin && !area) throw new Error('pass an area [x1, z1, x2, z2] or an origin [x, y, z]')
      const areaBox = area && checkedBox(area)
      const versions = origin ? await d.build.versions(build) : []
      const versionPath = version
        ? resolveReviewVariants(build, [version], versions)[0]
        : versions[0]
      if (!versionPath && !areaBox)
        throw new Error(`${build} has no version yet: pass an area [x1, z1, x2, z2] instead`)

      const info = await openWorld(d.build, world)
      d.build.runtimeIdle()
      await d.build.ready('engine')
      d.build.runtimeIdle()

      let box = areaBox!
      if (versionPath) {
        const { shape } = await d.build.bridge(build, 'layer', { path: versionPath, y: 0 })
        box = checkedBox(buildBoxFromOrigin(origin as Vec3, shape, rotation))
      }
      const { ground, emptyPercent } = await readGround(d.build, info.path, box, signal)
      if (!versionPath && !ground)
        throw new Error('the area has no generated chunks, so its ground height is unknown')

      const placement = SitePlacementSchema.parse({
        version: 1,
        world: info.path,
        dimension: 'overworld', // the only one a Hytale world has
        mode: versionPath ? 'build' : 'area',
        box,
        areaBox,
        origin: versionPath ? origin : originFromArea(box, ground!.median),
        rotation,
        margin,
        versionPath,
        ground: ground ?? undefined
      })
      signal?.throwIfAborted()

      const terrain = await d.build.bridge(build, 'site_terrain', {
        world: info.path,
        box,
        build,
        margin,
        overwrite
      })
      if (terrain.exists)
        return text(
          `Nothing was saved: builds/${build}/data/terrain.npz already exists. Ask the user whether to replace it, ` +
            'and if they agree call save_location again with overwrite: true.'
        )
      await saveSiteMeta(workspace, build, placement)
      const originUpdated = await updateBuildOrigin(workspace, build, placement.origin)
      d.build.broadcast('site:saved', { build, placement })
      return text({ build, ...placement, emptyPercent, originUpdated })
    }
  })
]
