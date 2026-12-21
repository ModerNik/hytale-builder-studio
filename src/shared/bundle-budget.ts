// Pure bundle budget & eager-chunk verifier for Electron renderer, preload, and main outputs.
// Runs in Node scripts and Vitest without Electron or DOM dependencies.
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

export interface ForbiddenEagerRule {
  /** Human-readable name of the deferred library or lazy feature. */
  name: string
  /** Substring or regular expression that must not appear in any eager renderer JS chunk. */
  pattern: string | RegExp
  /** Short explanation of why this belongs in a lazy chunk. */
  reason: string
}

export interface BundleBudgetLimits {
  maxEntryJsBytes: number
  maxEntryJsGzipBytes: number
  maxTotalEagerJsBytes: number
  maxTotalEagerJsGzipBytes: number
  maxTotalEagerCssBytes: number
  maxPreloadJsBytes: number
  maxMainJsBytes: number
}

export interface BundleBudgetConfig {
  product: 'minecraft' | 'hytale'
  limits: BundleBudgetLimits
  forbidden: readonly ForbiddenEagerRule[]
}

export interface BundleFileStat {
  file: string
  bytes: number
  gzipBytes: number
}

export interface BundleBudgetCheck {
  name: string
  actualBytes: number
  budgetBytes: number
  ok: boolean
  headroomPct: number
}

export interface ForbiddenEagerHit {
  rule: string
  reason: string
  files: string[]
}

export interface BundleBudgetReport {
  product: 'minecraft' | 'hytale'
  ok: boolean
  entryJs: BundleFileStat | null
  eagerJs: BundleFileStat[]
  eagerCss: BundleFileStat[]
  preloadJs: BundleFileStat | null
  mainJs: BundleFileStat | null
  totals: {
    entryJsBytes: number
    entryJsGzipBytes: number
    totalEagerJsBytes: number
    totalEagerJsGzipBytes: number
    totalEagerCssBytes: number
    totalEagerCssGzipBytes: number
    eagerJsChunkCount: number
    preloadJsBytes: number
    mainJsBytes: number
  }
  checks: BundleBudgetCheck[]
  forbiddenHits: ForbiddenEagerHit[]
}

const SCRIPT_MODULE_RE = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>/gi
const LINK_TAG_RE = /<link\b[^>]*>/gi
const ATTR_REL_RE = /\brel=["']([^"']+)["']/i
const ATTR_HREF_RE = /\bhref=["']([^"']+)["']/i

