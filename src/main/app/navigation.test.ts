import { pathToFileURL } from 'url'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { isAllowedNavigationUrl } from './navigation'

describe('isAllowedNavigationUrl', () => {
  const indexHtmlPath = resolve('out/renderer/index.html')
  const indexUrl = pathToFileURL(indexHtmlPath).href

  it('allows exact origin in dev mode and rejects spoofing or other protocols', () => {
    const opts = { isDev: true, devUrl: 'http://localhost:5173', indexHtmlPath }
    expect(isAllowedNavigationUrl('http://localhost:5173/', opts)).toBe(true)
    expect(isAllowedNavigationUrl('http://localhost:5173/#/gallery', opts)).toBe(true)
    expect(isAllowedNavigationUrl('http://localhost:5173.evil.example/', opts)).toBe(false)
    expect(isAllowedNavigationUrl('https://localhost:5173/', opts)).toBe(false)
    expect(isAllowedNavigationUrl('http://localhost:5174/', opts)).toBe(false)
    expect(isAllowedNavigationUrl('https://example.com', opts)).toBe(false)
    expect(isAllowedNavigationUrl(indexUrl, opts)).toBe(false)
    expect(isAllowedNavigationUrl('not-a-url', opts)).toBe(false)
  })

  it('ignores devUrl when not in dev mode and restricts file: navigation to index.html', () => {
    const opts = { isDev: false, devUrl: 'http://localhost:5173', indexHtmlPath }
    expect(isAllowedNavigationUrl('http://localhost:5173/', opts)).toBe(false)
    expect(isAllowedNavigationUrl(indexUrl, opts)).toBe(true)
    expect(isAllowedNavigationUrl(`${indexUrl}#/workspace/castle`, opts)).toBe(true)
    expect(isAllowedNavigationUrl(`${indexUrl}?v=1`, opts)).toBe(true)
    expect(
      isAllowedNavigationUrl(pathToFileURL(resolve('out/renderer/other.html')).href, opts)
    ).toBe(false)
    expect(isAllowedNavigationUrl('file://evil-host/share/index.html', opts)).toBe(false)
    expect(isAllowedNavigationUrl('https://example.com', opts)).toBe(false)
  })
})
