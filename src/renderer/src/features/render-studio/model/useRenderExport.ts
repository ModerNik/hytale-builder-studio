// Model hooks for Render Studio: loads build/version/pack/edits and runs IPC image exports.
import { useEffect, useMemo, useState } from 'react'
import { useQuery, type UseQueryOptions } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { EditsFile, RenderImageFormat } from '@shared/api'
import { EMPTY_BLOCK, parseCellState } from '@shared/hytale-edits'
import { DEFAULT_HYTALE_PATCHLINE } from '@shared/hytale'
import { studio } from '@/shared/api/studio'
import { buildUrl } from '@/shared/lib/urls'
import { useBuild } from '@/entities/build/model/builds'
import { useHytalePack, useSettings } from '@/entities/settings/model/settings'
import { versionName, type BuildVersion } from '@/entities/build/model/workspace'
import { useEdits } from '@/entities/block-edit/model/store'
import type { AppliedCell } from '@/entities/viewer/model/edits'
import { encodeCanvas } from '@/entities/viewer/lib/cinematic/compose'
import type { PresetId, StudioSettings } from '@/entities/viewer/lib/cinematic/presets'
import { errorMessage } from '@/shared/ui/feedback/errors'
import {
  cancelRenderExport,
  failRenderExport,
  finishRenderExport,
  isAbortError,
  startRenderExport,
  updateRenderExport
} from './exports'
import {
  useRenderStudio,
  useSheetViewer,
  useStudioSettings,
  type RenderStudioLaunch,
  type SheetViewerItem
} from './store'

function decodeEditsFile(
  file: EditsFile,
  origin?: readonly [number, number, number]
): AppliedCell[] {
  const [ox = 0, oy = 0, oz = 0] = origin ?? []
  const out: AppliedCell[] = []
  for (let i = 0; i < file.cells.length; i += 4) {
    const x = file.cells[i] - ox
    const y = file.cells[i + 1] - oy
    const z = file.cells[i + 2] - oz
    const entry = file.states[file.cells[i + 3]]
    out.push([
      x,
      y,
      z,
      entry?.name ?? EMPTY_BLOCK,
      entry?.rot ?? 0,
      entry?.filler ?? 0,
      entry?.fluid ?? null
    ])
  }
  return out
}

const EMPTY_EDITS: AppliedCell[] = []

export interface RenderTargetData {
  launch: RenderStudioLaunch | null
  sessionId: number
  open: boolean
  close: () => void
  setVersionPath: (path: string) => void
  displayName: string
  versions: BuildVersion[]
  version: BuildVersion | null
  sourceUrl: string | null
  packUrl: string | null
  packLoading: boolean
  packError: unknown
  patchline: string
  edits: AppliedCell[]
}