function normalizeAssetRef(ref: string): string {
  return ref.replace(/^\.\//, '').replace(/^\//, '').split('?')[0].split('#')[0]
}

/** Extracts the entry module script, modulepreload JS chunks, and eager stylesheets from built index.html. */
export function extractHtmlAssets(html: string): {
  entryJs: string | null
  modulePreloads: string[]
  stylesheets: string[]
} {
  let entryJs: string | null = null
  const modulePreloads: string[] = []
  const stylesheets: string[] = []

  for (const m of html.matchAll(SCRIPT_MODULE_RE)) {
    const ref = normalizeAssetRef(m[1])
    if (ref.endsWith('.js') && !entryJs) entryJs = ref
  }

  for (const m of html.matchAll(LINK_TAG_RE)) {
    const tag = m[0]
    const rel = ATTR_REL_RE.exec(tag)?.[1]?.toLowerCase()
    const href = ATTR_HREF_RE.exec(tag)?.[1]
    if (!rel || !href) continue
    const ref = normalizeAssetRef(href)
    if (rel === 'modulepreload' && ref.endsWith('.js')) modulePreloads.push(ref)
    else if (rel === 'stylesheet' && ref.endsWith('.css')) stylesheets.push(ref)
  }

  return { entryJs, modulePreloads, stylesheets }
}

// Matches static ESM import/export-from specifiers in minified Rollup/Rolldown/Vite output while ignoring dynamic import(...).
const STATIC_FROM_RE =
  /\b(?:import|export)(?:\s*(?:\{[^"'`()]*\}|\*(?:\s*as\s+[\w$]+)?)|\s+[\w$]+(?:\s*,\s*(?:\{[^"'`()]*\}|\*\s*as\s+[\w$]+))?)\s*from\s*["'](\.\.?\/[^"']+\.js)["']/g
const STATIC_SIDE_EFFECT_RE = /(?:^|[;{}])\s*import\s*["'](\.\.?\/[^"']+\.js)["']/g

/** Extracts relative static ESM `.js` imports from a built chunk without matching dynamic `import(...)`. */
export function extractStaticJsImports(code: string): string[] {
  const out = new Set<string>()
  for (const m of code.matchAll(STATIC_FROM_RE)) out.add(m[1])
  for (const m of code.matchAll(STATIC_SIDE_EFFECT_RE)) out.add(m[1])
  return [...out]
}

function measureFile(absPath: string, relLabel: string): BundleFileStat {
  const buf = readFileSync(absPath)
  return {
    file: relLabel,
    bytes: buf.length,
    gzipBytes: gzipSync(buf, { level: 9 }).length
  }
}

function makeCheck(name: string, actualBytes: number, budgetBytes: number): BundleBudgetCheck {
  const ok = actualBytes <= budgetBytes
  const headroomPct =
    budgetBytes > 0 ? Math.round(((budgetBytes - actualBytes) / budgetBytes) * 1000) / 10 : 0
  return { name, actualBytes, budgetBytes, ok, headroomPct }
}

function matchesRule(code: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') return code.includes(pattern)
  pattern.lastIndex = 0
  return pattern.test(code)
}

/**
 * Inspects a built `out/` directory (renderer, preload, main), walks the exact eager renderer chunk graph,
 * verifies numeric size budgets, and checks that deferred heavy libraries did not leak into eager JS.
 */
export function analyzeBuildBundles(
  outDir: string,
  config: BundleBudgetConfig
): BundleBudgetReport {
  const rendererDir = path.join(outDir, 'renderer')
  const indexHtmlPath = path.join(rendererDir, 'index.html')
  if (!existsSync(indexHtmlPath)) {
    throw new Error(`Missing built renderer entry at ${indexHtmlPath}. Run "npm run build" first.`)
  }

  const html = readFileSync(indexHtmlPath, 'utf8')
  const { entryJs: entryRef, modulePreloads, stylesheets } = extractHtmlAssets(html)
  if (!entryRef) {
    throw new Error(`Could not find an entry <script type="module"> in ${indexHtmlPath}`)
  }

  const visited = new Set<string>()
  const queue: string[] = [entryRef, ...modulePreloads]
  const codeByFile = new Map<string, string>()
  const eagerJs: BundleFileStat[] = []

  while (queue.length > 0) {
    const rel = queue.shift()!.replaceAll('\\', '/')
    if (visited.has(rel)) continue
    visited.add(rel)
    const abs = path.resolve(rendererDir, rel)
    if (!existsSync(abs) || !statSync(abs).isFile()) continue

    const stat = measureFile(abs, rel)
    eagerJs.push(stat)
    const code = readFileSync(abs, 'utf8')
    codeByFile.set(rel, code)

    const baseDir = path.posix.dirname(rel)
    for (const spec of extractStaticJsImports(code)) {
      const resolved = path.posix.normalize(path.posix.join(baseDir, spec))
      if (!visited.has(resolved)) queue.push(resolved)
    }
  }

  eagerJs.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file))
  const entryJs = eagerJs.find((f) => f.file === entryRef) ?? null

  const eagerCss: BundleFileStat[] = []
  for (const rel of new Set(stylesheets)) {
    const abs = path.resolve(rendererDir, rel)
    if (existsSync(abs) && statSync(abs).isFile()) {
      eagerCss.push(measureFile(abs, rel))
    }
  }
  eagerCss.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file))

  const preloadPath = path.join(outDir, 'preload', 'index.js')
  const preloadJs = existsSync(preloadPath) ? measureFile(preloadPath, 'preload/index.js') : null

  const mainPath = path.join(outDir, 'main', 'index.js')
  const mainJs = existsSync(mainPath) ? measureFile(mainPath, 'main/index.js') : null

  const totalEagerJsBytes = eagerJs.reduce((s, f) => s + f.bytes, 0)
  const totalEagerJsGzipBytes = eagerJs.reduce((s, f) => s + f.gzipBytes, 0)
  const totalEagerCssBytes = eagerCss.reduce((s, f) => s + f.bytes, 0)
  const totalEagerCssGzipBytes = eagerCss.reduce((s, f) => s + f.gzipBytes, 0)
  const entryJsBytes = entryJs?.bytes ?? 0
  const entryJsGzipBytes = entryJs?.gzipBytes ?? 0
  const preloadJsBytes = preloadJs?.bytes ?? 0
  const mainJsBytes = mainJs?.bytes ?? 0

  const { limits } = config
  const checks: BundleBudgetCheck[] = [
    makeCheck('renderer entry JS (raw)', entryJsBytes, limits.maxEntryJsBytes),
    makeCheck('renderer entry JS (gzip)', entryJsGzipBytes, limits.maxEntryJsGzipBytes),
    makeCheck('renderer total eager JS (raw)', totalEagerJsBytes, limits.maxTotalEagerJsBytes),
    makeCheck(
      'renderer total eager JS (gzip)',
      totalEagerJsGzipBytes,
      limits.maxTotalEagerJsGzipBytes
    ),
    makeCheck('renderer total eager CSS (raw)', totalEagerCssBytes, limits.maxTotalEagerCssBytes),
    makeCheck('preload JS (raw)', preloadJsBytes, limits.maxPreloadJsBytes),
    makeCheck('main JS (raw)', mainJsBytes, limits.maxMainJsBytes)
  ]

  const forbiddenHits: ForbiddenEagerHit[] = []
  for (const rule of config.forbidden) {
    const files: string[] = []
    for (const [file, code] of codeByFile) {
      if (matchesRule(code, rule.pattern)) files.push(file)
    }
    if (files.length > 0) {
      forbiddenHits.push({ rule: rule.name, reason: rule.reason, files })
    }
  }

  const ok = checks.every((c) => c.ok) && forbiddenHits.length === 0

  return {
    product: config.product,
    ok,
    entryJs,
    eagerJs,
    eagerCss,
    preloadJs,
    mainJs,
    totals: {
      entryJsBytes,
      entryJsGzipBytes,
      totalEagerJsBytes,
      totalEagerJsGzipBytes,
      totalEagerCssBytes,
      totalEagerCssGzipBytes,
      eagerJsChunkCount: eagerJs.length,
      preloadJsBytes,
      mainJsBytes
    },
    checks,
    forbiddenHits
  }
}

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`

export function formatBundleBudgetMarkdown(report: BundleBudgetReport): string {
  const lines: string[] = [
    `# Bundle Budget Report — ${report.product} (${report.ok ? 'PASS' : 'FAIL'})`,
    '',
    `- **Eager JS chunks:** ${report.totals.eagerJsChunkCount} (${kb(report.totals.totalEagerJsBytes)} raw · ${kb(report.totals.totalEagerJsGzipBytes)} gzip)`,
    `- **Eager CSS files:** ${report.eagerCss.length} (${kb(report.totals.totalEagerCssBytes)} raw · ${kb(report.totals.totalEagerCssGzipBytes)} gzip)`,
    '',
    '## Budget checks',
    '',
    '| Metric | Actual | Budget | Headroom | Status |',
    '| --- | ---: | ---: | ---: | --- |'
  ]

  for (const c of report.checks) {
    const headroom = `${c.headroomPct >= 0 ? '+' : ''}${c.headroomPct.toFixed(1)}%`
    lines.push(
      `| ${c.name} | ${kb(c.actualBytes)} | ${kb(c.budgetBytes)} | ${headroom} | ${c.ok ? 'PASS' : 'FAIL'} |`
    )
  }

  lines.push(
    '',
    '## Largest eager renderer JS chunks',
    '',
    '| Chunk | Raw | Gzip |',
    '| --- | ---: | ---: |'
  )
  for (const f of report.eagerJs.slice(0, 10)) {
    lines.push(`| \`${f.file}\` | ${kb(f.bytes)} | ${kb(f.gzipBytes)} |`)
  }

  if (report.forbiddenHits.length > 0) {
    lines.push('', '## Forbidden eager imports detected', '')
    for (const hit of report.forbiddenHits) {
      lines.push(
        `- **${hit.rule}** (${hit.reason}): ${hit.files.map((f) => `\`${f}\``).join(', ')}`
      )
    }
  } else {
    lines.push('', '## Forbidden eager imports', '', 'None detected.')
  }

  return lines.join('\n')
}
