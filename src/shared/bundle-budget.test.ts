import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  analyzeBuildBundles,
  extractHtmlAssets,
  extractStaticJsImports,
  formatBundleBudgetMarkdown,
  type BundleBudgetConfig
} from './bundle-budget'

const tempDirs: string[] = []

function makeOutDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'hy-bundle-budget-'))
  tempDirs.push(dir)
  mkdirSync(path.join(dir, 'renderer', 'assets'), { recursive: true })
  mkdirSync(path.join(dir, 'preload'), { recursive: true })
  mkdirSync(path.join(dir, 'main'), { recursive: true })
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bundle-budget', () => {
  it('extracts entry JS, modulepreloads, and stylesheets from built index.html', () => {
    const html = `
      <!doctype html>
      <html><head>
        <script src="./theme.js"></script>
        <script type="module" crossorigin src="./assets/index-abc.js"></script>
        <link rel="modulepreload" crossorigin href="./assets/vendor-123.js">
        <link rel="stylesheet" crossorigin href="./assets/index-xyz.css">
      </head></html>
    `
    expect(extractHtmlAssets(html)).toEqual({
      entryJs: 'assets/index-abc.js',
      modulePreloads: ['assets/vendor-123.js'],
      stylesheets: ['assets/index-xyz.css']
    })
  })

  it('extracts static ESM imports while ignoring dynamic import() calls', () => {
    const code = `
      import{a as b}from"./shared-1.js";
      import*as ns from"./ns.js";
      import def,{x}from"./default-named.js";
      import"./side-effect.js";
      export{c}from"./reexport.js";
      export*from"./star.js";
      const lazy = () => import("./heavy-three.js");
    `
    expect(extractStaticJsImports(code).sort()).toEqual([
      './default-named.js',
      './ns.js',
      './reexport.js',
      './shared-1.js',
      './side-effect.js',
      './star.js'
    ])
  })

  it('passes within budget and catches size or forbidden-module regressions', () => {
    const outDir = makeOutDir()
    writeFileSync(
      path.join(outDir, 'renderer', 'index.html'),
      `<script type="module" src="./assets/index-a.js"></script><link rel="stylesheet" href="./assets/index-a.css">`
    )
    writeFileSync(
      path.join(outDir, 'renderer', 'assets', 'index-a.js'),
      `import"./shared-b.js";const loadLazy=()=>import("./lazy-three.js");console.log(loadLazy);`
    )
    writeFileSync(path.join(outDir, 'renderer', 'assets', 'shared-b.js'), `export const ok = true;`)
    writeFileSync(
      path.join(outDir, 'renderer', 'assets', 'lazy-three.js'),
      `export const WebGLRenderer = "THREE.WebGLRenderer";`
    )
    writeFileSync(path.join(outDir, 'renderer', 'assets', 'index-a.css'), `body{color:#fff}`)
    writeFileSync(path.join(outDir, 'preload', 'index.js'), `exports.ok=1;`)
    writeFileSync(path.join(outDir, 'main', 'index.js'), `console.log("main");`)

    const config: BundleBudgetConfig = {
      product: 'hytale',
      limits: {
        maxEntryJsBytes: 4096,
        maxEntryJsGzipBytes: 2048,
        maxTotalEagerJsBytes: 8192,
        maxTotalEagerJsGzipBytes: 4096,
        maxTotalEagerCssBytes: 2048,
        maxPreloadJsBytes: 2048,
        maxMainJsBytes: 4096
      },
      forbidden: [{ name: 'three', pattern: 'THREE.WebGLRenderer', reason: '3D viewer stays lazy' }]
    }

    const okReport = analyzeBuildBundles(outDir, config)
    expect(okReport.ok).toBe(true)
    expect(okReport.totals.eagerJsChunkCount).toBe(2)
    expect(okReport.forbiddenHits).toEqual([])
    expect(formatBundleBudgetMarkdown(okReport)).toContain('PASS')

    writeFileSync(
      path.join(outDir, 'renderer', 'assets', 'shared-b.js'),
      `export const leaked = "THREE.WebGLRenderer";`
    )
    const badReport = analyzeBuildBundles(outDir, {
      ...config,
      limits: { ...config.limits, maxEntryJsBytes: 10 }
    })
    expect(badReport.ok).toBe(false)
    expect(badReport.forbiddenHits).toHaveLength(1)
    expect(badReport.forbiddenHits[0].files).toEqual(['assets/shared-b.js'])
    expect(badReport.checks.find((c) => c.name === 'renderer entry JS (raw)')?.ok).toBe(false)
    expect(formatBundleBudgetMarkdown(badReport)).toContain('FAIL')
  })
})