export function useRenderTarget(): RenderTargetData {
  const open = useRenderStudio((s) => s.open)
  const sessionId = useRenderStudio((s) => s.sessionId)
  const launch = useRenderStudio((s) => s.launch)
  const close = useRenderStudio((s) => s.closeStudio)
  const setVersionPath = useRenderStudio((s) => s.setVersionPath)

  const buildName = launch?.build ?? ''
  const { data: build } = useBuild(buildName)
  const settings = useSettings().data
  const versions = build?.versions ?? []
  const version = versions.find((v) => v.path === launch?.versionPath) ?? versions[0] ?? null
  const isNewest = !!version && version.path === versions[0]?.path

  const patchline =
    version?.patchline ?? build?.patchline ?? settings?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const pack = useHytalePack(open && build ? patchline : undefined)

  // Read live unsaved hand edits from the block-editor store when viewing this build, else fall back to disk
  const liveEditsBuild = useEdits((s) => s.build)
  const liveLayer = useEdits((s) => s.history.layer)
  const [diskEdits, setDiskEdits] = useState<{
    build: string
    cells: AppliedCell[]
  }>({ build: '', cells: [] })

  const origin = version?.origin
  useEffect(() => {
    if (!open || !buildName || !isNewest || liveEditsBuild === buildName) return
    let stale = false
    void studio.edits
      .read(buildName)
      .then((file) => {
        if (stale) return
        setDiskEdits({ build: buildName, cells: file ? decodeEditsFile(file, origin) : [] })
      })
      .catch(() => {
        if (!stale) setDiskEdits({ build: buildName, cells: [] })
      })
    return () => {
      stale = true
    }
  }, [open, buildName, isNewest, liveEditsBuild, origin])

  const edits = useMemo<AppliedCell[]>(() => {
    if (!isNewest) return EMPTY_EDITS
    if (liveEditsBuild === buildName) {
      if (liveLayer.size === 0) return EMPTY_EDITS
      const [ox = 0, oy = 0, oz = 0] = origin ?? []
      return [...liveLayer.entries()].map(([key, state]) => {
        const [x, y, z] = key.split(',').map(Number)
        const parsed = parseCellState(state)
        return [
          x - ox,
          y - oy,
          z - oz,
          parsed.name,
          parsed.rot ?? 0,
          parsed.filler ?? 0,
          parsed.fluid ?? null
        ]
      })
    }
    return diskEdits.build === buildName && diskEdits.cells.length > 0
      ? diskEdits.cells
      : EMPTY_EDITS
  }, [isNewest, liveEditsBuild, buildName, liveLayer, diskEdits, origin])

  const sourceUrl = version ? buildUrl(version.path, Math.round(version.mtime)) : null

  return {
    launch,
    sessionId,
    open,
    close,
    setVersionPath,
    displayName: build?.displayName || buildName,
    versions,
    version,
    sourceUrl,
    packUrl: pack.data ?? null,
    packLoading: pack.isLoading,
    packError: pack.error,
    patchline,
    edits
  }
}

export function useRenderStudioControls(): {
  settings: StudioSettings
  applyPreset: (id: Exclude<PresetId, 'custom'>) => void
  patch: (partial: Partial<StudioSettings>, markCustom?: boolean) => void
  reset: () => void
} {
  const settings = useStudioSettings((s) => s.settings)
  const applyPreset = useStudioSettings((s) => s.applyPreset)
  const patch = useStudioSettings((s) => s.patch)
  const reset = useStudioSettings((s) => s.reset)
  return { settings, applyPreset, patch, reset }
}

/** The single views of a sheet.png. Off while the viewer is closed, so opening it reads them again. */
export const sheetViewsQuery = (
  item: SheetViewerItem | null,
  open: boolean
): UseQueryOptions<string[]> => ({
  queryKey: ['render-views', item?.path],
  queryFn: () => studio.render.views(item!.path),
  enabled: open && !!item && !(item.group && item.group.length > 1),
  staleTime: 0
})

/** The renders open in the viewer: the ones shown together, or a sheet.png as its single views. */
export function useSheetViewerPaths(): readonly string[] {
  const open = useSheetViewer((s) => s.open)
  const item = useSheetViewer((s) => s.item)
  const group = item?.group && item.group.length > 1 ? item.group : null
  const views = useQuery(sheetViewsQuery(item, open))
  return group ?? views.data ?? (item && views.isError ? [item.path] : [])
}

