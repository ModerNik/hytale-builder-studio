// Lightweight store tracking active and recent Render Studio exports.
// Kept free of Three.js / canvas imports so shell chrome can subscribe without inflating eager bundles.
import { create } from 'zustand'

export type RenderExportKind =
  'image' | 'sheet' | 'batch' | 'thumbnail' | 'build-sheet' | 'clipboard'

export type RenderExportState = 'running' | 'done' | 'failed' | 'canceled'

export interface RenderExportItem {
  id: string
  build: string
  versionPath: string | null
  kind: RenderExportKind
  label: string
  state: RenderExportState
  stage: string
  completed: number
  total: number
  startedAt: number
  endedAt?: number
  error?: string
  outputPath?: string
  cancelable: boolean
}

const MAX_EXPORTS = 20
const controllers = new Map<string, AbortController>()

export const useRenderExports = create<{ exports: RenderExportItem[] }>(() => ({
  exports: []
}))

export function isAbortError(e: unknown): boolean {
  return (
    (e instanceof DOMException && e.name === 'AbortError') ||
    (e instanceof Error && e.name === 'AbortError')
  )
}

export function startRenderExport(opts: {
  build: string
  versionPath: string | null
  kind: RenderExportKind
  label: string
  stage?: string
  total?: number
  cancelable?: boolean
}): { id: string; signal: AbortSignal } {
  const id = `render-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const controller = new AbortController()
  controllers.set(id, controller)
  const item: RenderExportItem = {
    id,
    build: opts.build,
    versionPath: opts.versionPath,
    kind: opts.kind,
    label: opts.label,
    state: 'running',
    stage: opts.stage ?? 'Rendering…',
    completed: 0,
    total: Math.max(1, opts.total ?? 1),
    startedAt: Date.now(),
    cancelable: opts.cancelable ?? false
  }
  useRenderExports.setState((s) => ({
    exports: [item, ...s.exports].slice(0, MAX_EXPORTS)
  }))
  return { id, signal: controller.signal }
}

export function updateRenderExport(
  id: string,
  patch: Partial<Pick<RenderExportItem, 'stage' | 'completed' | 'total'>>
): void {
  useRenderExports.setState((s) => ({
    exports: s.exports.map((item) =>
      item.id === id && item.state === 'running' ? { ...item, ...patch } : item
    )
  }))
}

export function finishRenderExport(
  id: string,
  opts: { stage?: string; outputPath?: string } = {}
): void {
  controllers.delete(id)
  useRenderExports.setState((s) => ({
    exports: s.exports.map((item) =>
      item.id === id && item.state === 'running'
        ? {
            ...item,
            state: 'done',
            stage: opts.stage ?? 'Saved',
            completed: item.total,
            endedAt: Date.now(),
            outputPath: opts.outputPath ?? item.outputPath
          }
        : item
    )
  }))
}

export function failRenderExport(id: string, error: string): void {
  controllers.delete(id)
  useRenderExports.setState((s) => ({
    exports: s.exports.map((item) =>
      item.id === id && item.state === 'running'
        ? {
            ...item,
            state: 'failed',
            stage: 'Export failed',
            endedAt: Date.now(),
            error
          }
        : item
    )
  }))
}

export function cancelRenderExport(id: string): void {
  const ctrl = controllers.get(id)
  controllers.delete(id)
  ctrl?.abort()
  useRenderExports.setState((s) => ({
    exports: s.exports.map((item) =>
      item.id === id && item.state === 'running'
        ? {
            ...item,
            state: 'canceled',
            stage: 'Canceled',
            endedAt: Date.now()
          }
        : item
    )
  }))
}
