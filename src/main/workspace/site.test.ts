import { mkdir, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { listWorlds } from './site'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length) {
    const d = dirs.pop()!
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

async function makeWorld(savesRoot: string, saveName: string, worldName: string): Promise<string> {
  const saveDir = join(savesRoot, saveName)
  const worldDir = join(saveDir, 'universe', 'worlds', worldName)
  await mkdir(join(worldDir, 'chunks'), { recursive: true })
  await writeFile(join(saveDir, 'config.json'), '{}')
  return worldDir
}

describe('listWorlds', () => {
  it('keeps unique names clean and disambiguates colliding names across UserData and pre-release Saves', async () => {
    const root = join(tmpdir(), `hy-site-list-${Date.now()}-${Math.random().toString(16).slice(2)}`)
    dirs.push(root)
    const userDataSaves = join(root, 'UserData', 'Saves')
    const preReleaseSaves = join(root, 'data', 'pre-release', 'Saves')

    const udShared = await makeWorld(userDataSaves, 'creative 1.0.0', 'zone3_taiga1_world')
    const prShared = await makeWorld(preReleaseSaves, 'creative 1.0.0', 'zone3_taiga1_world')
    const udOnly = await makeWorld(userDataSaves, 'solo_build', 'default')

    const worlds = await listWorlds([userDataSaves, preReleaseSaves])
    expect(worlds).toEqual([
      { name: 'creative 1.0.0 / zone3_taiga1_world (pre-release)', path: prShared },
      { name: 'creative 1.0.0 / zone3_taiga1_world (UserData)', path: udShared },
      { name: 'solo_build / default', path: udOnly }
    ])
  })

  it('deduplicates worlds reached through a junction or symlink to the same Saves folder', async () => {
    const root = join(
      tmpdir(),
      `hy-site-dedupe-${Date.now()}-${Math.random().toString(16).slice(2)}`
    )
    dirs.push(root)
    const realSaves = join(root, 'UserData', 'Saves')
    const linkSaves = join(root, 'data', 'release', 'Saves')
    const realWorld = await makeWorld(realSaves, 'orbis', 'default')
    await mkdir(join(root, 'data', 'release'), { recursive: true })
    await symlink(realSaves, linkSaves, 'junction')

    const worlds = await listWorlds([realSaves, linkSaves])
    expect(worlds).toEqual([{ name: 'orbis / default', path: realWorld }])
  })
})
