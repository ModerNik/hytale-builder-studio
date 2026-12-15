import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { deflateSync } from 'zlib'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { createBuild } from './workspace'
import { runtimeEnv } from '../app/locations'
import { listBuilds } from './projects'
import { command } from '../runtime/runtime'
import { ImportService } from './imports'

function syntheticBlock(
  id: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id,
    baseId: id,
    stateName: null,
    drawType: 'Cube',
    opacity: 'Solid',
    material: 'Solid',
    requiresAlphaBlending: false,
    variantRotation: 'None',
    flipType: 'Symmetric',
    hitboxType: 'Full',
    textures: [],
    textureSideMask: null,
    customModel: null,
    customModelTexture: [],
    customModelScale: 1,
    tint: null,
    biomeTint: null,
    light: null,
    support: null,
    connectedRuleSet: null,
    categories: ['Blocks.Rocks'],
    set: id,
    group: null,
    icon: null,
    states: {},
    variant: false,
    recipe: null,
    ...overrides
  }
}

/** Minimal offline slim pack so draft generation runs on clean CI runners with no Hytale install. */
function writeSyntheticPack(folder: string): string {
  const catalog = JSON.stringify({
    schemaVersion: 1,
    hytaleVersion: 'synthetic-test',
    patchline: 'release',
    blockIdVersion: 11,
    sourcePacks: ['synthetic-offline-test-pack'],
    hitboxes: { Full: [[0, 0, 0, 1, 1, 1]] },
    fluids: {
      Empty: {
        id: 'Empty',
        maxLevel: 0,
        opacity: 'Transparent',
        drawType: 'None',
        requiresAlphaBlending: false,
        textures: [],
        light: null
      }
    },
    connectedTemplates: {},
    blocks: {
      Empty: syntheticBlock('Empty', {
        drawType: 'Empty',
        opacity: 'Transparent',
        material: 'Empty',
        requiresAlphaBlending: true,
        categories: [],
        set: null
      }),
      Rock_Stone: syntheticBlock('Rock_Stone', { group: 'Stone' }),
      Wood_Softwood_Planks: syntheticBlock('Wood_Softwood_Planks', {
        categories: ['Blocks.Wood'],
        group: 'Wood'
      })
    }
  })
  const packPath = join(folder, 'synthetic-test-pack.zip')
  writeFileSync(packPath, zipSync({ 'catalog.json': strToU8(catalog) }))
  writeFileSync(
    packPath.replace(/\.zip$/, '.catalog.json.z'),
    deflateSync(Buffer.from(catalog, 'utf8'))
  )
  return packPath
}

it.skipIf(!process.env.BS_ENGINE_PYTHON)(
  'creates and discovers a real scaffold in empty/existing workspaces and generates a draft',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'studio scaffold сборка '))
    try {
      const resources = resolve('out/runtime/engine/resources')
      const pack = writeSyntheticPack(root)
      const s = SettingsSchema.parse({
        workspace: join(root, 'workspace'),
        resources,
        python: process.env.BS_ENGINE_PYTHON,
        cache: join(root, 'cache'),
        pack,
        claude: ''
      })
      mkdirSync(s.workspace)
      const env = runtimeEnv(s)
      expect(await createBuild(s, 'starter', env)).toBe('starter')
      const file = join(s.workspace, 'builds/starter/build.py')
      const before = readFileSync(file, 'utf8')
      expect(before).toContain('from hyb import cli')
      expect(before).toContain(s.python.replaceAll('\\', '/'))
      expect((await listBuilds(s.workspace)).map((b) => b.name)).toEqual(['starter'])
      await expect(createBuild(s, 'starter', env)).rejects.toThrow('already exists')
      expect(readFileSync(file, 'utf8')).toBe(before)
      await createBuild(s, 'second', env)
      expect((await listBuilds(s.workspace)).map((b) => b.name).sort()).toEqual([
        'second',
        'starter'
      ])
      writeFileSync(
        join(s.workspace, 'builds/second/dependency.py'),
        'from builds.starter.build import generate\n'
      )
      const imported = join(root, 'imported workspace')
      mkdirSync(imported)
      const importer = new ImportService(
        () => [],
        () => {}
      )
      const preview = await importer.preview({
        source: s.workspace,
        destination: imported,
        assets: true
      })
      await importer.run(preview.id)
      const importedEnv = runtimeEnv({ ...s, workspace: imported })
      await command(
        s.python,
        [
          '-c',
          'from builds.second.dependency import generate; assert generate(0, 0, 8, 8)[0].shape == (8, 24, 8)'
        ],
        { cwd: imported, env: importedEnv }
      )
      const output = await command(
        s.python,
        [join(imported, 'builds/starter/build.py'), 'proto', '--no-render'],
        {
          cwd: imported,
          env: importedEnv
        }
      )
      const events = output
        .split(/\r?\n/)
        .filter((line) => line.startsWith('@hyb '))
        .map((line) => JSON.parse(line.slice(5)))
      expect(events.at(-1)).toMatchObject({ v: 1, event: 'done' })
      expect(output).toContain('builds/starter/out/proto.prefab.json')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  30000
)