export async function copyCanvasToClipboard(
  canvas: HTMLCanvasElement,
  build?: string,
  versionPath: string | null = null
): Promise<void> {
  const track = build
    ? startRenderExport({
        build,
        versionPath,
        kind: 'clipboard',
        label: 'Copy render',
        stage: 'Encoding PNG…'
      })
    : null
  try {
    const bytes = await encodeCanvas(canvas, 'png', 1)
    await studio.render.copyImage(bytes)
    if (track) finishRenderExport(track.id, { stage: 'Copied to clipboard' })
    toast.success('Render copied to clipboard', track ? { id: track.id } : undefined)
  } catch (e) {
    if (track) failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function saveCanvasToFile(
  canvas: HTMLCanvasElement,
  build: string,
  versionPath: string | null,
  preset: string,
  format: RenderImageFormat,
  quality: number,
  suffix?: string
): Promise<string | null> {
  const isSheet = suffix === 'sheet'
  const track = startRenderExport({
    build,
    versionPath,
    kind: isSheet ? 'sheet' : 'image',
    label: isSheet ? 'Export contact sheet' : 'Export render image',
    stage: `Encoding ${format.toUpperCase()}…`
  })
  try {
    const bytes = await encodeCanvas(canvas, format, quality)
    updateRenderExport(track.id, { stage: 'Waiting for destination…' })
    const stem = versionPath ? versionName(versionPath) : build
    const defaultName = [stem, preset, suffix].filter(Boolean).join('_')
    const saved = await studio.render.saveImage(defaultName, format, bytes)
    if (saved) {
      finishRenderExport(track.id, {
        stage: saved.split(/[\\/]/).pop() ?? 'Saved',
        outputPath: saved
      })
      toast.success(`Saved ${saved.split(/[\\/]/).pop()}`, {
        id: track.id,
        action: {
          label: 'Show in folder',
          onClick: () => void studio.render.reveal(saved).catch((e) => toast.error(String(e)))
        }
      })
    } else {
      cancelRenderExport(track.id)
    }
    return saved
  } catch (e) {
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function saveBatchCanvases(
  tiles: { id: string; canvas: HTMLCanvasElement }[],
  sheetCanvas: HTMLCanvasElement | null,
  versionPath: string | null,
  build: string,
  format: RenderImageFormat,
  quality: number
): Promise<void> {
  const total = tiles.length + (sheetCanvas ? 1 : 0)
  const track = startRenderExport({
    build,
    versionPath,
    kind: 'batch',
    label: `Batch export (${total} images)`,
    stage: `Encoding 0/${total}…`,
    total,
    cancelable: true
  })
  try {
    const ext = format === 'jpeg' ? 'jpg' : format
    const stem = versionPath ? versionName(versionPath) : build
    const files: { name: string; data: Uint8Array }[] = []
    let done = 0
    for (const tile of tiles) {
      if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
      updateRenderExport(track.id, {
        completed: done,
        stage: `Encoding ${done + 1}/${total} (${tile.id})…`
      })
      files.push({
        name: `${stem}_${tile.id}.${ext}`,
        data: await encodeCanvas(tile.canvas, format, quality)
      })
      done += 1
      updateRenderExport(track.id, { completed: done })
    }
    if (sheetCanvas) {
      if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
      updateRenderExport(track.id, {
        completed: done,
        stage: `Encoding ${done + 1}/${total} (sheet)…`
      })
      files.push({
        name: `${stem}_sheet.${ext}`,
        data: await encodeCanvas(sheetCanvas, format, quality)
      })
      done += 1
      updateRenderExport(track.id, { completed: done })
    }
    if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
    updateRenderExport(track.id, { stage: 'Saving folder…' })
    const result = await studio.render.saveBatch(files)
    if (result) {
      finishRenderExport(track.id, {
        stage: `Saved ${result.count} images`,
        outputPath: result.dir
      })
      toast.success(`Saved ${result.count} images to folder`, {
        id: track.id,
        action: {
          label: 'Show in folder',
          onClick: () => void studio.render.reveal(result.dir).catch((e) => toast.error(String(e)))
        }
      })
    } else {
      cancelRenderExport(track.id)
    }
  } catch (e) {
    if (isAbortError(e)) {
      cancelRenderExport(track.id)
      return
    }
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function saveCanvasAsBuildPreview(
  canvas: HTMLCanvasElement,
  build: string,
  versionPath: string,
  kind: 'thumbnail' | 'sheet'
): Promise<void> {
  const track = startRenderExport({
    build,
    versionPath,
    kind: kind === 'sheet' ? 'build-sheet' : 'thumbnail',
    label: kind === 'sheet' ? 'Save version render sheet' : 'Update build thumbnail',
    stage: 'Encoding PNG…'
  })
  try {
    const bytes = await encodeCanvas(canvas, 'png', 1)
    updateRenderExport(track.id, { stage: 'Saving to build…' })
    await studio.render.saveBuildPreview(build, versionPath, kind, bytes)
    const msg =
      kind === 'sheet' ? 'Saved as version render sheet' : 'Updated build thumbnail in Gallery'
    finishRenderExport(track.id, { stage: msg })
    toast.success(msg, { id: track.id })
  } catch (e) {
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function copyUrlImageToClipboard(src: string): Promise<void> {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`Could not read image (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  await studio.render.copyImage(bytes)
  toast.success('Image copied to clipboard')
}
