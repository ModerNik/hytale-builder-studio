import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // the renderer's alias (electron.vite.config.ts), so lib modules that import app helpers load in tests
  resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared') } },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // real file and git tests starve past the 5 s default when several agents run checks at once
    testTimeout: 30_000,
    // leave CPU for lint, typecheck and other agents; CI runs one suite per machine
    maxWorkers: process.env.CI ? undefined : '50%',
    globalSetup: ['src/main/testing/test-temp.ts']
  }
})
