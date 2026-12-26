import { posix, relative } from 'path'
import { z } from 'zod'
import type { Ref, RefAdd } from '@shared/api'
import { fetchImage, readImage, type ImageFile } from '../../workspace/fetch-image'
import { toolPath } from '../../workspace/paths'
import { buildDir } from '../../workspace/projects'
import { addRef, listRefs, removeRef, updateRef } from '../../workspace/refs'
import { insideRepo, isWebUrl, repoPath } from '../permissions'
import { defineTool, text, type McpDeps, type StudioTool } from '../studio-tool'

async function refsDir(d: McpDeps, build: string): Promise<string> {
  await d.build.ready('browse')
  const { workspace } = d.build.settings()
  buildDir(workspace, build)
  return toolPath(workspace, posix.join('builds', build, 'refs'))
}

function loadImage(d: McpDeps, image: string, signal?: AbortSignal): Promise<ImageFile> {
  if (isWebUrl(image)) return fetchImage(image, signal)
  const { workspace } = d.build.settings()
  const path = repoPath(workspace, image)
  // guard() asked about a path outside; one inside must not lead out through a link
  return readImage(
    insideRepo(workspace, image) ? toolPath(workspace, relative(workspace, path)) : path
  )
}

const shown = (build: string, r: Ref): Ref & { path?: string } =>
  r.file ? { ...r, path: `builds/${build}/refs/${r.file}` } : r

export const refTools: StudioTool[] = [
  defineTool({
    name: 'list_refs',
    mcpName: 'list_refs',
    description:
      "List a build's reference board (Refs in Hytale Builder Studio): images, links and notes with their ids. " +
      'An image has a repo-relative path: Read it to see the image. missing: its file is gone.',
    shape: { build: z.string() },
    async run(d, { build }) {
      const dir = await refsDir(d, build)
      return text(listRefs(dir).map((r) => shown(build, r)))
    }
  }),
  defineTool({
    name: 'add_ref',
    mcpName: 'add_ref',
    description:
      "Add to a build's reference board when the user asks: an image, a link, or only a note. " +
      'image: a local file (absolute or repo-relative path) or the http(s) address of the image itself, which ' +
      'the app downloads (png, jpg, webp or gif, up to 25 MB). link: the http(s) address of a page. ' +
      'note: what to take from it. Give image or link, not both. Returns the new ref.',
    shape: {
      build: z.string(),
      image: z.string().optional(),
      link: z.string().optional(),
      note: z.string().optional()
    },
    async run(d, { build, image, link, note = '' }, signal) {
      if (image && link) throw new Error('Give image or link, not both')
      if (!image && !link && !note.trim()) throw new Error('Give an image, a link or a note')
      await refsDir(d, build)
      const ref: RefAdd = image
        ? { kind: 'image', ...(await loadImage(d, image, signal)), note }
        : link
          ? { kind: 'link', url: link, note }
          : { kind: 'note', note }
      // again: the workspace can change during a download
      return text(shown(build, addRef(await refsDir(d, build), ref)))
    }
  }),
  defineTool({
    name: 'update_ref',
    mcpName: 'update_ref',
    description:
      "Change an entry of a build's reference board when the user asks. id: from list_refs. " +
      'note: any entry (replaces the old note). url: links only. title: images only.',
    shape: {
      build: z.string(),
      id: z.string(),
      note: z.string().optional(),
      url: z.string().optional(),
      title: z.string().optional()
    },
    async run(d, { build, id, ...patch }) {
      const dir = await refsDir(d, build)
      const kind = listRefs(dir).find((r) => r.id === id)?.kind
      if (kind && kind !== 'link' && patch.url)
        throw new Error(`${id} is not a link: it has no url`)
      if (kind && kind !== 'image' && patch.title)
        throw new Error(`${id} is not an image: it has no title`)
      return text(shown(build, updateRef(dir, id, patch)))
    }
  }),
  defineTool({
    name: 'remove_ref',
    mcpName: 'remove_ref',
    description:
      "Remove an entry from a build's reference board when the user asks. id: from list_refs. " +
      'An image file goes to the Recycle Bin.',
    shape: { build: z.string(), id: z.string() },
    requiresApproval: true,
    async run(d, { build, id }) {
      await removeRef(await refsDir(d, build), id, d.build.trash)
      return text(`removed ${id}`)
    }
  })
]
