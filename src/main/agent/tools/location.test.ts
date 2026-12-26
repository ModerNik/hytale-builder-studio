import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorldDimension } from '@shared/api'
import {
  encodeLowresTile,
  LOWRES_CELLS,
  LOWRES_GRID,
  LOWRES_STEP,
  NO_HEIGHT
} from '@shared/world-tiles'
import type { McpDeps } from '../studio-tool'
import { locationTools } from './location'

const VERSION = 'builds/keep/out/v2.prefab.json'
const BUILD_PY = 'import hyb\nORIGIN = (0, 0, 0)  # world\nSIZE = 5\n'

let root: string
let workspace: string
let world: string
let versions: string[]
let terrainExists: boolean
let heights: Record<string, number> // "rx,rz" -> flat ground of that 512-block tile

const ready = vi.fn(async () => {})
const runtimeIdle = vi.fn()
const broadcast = vi.fn()
const bridge = vi.fn(async (_build: string, method: string, params: { overwrite?: boolean }) =>
  method === 'layer'
    ? { shape: [20, 12, 30], y: 0, states: [], cells: [] }
    : { exists: terrainExists && !params.overwrite, path: 'terrain.npz' }
)
const readLowres = vi.fn(async (_world: string, _dim: WorldDimension, rx: number, rz: number) => {
  const y = heights[`${rx},${rz}`]
  if (y === undefined) return null
  const surfaceY = new Int16Array(LOWRES_CELLS).fill(y)
  // the tile's first 2 x 2 blocks stand out, and its last ones have no chunk
  surfaceY[0] = y + 5
  surfaceY[LOWRES_CELLS - 1] = NO_HEIGHT
  return encodeLowresTile({
    rx,
    rz,
    step: LOWRES_STEP,
    grid: LOWRES_GRID,
    palette: [],
    surfaceY,
    oceanFloorY: surfaceY,
    topBlock: new Uint16Array(LOWRES_CELLS),
    flags: new Uint8Array(LOWRES_CELLS)
  })
})

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const deps = {
    build: {
      settings: () => ({ workspace, cache: join(root, 'cache') }),
      ready,
      runtimeIdle,
      versions: async () => versions,
      worlds: async () => [{ name: 'Meadow / default', path: world }],
      terrain: { readLowres },
      bridge,
      broadcast
    }
  } as unknown as McpDeps
  const tool = locationTools.find((t) => t.name === name)!
  return (await tool.run(deps, args)).content[0].text
}
const save = (args: Record<string, unknown>): Promise<string> =>
  call('save_location', { build: 'keep', world, ...args })

