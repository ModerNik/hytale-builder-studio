import type { PreloadPerfTiming } from '@shared/api'

/** Canonical renderer performance mark names for the startup waterfall. */
export const STARTUP_MARKS = {
  rendererEntry: 'bs:renderer-entry',
  rootRender: 'bs:root-render',
  setupGateReady: 'bs:setup-gate-ready',
  shellMounted: 'bs:shell-mounted',
  initialRoute: 'bs:initial-route',
  galleryReady: 'bs:gallery-ready',
  firstUsableFrame: 'bs:first-usable-frame'
} as const

export interface StartupTimings {
  preload?: PreloadPerfTiming
  domContentLoadedMs?: number
  pageLoadMs?: number
  firstPaintMs?: number
  firstContentfulPaintMs?: number
  rendererEntryMs?: number
  rootRenderMs?: number
  setupGateReadyMs?: number
  shellMountedMs?: number
  initialRouteMs?: number
  galleryReadyMs?: number
  firstUsableFrameMs?: number
}

function firstMarkTime(name: string): number | undefined {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') {
    return undefined
  }
  const entry = performance.getEntriesByName(name)[0]
  return entry ? Math.round(entry.startTime * 100) / 100 : undefined
}

/** Records a startup performance mark at most once, returning its startTime when available. */
export function markStartupOnce(name: string): number | undefined {
  if (typeof performance === 'undefined') return undefined
  const existing = firstMarkTime(name)
  if (existing !== undefined) return existing
  if (typeof performance.mark === 'function') {
    performance.mark(name)
  }
  return firstMarkTime(name)
}

/**
 * Schedules a double requestAnimationFrame after the initial route's data has committed so the
 * mark captures when the browser has laid out and painted the first usable frame.
 */
export function scheduleFirstUsableFrame(
  onMarked?: (timeMs: number | undefined) => void
): () => void {
  const existing = firstMarkTime(STARTUP_MARKS.firstUsableFrame)
  if (existing !== undefined) {
    onMarked?.(existing)
    return () => {}
  }
  if (typeof requestAnimationFrame !== 'function') {
    const t = markStartupOnce(STARTUP_MARKS.firstUsableFrame)
    onMarked?.(t)
    return () => {}
  }
  let cancelled = false
  let raf2 = 0
  const raf1 = requestAnimationFrame(() => {
    if (cancelled) return
    raf2 = requestAnimationFrame(() => {
      if (cancelled) return
      const t = markStartupOnce(STARTUP_MARKS.firstUsableFrame)
      onMarked?.(t)
    })
  })
  return () => {
    cancelled = true
    cancelAnimationFrame(raf1)
    if (raf2) cancelAnimationFrame(raf2)
  }
}

/** Reads the renderer startup waterfall from PerformanceTiming, PaintTiming, and startup marks. */
export function readStartupTimings(preload?: PreloadPerfTiming): StartupTimings {
  const nav =
    typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
      : undefined
  const paints =
    typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('paint')
      : []
  const fp = paints.find((p) => p.name === 'first-paint')
  const fcp = paints.find((p) => p.name === 'first-contentful-paint')
  const round = (v: number): number => Math.round(v * 100) / 100
  return {
    ...(preload ? { preload } : {}),
    ...(nav ? { domContentLoadedMs: round(nav.domContentLoadedEventEnd) } : {}),
    ...(nav ? { pageLoadMs: round(nav.loadEventEnd) } : {}),
    ...(fp ? { firstPaintMs: round(fp.startTime) } : {}),
    ...(fcp ? { firstContentfulPaintMs: round(fcp.startTime) } : {}),
    rendererEntryMs: firstMarkTime(STARTUP_MARKS.rendererEntry),
    rootRenderMs: firstMarkTime(STARTUP_MARKS.rootRender),
    setupGateReadyMs: firstMarkTime(STARTUP_MARKS.setupGateReady),
    shellMountedMs: firstMarkTime(STARTUP_MARKS.shellMounted),
    initialRouteMs: firstMarkTime(STARTUP_MARKS.initialRoute),
    galleryReadyMs: firstMarkTime(STARTUP_MARKS.galleryReady),
    firstUsableFrameMs: firstMarkTime(STARTUP_MARKS.firstUsableFrame)
  }
}
