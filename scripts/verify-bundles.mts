import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  analyzeBuildBundles,
  formatBundleBudgetMarkdown,
  type BundleBudgetConfig
} from '../src/shared/bundle-budget.ts'

const KB = 1024

export const HYTALE_BUNDLE_BUDGET: BundleBudgetConfig = {
  product: 'hytale',
  limits: {
    // Calibrated against measured post-Step-10 Hytale build outputs (~10-15% headroom).
    maxEntryJsBytes: 540 * KB,
    maxEntryJsGzipBytes: 170 * KB,
    maxTotalEagerJsBytes: 830 * KB,
    maxTotalEagerJsGzipBytes: 275 * KB,
    maxTotalEagerCssBytes: 175 * KB,
    maxPreloadJsBytes: 16 * KB,
    maxMainJsBytes: 450 * KB
  },
  forbidden: [
    {
      name: 'zod',
      pattern: /\bZodError\b|\$zod\b/,
      reason: 'Validation schemas stay in main or lazy chunks, never the renderer entry chunk.'
    },
    {
      name: 'three',
      pattern: 'WebGLRenderer',
      reason: '3D rendering (Three.js) loads lazily with viewer/render routes.'
    },
    {
      name: 'hytale blockymodel / prefab renderer',
      pattern: 'compileBlockyModel',
      reason: 'Hytale 3D blockymodel compilation loads lazily with the 3D viewer.'
    },
    {
      name: 'hytale-edits / hytale-math',
      pattern: 'cellDisplayLabel',
      reason: 'Hytale block math and edit encoding stay out of the Gallery boot path.'
    },
    {
      name: 'n8ao / postprocessing',
      pattern: 'N8AOPass',
      reason: 'Post-processing shaders load lazily with the 3D viewer.'
    },
    {
      name: 'codemirror',
      pattern: 'cm-editor',
      reason: 'CodeMirror diff/editor loads lazily with Workspace/Diff views.'
    },
    {
      name: 'react-markdown',
      pattern: 'react-markdown',
      reason: 'Markdown rendering loads lazily with Docs, Chat, and Design Log.'
    },
    {
      name: 'cmdk',
      pattern: 'cmdk-input',
      reason: 'Command palette loads lazily on first Ctrl+K or search click.'
    },
    {
      name: 'react-resizable-panels',
      pattern: 'groupResizeBehavior',
      reason: 'Resizable dock layout loads lazily only on screens that declare docks.'
    },
    {
      name: 'ImportProjects dialog',
      pattern: 'Copy builds from an older folder',
      reason: 'Project import dialog loads lazily on first open.'
    },
    {
      name: 'NewBuildDialog / ImportSchematic',
      pattern: 'Harbor Lighthouse #2',
      reason: 'New build and prefab import controls load lazily on first open.'
    },
    {
      name: 'Settings page',
      pattern: 'Run setup again',
      reason: 'Settings route loads lazily on navigation.'
    },
    {
      name: 'PerfHud',
      pattern: 'Performance HUD (dev)',
      reason: 'Development performance HUD must be stripped from production builds.'
    }
  ]
}

function main(): void {
  const args = new Set(process.argv.slice(2))
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = path.join(repoRoot, 'out')

  if (args.has('--build') || !existsSync(path.join(outDir, 'renderer', 'index.html'))) {
    if (args.has('--build')) {
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: repoRoot,
        stdio: 'inherit'
      })
    } else {
      throw new Error(
        `Missing built output under ${outDir}. Run "npm run build" first (or pass --build).`
      )
    }
  }

  const report = analyzeBuildBundles(outDir, HYTALE_BUNDLE_BUDGET)
  if (args.has('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatBundleBudgetMarkdown(report))
  }

  if (!report.ok) {
    process.exitCode = 1
  }
}

main()
