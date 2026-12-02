// build://repo/<repo-relative path> serves workspace files; resource/cache mounts expose selected public files;
// hypack://pack/ serves the cached Hytale render pack and hypack://icon/ serves native Hytale item icons on demand.
// Nothing else on disk is reachable from the renderer.
import { existsSync, readFileSync, statSync } from 'fs'
import { basename, join } from 'path'
import { net, protocol } from 'electron'
import { pathToFileURL } from 'url'
import { WorldDimensionSchema, type Settings } from '@shared/api'
import { ENABLE_HYTALE_WORLD_SITE } from '@shared/features'
import { servedFile, under } from '../workspace/paths'
import createWorldWorker from '../world/world-worker?nodeWorker'
import { WorldWorkerPool } from '../world/world-worker-pool'
import { cacheDir, resolved } from './settings'
import { fileRevision } from './locations'
import { readZipEntry } from '../runtime/zip-reader'
import { readBlockColorsFromPack } from '../runtime/blocks'
import { isHytalePatchline } from '@shared/hytale'

let worldPool: WorldWorkerPool | null = null

function getWorldPool(): WorldWorkerPool {
  if (!worldPool) {
    worldPool = new WorldWorkerPool({
      createWorker: () => createWorldWorker({})
    })
  }
  return worldPool
}

/** Terminate the background world reader worker threads on app exit. */
export function disposeWorldPool(): void {
  worldPool?.dispose()
  worldPool = null
}

const PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  stream: true,
  corsEnabled: true
}

/** Before app ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'build', privileges: PRIVILEGES },
    { scheme: 'hypack', privileges: PRIVILEGES },
    { scheme: 'world', privileges: PRIVILEGES }
  ])
}

async function serve(file: string | null): Promise<Response> {
  if (!file) return new Response('forbidden', { status: 403 })
  const res = await net.fetch(pathToFileURL(file).toString()).catch(() => null)
  if (!res?.ok) return new Response('not found', { status: 404 })
  const headers = new Headers(res.headers)
  headers.set('Access-Control-Allow-Origin', '*') // the dev renderer is on http://localhost
  headers.set('Cache-Control', 'no-cache') // builds rewrite out/ in place
  return new Response(res.body, { status: 200, headers })
}

const SAFE_PACK_RE = /^\/([\w.-]+\.zip)$/i
const MAX_ICON_CACHE = 512
const iconCache = new Map<string, Buffer | null>()

export function clearIconCache(): void {
  iconCache.clear()
}

/** Resolves a `hypack://pack/<file>.zip?v=<rev>` request to a permitted pack path on disk, or null. */
export function resolvePackRequest(url: URL, s: Settings): string | null {
  if (url.host !== 'pack') return null
  const fileName = SAFE_PACK_RE.exec(url.pathname)?.[1]
  if (!fileName) return null
  const rev = url.searchParams.get('v')
  if (!rev) return null

  const candidates: string[] = []
  if (s.pack && basename(s.pack).toLowerCase() === fileName.toLowerCase()) {
    candidates.push(s.pack)
  }
  if (s.cache) {
    const inCache = under(join(s.cache, 'packs'), fileName)
    if (inCache) candidates.push(inCache)
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && fileRevision(candidate) === rev) return candidate
  }
  return null
}

/** Normalizes a `hypack://icon/<itemId>.png` pathname to its `Common/...` entry path, or null if unsafe. */
export function normalizeIconEntry(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const clean = decoded.replace(/^\/+/, '').replace(/\\/g, '/')
  if (!clean || clean.includes('..') || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    return null
  }
  if (!/^[\w./-]+$/.test(clean)) return null
  let rel = clean.startsWith('Common/') ? clean.slice('Common/'.length) : clean
  if (!rel.toLowerCase().endsWith('.png')) rel = `${rel}.png`
  if (!rel.includes('/')) rel = `Icons/ItemsGenerated/${rel}`
  return `Common/${rel}`
}

/** Reads a Hytale icon PNG from layered `extraPacks` (reverse priority) or vanilla `Assets.zip`. */
export function readIconBytes(entryPath: string, s: Settings): Buffer | null {
  const sources = [...(s.extraPacks ?? [])].reverse()
  if (s.assetsZip) sources.push(s.assetsZip)
  if (sources.length === 0) return null

  const cacheKey = `${sources.join('|')}|${entryPath}`
  if (iconCache.has(cacheKey)) {
    const hit = iconCache.get(cacheKey)!
    iconCache.delete(cacheKey)
    iconCache.set(cacheKey, hit)
    return hit
  }

  let found: Buffer | null = null
  for (const src of sources) {
    if (!src || !existsSync(src)) continue
    try {
      const st = statSync(src)
      if (st.isDirectory()) {
        const file = under(src, entryPath)
        if (file && existsSync(file) && statSync(file).isFile()) {
          found = readFileSync(file)
          break
        }
      } else if (st.isFile() && src.toLowerCase().endsWith('.zip')) {
        const data = readZipEntry(src, entryPath)
        if (data) {
          found = data
          break
        }
      }
    } catch {
      // skip unreadable pack source and continue fallback chain
    }
  }

  iconCache.set(cacheKey, found)
  if (iconCache.size > MAX_ICON_CACHE) {
    iconCache.delete(iconCache.keys().next().value!)
  }
  return found
}

