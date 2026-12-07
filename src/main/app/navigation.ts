import { pathToFileURL } from 'url'

/**
 * Allows navigation only within the renderer origin in dev (`isDev && devUrl`)
 * or to the packaged renderer `index.html` file URL in production.
 */
export function isAllowedNavigationUrl(
  url: string,
  opts: { isDev: boolean; devUrl?: string; indexHtmlPath: string }
): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (opts.isDev && opts.devUrl) {
    try {
      const allowed = new URL(opts.devUrl)
      return parsed.protocol === allowed.protocol && parsed.origin === allowed.origin
    } catch {
      return false
    }
  }
  if (parsed.protocol !== 'file:') return false
  const expected = pathToFileURL(opts.indexHtmlPath)
  if (parsed.hostname !== expected.hostname) return false
  const norm = (p: string): string => {
    const decoded = decodeURIComponent(p)
    return process.platform === 'win32' ? decoded.toLowerCase() : decoded
  }
  return norm(parsed.pathname) === norm(expected.pathname)
}
