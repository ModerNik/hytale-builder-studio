import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { McpDeps } from '../studio-tool'
import { refTools } from './refs'

const PNG = Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1')
let root: string
let workspace: string
const ready = vi.fn(async () => {})
const trash = vi.fn(async (path: string) => rmSync(path))

const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const deps = { build: { settings: () => ({ workspace }), ready, trash } } as unknown as McpDeps
  const tool = refTools.find((t) => t.name === name)!
  return (await tool.run(deps, { build: 'tower', ...args })).content[0].text
}
const add = async (args: Record<string, unknown>): Promise<Record<string, string>> =>
  JSON.parse(await call('add_ref', args))
const list = async (): Promise<Record<string, string>[]> => JSON.parse(await call('list_refs', {}))

beforeEach(() => {
  vi.clearAllMocks()
  root = mkdtempSync(join(tmpdir(), 'studio-ref-tools-'))
  workspace = join(root, 'workspace')
  mkdirSync(join(workspace, 'builds/tower'), { recursive: true })
  writeFileSync(join(workspace, 'gate.jpg'), PNG)
  writeFileSync(join(root, 'outside.png'), PNG)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('adds, lists, updates and removes references', async () => {
  expect(await list()).toEqual([])
  const image = await add({ image: 'gate.jpg', note: 'arch' })
  expect(image).toMatchObject({ kind: 'image', title: 'gate.png', note: 'arch' })
  expect(image.path).toBe(`builds/tower/refs/${image.id}.png`)
  expect(existsSync(join(workspace, image.path))).toBe(true)
  const absolute = await add({ image: join(workspace, 'gate.jpg') })
  // guard() has asked about this one
  const outside = await add({ image: join(root, 'outside.png') })
  const link = await add({ link: 'https://example.com/a', note: 'roof' })
  const note = await add({ note: 'darker' })
  expect((await list()).map((r) => r.id)).toEqual(
    [image, absolute, outside, link, note].map((r) => r.id)
  )

  await call('update_ref', { id: image.id, title: 'North gate' })
  await call('update_ref', { id: link.id, url: 'https://example.com/b' })
  await expect(call('update_ref', { id: note.id, url: 'https://x.y' })).rejects.toThrow('no url')
  await expect(call('update_ref', { id: link.id, title: 'x' })).rejects.toThrow('no title')
  await expect(call('update_ref', { id: 'x', note: 'x' })).rejects.toThrow('no ref x')
  expect((await list())[0].title).toBe('North gate')
  expect((await list())[3].url).toBe('https://example.com/b')

  // at the same time: neither may bring the other back
  await Promise.all([image, absolute].map((r) => call('remove_ref', { id: r.id })))
  expect(trash).toHaveBeenCalledWith(join(workspace, image.path))
  expect((await list()).map((r) => r.id)).toEqual([outside.id, link.id, note.id])
  expect(ready).toHaveBeenCalledWith('browse')
})

it('refuses wrong arguments, files that are not images and paths out of the workspace', async () => {
  writeFileSync(join(workspace, 'fake.png'), 'secret')
  mkdirSync(join(root, 'other'))
  writeFileSync(join(root, 'other/a.png'), PNG)
  symlinkSync(join(root, 'other'), join(workspace, 'linked'), 'junction')
  await expect(add({ image: 'gate.jpg', link: 'https://example.com' })).rejects.toThrow('not both')
  await expect(add({ note: ' ' })).rejects.toThrow('Give an image')
  await expect(add({ link: 'file:///c:/x' })).rejects.toThrow('not a web link')
  await expect(add({ image: 'fake.png' })).rejects.toThrow('not a png')
  await expect(add({ image: 'linked/a.png' })).rejects.toThrow('through a link')
  // no spelling guard() takes for a path inside may open one outside
  await expect(add({ image: pathToFileURL(join(root, 'outside.png')).href })).rejects.toThrow()
  await expect(add({ image: 'file://nas/share/a.png' })).rejects.toThrow()
  await expect(add({ image: 'http://127.0.0.1:9/a.png' })).rejects.toThrow('local network')
  await expect(add({ build: 'nope', note: 'x' })).rejects.toThrow('no build nope')
  await expect(add({ build: '../..', note: 'x' })).rejects.toThrow('no build')
  expect(await list()).toEqual([])
})

it('needs approval for a removal; guard() covers the images', () => {
  expect(refTools.filter((t) => t.requiresApproval).map((t) => t.name)).toEqual(['remove_ref'])
  expect(refTools.every((t) => t.mcpName === t.name)).toBe(true)
})
