import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  archiveBuild,
  buildDir,
  deleteVersion,
  isValidBuildName,
  listBuilds,
  outSize,
  parseBuildSheetPath,
  parseBuildVersionPath,
  parseDesign,
  renameBuild
} from './projects'

const MD = `# Narkina5

Intro.

## Status
- Current version: pit_v1 approved (round 13: hull-corner whirlpools next).
- Open items: approve the block-out;
  then detail windows.

## 4. Process log
### Sketch v1 (2026-10-26)
- not a round
### Round 3: heptagon (2026-10-26)
### Round 12 — pit bottom
- Status: not this one
### Shipped pit_v1 (2026-10-30)
`

describe('parseDesign', () => {
  it('reads Status bullets and Round headings', () => {
    const d = parseDesign(MD)
    expect(d.status).toEqual([
      'Current version: pit_v1 approved (round 13: hull-corner whirlpools next).',
      'Open items: approve the block-out; then detail windows.'
    ])
    expect(d.rounds).toEqual([
      { n: 3, title: 'heptagon (2026-10-26)' },
      { n: 12, title: 'pit bottom' }
    ])
    expect(d.shipped).toEqual(['pit_v1'])
  })

  it('copes with no DESIGN.md and parses shipped stems with spaces', () => {
    expect(parseDesign('')).toEqual({ status: [], rounds: [], shipped: [] })
    expect(parseDesign('### Shipped Grand Keep v2 (2026-11-25)\n').shipped).toEqual([
      'Grand Keep v2'
    ])
  })

  it('omits unfilled template placeholders from Status bullets', () => {
    const template = `## Status\n- Current version:\n- Approved parts:  \n- Open items: add roof\n`
    expect(parseDesign(template).status).toEqual(['Open items: add roof'])
  })
})

function repo(): { root: string; trashed: string[]; trash: (p: string) => Promise<void> } {
  const root = mkdtempSync(join(tmpdir(), 'studio-'))
  const put = (rel: string, text = 'x'): void => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  put('builds/ring/build.py')
  put('builds/ring/DESIGN.md', '## Status')
  put('builds/ring/out/v1.prefab.json', '12345')
  put('builds/ring/out/v1_3d/sheet.png')
  put('builds/ring/out/v1.parts.npz')
  put('builds/ring/out/.parts/v1/abc.prefab.json')
  put('builds/other/build.py')
  const trashed: string[] = []
  return { root, trashed, trash: async (p) => void trashed.push(p) }
}