const file = (rel: string): string => join(workspace, 'builds/keep', rel)
const siteJson = (): unknown => JSON.parse(readFileSync(file('data/site.json'), 'utf8'))
const nothingSaved = (): void => {
  expect(existsSync(file('data/site.json'))).toBe(false)
  expect(readFileSync(file('build.py'), 'utf8')).toBe(BUILD_PY)
  expect(broadcast).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  root = mkdtempSync(join(tmpdir(), 'bs-location-'))
  workspace = join(root, 'workspace')
  world = join(root, 'Meadow/universe/worlds/default')
  mkdirSync(file('data'), { recursive: true })
  writeFileSync(file('build.py'), BUILD_PY)
  mkdirSync(join(world, 'chunks'), { recursive: true })
  writeFileSync(join(world, 'chunks/-1.0.region.bin'), 'x')
  writeFileSync(join(world, 'chunks/0.0.region.bin'), 'x')
  versions = []
  terrainExists = false
  heights = { '-1,0': 60, '0,0': 70 }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('inspect_world', () => {
  it('lists the worlds and sums up one of them', async () => {
    expect(JSON.parse(await call('list_worlds', {}))).toEqual([
      { name: 'Meadow / default', path: world }
    ])
    expect(JSON.parse(await call('inspect_world', { world }))).toMatchObject({
      name: 'Meadow / default',
      path: world,
      covers: [-1024, 0, 1023, 1023]
    })
    for (const f of ['-1.0', '0.0']) rmSync(join(world, `chunks/${f}.region.bin`))
    expect(JSON.parse(await call('inspect_world', { world })).covers).toBeNull()
    expect(readLowres).not.toHaveBeenCalled()
  })

  it('measures the ground across a tile border and negative coordinates', async () => {
    // x -4..3: four columns at 60, two at 70 + 5 (z 0 and 1 only), two at 70
    const { area } = JSON.parse(await call('inspect_world', { world, area: [3, 3, -4, 0] }))
    expect(area).toEqual({
      box: [-4, 0, 3, 3],
      ground: { min: 60, max: 75, median: 70 },
      emptyPercent: 0
    })
    expect(readLowres.mock.calls.map((c) => c.slice(1, 4))).toEqual([
      ['overworld', -1, 0],
      ['overworld', 0, 0]
    ])
  })

  it('reports columns without a chunk', async () => {
    // tiles 0,0 (its last 2 x 2 blocks are empty) and 0,1 (does not exist)
    const half = JSON.parse(await call('inspect_world', { world, area: [510, 510, 511, 513] }))
    expect(half.area).toMatchObject({ ground: null, emptyPercent: 100 })
    const part = JSON.parse(await call('inspect_world', { world, area: [508, 510, 511, 511] }))
    expect(part.area).toMatchObject({ ground: { median: 70 }, emptyPercent: 50 })
  })

  it('rejects a folder that is no world and an area that is too big', async () => {
    await expect(call('inspect_world', { world: workspace })).rejects.toThrow('no chunks/')
    await expect(call('inspect_world', { world: 'Meadow' })).rejects.toThrow('full path')
    await expect(call('inspect_world', { world, area: [0, 0, 2048, 5] })).rejects.toThrow('2048')
    await call('inspect_world', { world, area: [0, 0, 2047, 5] })
  })
})

describe('save_location', () => {
  it('opens no network path that is not a listed world', async () => {
    for (const path of ['\\\\host\\share\\World', '//host/share/World'])
      await expect(call('inspect_world', { world: path })).rejects.toThrow('network path')
  })

  it('saves an area for a build without a version', async () => {
    const reply = JSON.parse(await save({ area: [40, 30, 10, 20] }))
    expect(reply).toMatchObject({ originUpdated: true, emptyPercent: 0 })
    const placement = {
      version: 1,
      world,
      dimension: 'overworld',
      mode: 'area',
      box: [10, 20, 40, 30],
      areaBox: [10, 20, 40, 30],
      origin: [10, 71, 20],
      rotation: 0,
      margin: 48,
      ground: { min: 70, max: 70, median: 70 }
    }
    expect(siteJson()).toEqual(placement)
    expect(readFileSync(file('build.py'), 'utf8')).toBe(
      BUILD_PY.replace('(0, 0, 0)', '(10, 71, 20)')
    )
    expect(bridge.mock.calls).toEqual([
      [
        'keep',
        'site_terrain',
        { world, box: [10, 20, 40, 30], build: 'keep', margin: 48, overwrite: false }
      ]
    ])
    expect(broadcast).toHaveBeenCalledWith('site:saved', { build: 'keep', placement })
    expect(ready).toHaveBeenCalledWith('engine')
  })

  it('places the newest version with rotation 90 at the given origin', async () => {
    versions = [VERSION, 'builds/keep/out/v1.prefab.json']
    await save({ origin: [10, 65, 20], rotation: 90, area: [0, 0, 60, 60], margin: 8 })
    expect(bridge.mock.calls[0]).toEqual(['keep', 'layer', { path: VERSION, y: 0 }])
    expect(siteJson()).toMatchObject({
      mode: 'build',
      box: [10, 20, 39, 39],
      areaBox: [0, 0, 60, 60],
      origin: [10, 65, 20],
      rotation: 90,
      margin: 8,
      versionPath: VERSION
    })
    await save({ origin: [10, 65, 20], version: 'v1' })
    expect(siteJson()).toMatchObject({
      box: [10, 20, 29, 49],
      versionPath: 'builds/keep/out/v1.prefab.json'
    })
  })

  it('saves nothing over an existing terrain.npz until told to overwrite', async () => {
    terrainExists = true
    expect(await save({ area: [10, 20, 40, 30] })).toContain('overwrite: true')
    nothingSaved()
    await save({ area: [10, 20, 40, 30], overwrite: true })
    expect(siteJson()).toMatchObject({ origin: [10, 71, 20] })
  })

  it('says so when build.py has no ORIGIN line', async () => {
    writeFileSync(file('build.py'), 'SIZE = 5\n')
    expect(JSON.parse(await save({ area: [10, 20, 40, 30] })).originUpdated).toBe(false)
    expect(readFileSync(file('build.py'), 'utf8')).toBe('SIZE = 5\n')
  })

  it.each([
    ['an unknown build', { build: 'nope', area: [0, 0, 9, 9] }, 'no build nope'],
    ['an unknown world', { world: join(tmpdir(), 'no-world'), area: [0, 0, 9, 9] }, 'no chunks/'],
    ['a network path that is not listed', { world: '//h/s/W', area: [0, 0, 9, 9] }, 'network path'],
    ['an area that is too big', { area: [0, 0, 2048, 9] }, '2048'],
    ['no place at all', {}, 'pass an area'],
    ['an origin without a version', { origin: [0, 65, 0] }, 'no version yet: pass an area'],
    ['an unknown version', { origin: [0, 65, 0], version: 'v9' }, 'not in builds/keep/out'],
    ['a version without an origin', { area: [0, 0, 9, 9], version: 'v2' }, 'needs an origin'],
    ['an area without chunks', { area: [0, 600, 9, 609] }, 'no generated chunks']
  ])('rejects %s', async (_what, args, message) => {
    await expect(save(args)).rejects.toThrow(message)
    nothingSaved()
    expect(bridge).not.toHaveBeenCalled()
  })

  it('waits for a runtime installation', async () => {
    runtimeIdle.mockImplementationOnce(() => {
      throw new Error('Wait for runtime installation to finish')
    })
    await expect(save({ area: [10, 20, 40, 30] })).rejects.toThrow('runtime installation')
    nothingSaved()
  })
})
