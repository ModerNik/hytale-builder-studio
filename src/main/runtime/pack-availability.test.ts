import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { packCheck } from './runtime'
import { clearZipCache } from './zip-reader'

it('validates an existing Hytale slim render pack without Python and rejects a damaged ZIP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio pack сборка '))
  try {
    const pack = join(root, 'vanilla-release-abc123.zip')
    const catalog = {
      schemaVersion: 1,
      hytaleVersion: '0.7.7',
      patchline: 'release',
      blockIdVersion: 11,
      blocks: {
        Rock_Stone: { id: 'Rock_Stone', baseId: 'Rock_Stone', stateName: null, drawType: 'Cube' }
      }
    }
    writeFileSync(
      pack,
      zipSync({
        'catalog.json': Buffer.from(JSON.stringify(catalog)),
        'BlockTextures/Rock_Stone.png': Buffer.from([0x89, 0x50, 0x4e, 0x47])
      })
    )
    const s = SettingsSchema.parse({
      workspace: root,
      resources: root,
      cache: root,
      python: join(root, 'no-python.exe'),
      pack,
      claude: ''
    })
    await expect(packCheck(s)).resolves.toBe(pack)
    clearZipCache()
    writeFileSync(pack, 'damaged ZIP')
    await expect(packCheck(s)).rejects.toThrow()
  } finally {
    clearZipCache()
    rmSync(root, { recursive: true, force: true })
  }
})