describe('build file operations', () => {
  it('reads Hytale patchline from project and draft hytale.json, defaulting missing sidecars to release', async () => {
    const r = repo()
    writeFileSync(
      join(r.root, 'builds/ring/hytale.json'),
      '{"patchline":"pre-release","version":"0.7.7","blockIdVersion":11,"assetPacks":[]}'
    )
    writeFileSync(
      join(r.root, 'builds/ring/out/v1.hytale.json'),
      '{"schemaVersion":1,"patchline":"release","hytaleVersion":"0.7.7","blockIdVersion":11}'
    )
    writeFileSync(join(r.root, 'builds/ring/out/old.lpf'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(ring.patchline).toBe('pre-release')
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, v.patchline]))).toEqual({
      'builds/ring/out/v1.prefab.json': 'release',
      'builds/ring/out/old.lpf': 'release'
    })
  })

  it('reads where a draft sits in the build from its sidecar', async () => {
    const r = repo()
    writeFileSync(
      join(r.root, 'builds/ring/out/v1.hytale.json'),
      '{"patchline":"release","origin":[-4,60,12]}'
    )
    writeFileSync(join(r.root, 'builds/ring/out/old.prefab.json'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, v.origin]))).toEqual({
      'builds/ring/out/v1.prefab.json': [-4, 60, 12],
      'builds/ring/out/old.prefab.json': undefined
    })
  })

  it('still lists every project when one has an unsupported or corrupt hytale.json', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/ring/hytale.json'), '{"patchline":"nightly"}')
    writeFileSync(join(r.root, 'builds/ring/out/v1.hytale.json'), '{')
    const builds = await listBuilds(r.root)
    expect(builds.map((b) => b.name).sort()).toEqual(['other', 'ring'])
    const ring = builds.find((b) => b.name === 'ring')!
    expect(ring.patchline).toBeUndefined()
    expect(ring.versions[0].patchline).toBeUndefined()
  })

  it('flags only versions with a parts sidecar', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/ring/out/legacy.prefab.json'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, !!v.parts]))).toEqual({
      'builds/ring/out/v1.prefab.json': true,
      'builds/ring/out/legacy.prefab.json': false
    })
  })

  it('trashes a version and its renders, and refuses paths outside out/', async () => {
    const r = repo()
    await deleteVersion(r.root, 'builds/ring/out/v1.prefab.json', r.trash)
    expect(r.trashed).toEqual(
      ['v1.prefab.json', 'v1_3d', 'v1.parts.npz', '.parts/v1'].map((p) =>
        join(r.root, 'builds/ring/out', p)
      )
    )
    await expect(deleteVersion(r.root, 'builds/ring/build.py', r.trash)).rejects.toThrow()
    await expect(deleteVersion(r.root, 'builds/../x/out/a.prefab.json', r.trash)).rejects.toThrow()
  })

  it('updates displayName in project.json while keeping the folder stable, and refuses collisions/bad names', async () => {
    const r = repo()
    await expect(renameBuild(r.root, 'ring', 'other')).rejects.toThrow('already exists')
    await expect(renameBuild(r.root, 'ring', 'OTHER')).rejects.toThrow('already exists')
    await expect(renameBuild(r.root, 'ring', '   ')).rejects.toThrow()
    await expect(renameBuild(r.root, 'ring', 'bad\nname')).rejects.toThrow()
    await expect(renameBuild(r.root, 'ring', 'a'.repeat(101))).rejects.toThrow()
    await expect(renameBuild(r.root, '../ring', 'Valid Name')).rejects.toThrow()
    expect(await renameBuild(r.root, 'ring', 'Ring #2: Gate & Tower!')).toBe('ring')
    expect(existsSync(join(r.root, 'builds/ring/DESIGN.md'))).toBe(true)
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(ring.displayName).toBe('Ring #2: Gate & Tower!')
    // case-only rename of the same build succeeds
    expect(await renameBuild(r.root, 'ring', 'ring #2: gate & tower!')).toBe('ring')
  })

  it('picks full isometric preview of shipped/final build over contact sheets and random detail folders', async () => {
    const r = repo()
    const put = (rel: string, mtimeSec: number): void => {
      const p = join(r.root, rel)
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, 'png')
      utimesSync(p, mtimeSec, mtimeSec)
    }
    // Only sheet.png exists initially -> preview stays undefined (never uses tiled sheet.png)
    const initial = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(initial.preview).toBeUndefined()
    expect(initial.sheet).toBe('builds/ring/out/v1_3d/sheet.png')

    // Arbitrary non-version subfolder with a newer iso render must be ignored
    put('builds/ring/out/window_closeup/iso_se.png', 5000)
    put('builds/ring/out/v1_3d/elev_s.png', 4000)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBeUndefined()

    // Fallback to newest version's isometric render when no exported build exists yet
    utimesSync(join(r.root, 'builds/ring/out/v1.prefab.json'), 1000, 1000)
    put('builds/ring/out/v1_3d/iso_sw.png', 1000)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBe(
      'builds/ring/out/v1_3d/iso_sw.png'
    )

    // A newer draft beats an older version even if the older one shares the build folder name
    put('builds/ring/out/ring.prefab.json', 1500)
    put('builds/ring/out/ring_3d/iso_se.png', 1500)
    put('builds/ring/out/v2.lpf', 2500)
    put('builds/ring/out/v2_3d/iso_se.png', 2500)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBe(
      'builds/ring/out/v2_3d/iso_se.png'
    )

    // Shipped/exported build in DESIGN.md beats drafts (preferring iso_se over iso_nw)
    writeFileSync(
      join(r.root, 'builds/ring/DESIGN.md'),
      '## Status\n### Shipped final_v3 (2026-11-25)\n'
    )
    put('builds/ring/out/final_v3_3d/iso_nw.png', 3000)
    put('builds/ring/out/final_v3_3d/iso_se.png', 3000)
    const finalBuild = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(finalBuild.preview).toBe('builds/ring/out/final_v3_3d/iso_se.png')
    expect(finalBuild.previewMtime).toBeGreaterThan(0)

    // Custom Render Studio thumbnail (preview.png) takes priority over iso_se.png
    put('builds/ring/out/final_v3_3d/preview.png', 4000)
    const customThumb = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(customThumb.preview).toBe('builds/ring/out/final_v3_3d/preview.png')

    // A newer custom Render Studio thumbnail on a draft overrides an older shipped thumbnail
    put('builds/ring/out/v2_3d/preview.png', 6000)
    const newerThumb = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(newerThumb.preview).toBe('builds/ring/out/v2_3d/preview.png')
  })

  it('supports _ctx isometric fallback, custom iso_*.png views, and malformed project.json fallback', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/other/project.json'), '{not-json')
    mkdirSync(join(r.root, 'builds/other/out/v1_ctx'), { recursive: true })
    writeFileSync(join(r.root, 'builds/other/out/v1.prefab.json'), 'x')
    writeFileSync(join(r.root, 'builds/other/out/v1_ctx/iso_custom.png'), 'png')
    const other = (await listBuilds(r.root)).find((b) => b.name === 'other')!
    expect(other.displayName).toBe('other')
    expect(other.preview).toBe('builds/other/out/v1_ctx/iso_custom.png')
  })

  it('archives the sources, trashes out/, and hides _archive from the gallery', async () => {
    const r = repo()
    expect(await outSize(r.root, 'ring')).toBe(8)
    await archiveBuild(r.root, 'ring', r.trash)
    expect(r.trashed).toEqual([join(r.root, 'builds/ring/out')])
    expect(existsSync(join(r.root, 'builds/_archive/ring/build.py'))).toBe(true)
    expect((await listBuilds(r.root)).map((b) => b.name)).toEqual(['other'])
  })

  it('rejects ".", "..", and "_archive" build names while allowing "_archive_2025/x" groups', () => {
    const r = repo()
    mkdirSync(join(r.root, 'builds/_archive_2025/tower'), { recursive: true })
    expect(isValidBuildName('ring')).toBe(true)
    expect(isValidBuildName('_examples/showcase')).toBe(true)
    expect(isValidBuildName('_archive_2025/tower')).toBe(true)
    expect(isValidBuildName('.')).toBe(false)
    expect(isValidBuildName('..')).toBe(false)
    expect(isValidBuildName('_examples/.')).toBe(false)
    expect(isValidBuildName('_examples/..')).toBe(false)
    expect(isValidBuildName('_archive')).toBe(false)
    expect(isValidBuildName('_archive/old')).toBe(false)

    expect(() => buildDir(r.root, '.')).toThrow('no build .')
    expect(() => buildDir(r.root, '..')).toThrow('no build ..')
    expect(buildDir(r.root, '_archive_2025/tower')).toBe(
      join(r.root, 'builds', '_archive_2025', 'tower')
    )

    expect(parseBuildVersionPath('builds/./out/v1.prefab.json')).toBeNull()
    expect(parseBuildVersionPath('builds/ring/out/..prefab.json')).toBeNull()
    expect(parseBuildVersionPath('builds/_archive_2025/tower/out/v1.lpf')).toEqual({
      build: '_archive_2025/tower',
      stem: 'v1'
    })
    expect(parseBuildSheetPath('builds/./out/a.png')).toBeNull()
    expect(parseBuildSheetPath('builds/ring/out/../a.png')).toBeNull()
    expect(parseBuildSheetPath('builds/ring/out/v1_3d/sheet.png')).toEqual({
      build: 'ring',
      relOut: 'v1_3d/sheet'
    })
  })
})
