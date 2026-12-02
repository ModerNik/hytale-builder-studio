import { statSync } from 'fs'
import { z } from 'zod'
import { EditsFileSchema } from '@shared/api'
import { isHytalePatchline, DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { resolved } from '../app/settings'
import {
  blockCatalogFromCatalog,
  catalogSourcePath,
  readHytaleCatalog
} from '../runtime/blocks'
import { readEdits, saveEdits } from '../workspace/edits'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

/** The block editor: the blocks/fluids/hitboxes of a Hytale patchline and a build's hand edits. */
export function registerEditor(_ctx: IpcContext, handle: Handle): void {
  let last: { key: string; catalog: ReturnType<typeof blockCatalogFromCatalog> } | null = null
  const loadCatalog = (patchline: string): ReturnType<typeof blockCatalogFromCatalog> | null => {
    const pl = isHytalePatchline(patchline) ? patchline : DEFAULT_HYTALE_PATCHLINE
    const s = resolved(undefined, pl)
    const path = catalogSourcePath(s.cache, pl, s.pack)
    if (!path) return null
    const st = statSync(path, { throwIfNoEntry: false })
    const key = `${path}|${st?.size ?? 0}|${st?.mtimeMs ?? 0}`
    if (last?.key !== key) {
      last = { key, catalog: blockCatalogFromCatalog(readHytaleCatalog(path)) }
    }
    return last.catalog
  }
  handle('blocks:list', z.string(), (patchline) => loadCatalog(patchline)?.blocks ?? null)
  handle('blocks:catalog', z.string(), (patchline) => loadCatalog(patchline))
  handle('edits:read', z.string(), (build) => readEdits(resolved().workspace, build))
  handle('edits:save', z.object({ build: z.string(), edits: EditsFileSchema }), (a) =>
    saveEdits(resolved().workspace, a.build, a.edits)
  )
}