export function handleIconRequest(url: URL, s: Settings): Response {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=3600'
  }
  const entryPath = normalizeIconEntry(url.pathname)
  if (!entryPath) return new Response('forbidden', { status: 403, headers: cors })
  const bytes = readIconBytes(entryPath, s)
  if (!bytes) return new Response('not found', { status: 404, headers: cors })
  return new Response(toResponseBody(bytes), {
    status: 200,
    headers: { ...cors, 'Content-Type': 'image/png' }
  })
}

const SAFE_COLORS_RE = /^\/([a-z0-9-]+)\.json$/i

/** Serves `hypack://colors/<patchline>.json` from the cached slim pack zip (with resource fallback). */
export function handleColorsRequest(url: URL, s: Settings): Response {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache'
  }
  const m = SAFE_COLORS_RE.exec(url.pathname)
  if (!m || !isHytalePatchline(m[1])) return new Response('forbidden', { status: 403, headers: cors })
  const pl = m[1]
  let bytes = readBlockColorsFromPack(s.cache, pl, s.pack)
  if (!bytes && s.resources) {
    const fallback = under(s.resources, 'lib/hyb/data/block_colors.json')
    if (fallback && existsSync(fallback)) {
      try {
        bytes = readFileSync(fallback)
      } catch {
        bytes = null
      }
    }
  }
  if (!bytes) return new Response('not found', { status: 404, headers: cors })
  return new Response(toResponseBody(bytes), {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' }
  })
}

const INT_PARAM_RE = /^-?\d+$/
const WORLD_VALID_TTL_MS = 10_000
const validWorldCache = new Map<string, number>()

function hasValidWorld(worldPath: string): boolean {
  const now = Date.now()
  const cachedUntil = validWorldCache.get(worldPath)
  if (cachedUntil !== undefined && now < cachedUntil) return true
  if (!existsSync(join(worldPath, 'config.json')) && !existsSync(join(worldPath, 'universe'))) {
    validWorldCache.delete(worldPath)
    return false
  }
  validWorldCache.set(worldPath, now + WORLD_VALID_TTL_MS)
  return true
}

function toResponseBody(bytes: Uint8Array): BodyInit {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer
  }
  return new Uint8Array(bytes)
}

function parseIntParam(raw: string | null): number | null {
  if (raw === null || !INT_PARAM_RE.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

/** After app ready. */
export function handleProtocols(): void {
  protocol.handle('build', (req) => {
    return serve(servedFile(req.url, resolved()))
  })
  protocol.handle('hypack', (req) => {
    const url = new URL(req.url)
    const s = resolved()
    if (url.host === 'icon') {
      return handleIconRequest(url, s)
    }
    if (url.host === 'colors') {
      return handleColorsRequest(url, s)
    }
    if (url.host === 'pack') {
      return serve(resolvePackRequest(url, s))
    }
    return serve(null)
  })
  protocol.handle('world', async (req) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    }
    if (!ENABLE_HYTALE_WORLD_SITE) {
      return new Response('world map disabled until Hytale .region.bin support', {
        status: 503,
        headers: cors
      })
    }
    try {
      const url = new URL(req.url)
      if (url.host !== 'tile') return new Response('not found', { status: 404, headers: cors })
      const world = url.searchParams.get('world') ?? ''
      const dimRes = WorldDimensionSchema.safeParse(url.searchParams.get('dim') ?? 'overworld')
      if (!world || !dimRes.success || !hasValidWorld(world)) {
        return new Response('forbidden', { status: 403, headers: cors })
      }
      if (req.signal?.aborted) return new Response(null, { status: 499, headers: cors })
      const cache = cacheDir()
      if (url.pathname === '/lowres') {
        const rx = parseIntParam(url.searchParams.get('rx'))
        const rz = parseIntParam(url.searchParams.get('rz'))
        if (rx === null || rz === null) {
          return new Response('bad params', { status: 400, headers: cors })
        }
        const bytes = await getWorldPool().readLowres(world, dimRes.data, rx, rz, cache, req.signal)
        if (!bytes) return new Response(null, { status: 204, headers: cors })
        return new Response(toResponseBody(bytes), {
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/octet-stream' }
        })
      }
      if (url.pathname === '/hires') {
        const cx = parseIntParam(url.searchParams.get('cx'))
        const cz = parseIntParam(url.searchParams.get('cz'))
        if (cx === null || cz === null) {
          return new Response('bad params', { status: 400, headers: cors })
        }
        const bytes = await getWorldPool().readHires(world, dimRes.data, cx, cz, cache, req.signal)
        if (!bytes) return new Response(null, { status: 204, headers: cors })
        return new Response(toResponseBody(bytes), {
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/octet-stream' }
        })
      }
      return new Response('not found', { status: 404, headers: cors })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return new Response(null, { status: 499, headers: cors })
      }
      console.error('[world://]', req.url, err)
      return new Response('error', { status: 500, headers: cors })
    }
  })
}
