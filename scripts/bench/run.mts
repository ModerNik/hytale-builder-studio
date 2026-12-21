import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const SUITES = new Set(['workspace', 'viewer', 'agent'])

async function main(): Promise<void> {
  const [suite, ...rest] = process.argv.slice(2)
  if (!suite || !SUITES.has(suite)) {
    throw new Error(`Usage: node scripts/bench/run.mts <${[...SUITES].join('|')}> [options]`)
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const server = await createServer({
    root: repoRoot,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
    resolve: {
      alias: {
        '@': path.resolve(repoRoot, 'src/renderer/src'),
        '@shared': path.resolve(repoRoot, 'src/shared')
      }
    }
  })

  try {
    const mod = (await server.ssrLoadModule(`/scripts/bench/${suite}.ts`)) as {
      run: (repoRoot: string, argv: string[]) => Promise<void>
    }
    await mod.run(repoRoot, rest)
  } finally {
    await server.close()
  }
}

await main()
