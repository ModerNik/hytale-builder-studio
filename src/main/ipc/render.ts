import { clipboard, ClipboardItem, dialog, nativeImage, shell } from 'electron'
import { existsSync } from 'fs'
import { mkdir, readdir, stat, writeFile } from 'fs/promises'
import { dirname, isAbsolute, join, posix, resolve } from 'path'
import { z } from 'zod'
import {
  RenderCopyImageSchema,
  RenderSaveBatchSchema,
  RenderSaveBuildPreviewSchema,
  RenderSaveImageSchema,
  RepoPath,
  type RenderImageFormat
} from '@shared/api'
import { resolved } from '../app/settings'
import { buildDir, createBuildDeltaEvent, parseBuildVersionPath } from '../workspace/projects'
import { toolPath, under, writeAtomic } from '../workspace/paths'
import { noLinks } from '../workspace/workspace'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

const FORMAT_FILTER: Record<RenderImageFormat, { name: string; extensions: string[] }> = {
  png: { name: 'PNG Image', extensions: ['png'] },
  webp: { name: 'WebP Image', extensions: ['webp'] },
  jpeg: { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }
}

// shortcut: a run writes its views and sheet.png within this time of each other; a file list from the run would be exact
const RENDER_RUN_MS = 2 * 60_000

/** The single views tiled in a sheet.png, in the order they were rendered, then the sheet; any other image alone. */
async function sheetViews(repo: string, path: string): Promise<string[]> {
  if (posix.basename(path) !== 'sheet.png') return [path]
  const dir = dirname(toolPath(repo, path))
  const made = async (name: string): Promise<number> => (await stat(join(dir, name))).mtimeMs
  const sheet = await made('sheet.png')
  const names = (await readdir(dir)).filter(
    (n) => n.endsWith('.png') && n !== 'sheet.png' && n !== 'preview.png'
  )
  const views = await Promise.all(names.map(async (name) => ({ name, at: await made(name) })))
  return [
    ...views
      .filter((v) => Math.abs(sheet - v.at) < RENDER_RUN_MS)
      .sort((a, b) => a.at - b.at)
      .map((v) => posix.join(posix.dirname(path), v.name)),
    path
  ]
}

function ensureExtension(name: string, format: RenderImageFormat): string {
  const ext = format === 'jpeg' ? '.jpg' : `.${format}`
  const clean = name.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'render'
  return clean.toLowerCase().endsWith(ext)
    ? clean
    : `${clean.replace(/\.(png|webp|jpe?g)$/i, '')}${ext}`
}

function trackRecent(set: Set<string>, path: string, limit = 50): void {
  set.delete(path)
  set.add(path)
  if (set.size > limit) set.delete(set.values().next().value!)
}

/** Render Studio image export: clipboard copy, single/batch save dialogs, reveal, and saving build previews. */
export function registerRender(ctx: IpcContext, handle: Handle): void {
  const { state, broadcast } = ctx
  const savedFiles = new Set<string>()
  const savedDirs = new Set<string>()

  handle('render:copyImage', RenderCopyImageSchema, async ({ data }) => {
    const buf = Buffer.from(data)
    const img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty()) throw new Error('Rendered image could not be copied to clipboard')
    const png = img.toPNG()
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })
    ])
  })

  handle('render:saveImage', RenderSaveImageSchema, async ({ defaultName, format, data }) => {
    const result = await dialog.showSaveDialog(state.win!, {
      title: 'Save render',
      defaultPath: ensureExtension(defaultName, format),
      filters: [FORMAT_FILTER[format]]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, Buffer.from(data))
    trackRecent(savedFiles, resolve(result.filePath))
    return result.filePath
  })

  handle('render:saveBatch', RenderSaveBatchSchema, async ({ files }) => {
    const result = await dialog.showOpenDialog(state.win!, {
      title: 'Choose folder for rendered angles',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    const dir = result.filePaths[0]
    await Promise.all(
      files.map((file) => {
        const clean = file.name.replace(/[<>:"/\\|?*]+/g, '_').trim()
        if (!clean || clean === '.' || clean === '..')
          throw new Error(`Invalid output file name: ${file.name}`)
        return writeFile(join(dir, clean), Buffer.from(file.data))
      })
    )
    trackRecent(savedDirs, resolve(dir))
    return { dir, count: files.length }
  })

  handle('render:views', RepoPath, (path) => sheetViews(resolved().workspace, path))

  handle('render:reveal', z.string().min(1), async (path) => {
    if (!isAbsolute(path)) throw new Error('Reveal path must be absolute')
    const full = resolve(path)
    const isFile = savedFiles.has(full)
    const isDir = savedDirs.has(full)
    if (!isFile && !isDir) throw new Error('Only exported render files can be revealed')
    if (!existsSync(full)) throw new Error(`File not found: ${path}`)
    if (isFile) {
      shell.showItemInFolder(full)
    } else {
      const err = await shell.openPath(full)
      if (err) throw new Error(err)
    }
  })

  handle(
    'render:saveBuildPreview',
    RenderSaveBuildPreviewSchema,
    async ({ build, versionPath, kind, data }) => {
      const repo = resolved().workspace
      if (!repo) throw new Error('Choose a workspace folder in Settings first')
      buildDir(repo, build)
      const parsed = parseBuildVersionPath(versionPath)
      if (!parsed || parsed.build !== build)
        throw new Error(`Version does not belong to ${build}: ${versionPath}`)
      const stem = parsed.stem
      const fileName = kind === 'sheet' ? 'sheet.png' : 'preview.png'
      const rel = posix.join('builds', build, 'out', `${stem}_3d`, fileName)
      const dest = under(repo, rel)
      if (!dest) throw new Error(`Invalid preview path: ${rel}`)
      await noLinks(join(repo, 'builds', build, 'out'))
      await mkdir(join(repo, 'builds', build, 'out', `${stem}_3d`), { recursive: true })
      await noLinks(dest)
      writeAtomic(dest, Buffer.from(data))
      broadcast('builds:changed', await createBuildDeltaEvent(repo, build, ['summary', 'out']))
      return rel
    }
  )
}
