import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    // The examples import the package by name. Point the name at the source,
    // so the tests need no build.
    alias: [{ find: /^@osdlc\/review-state$/, replacement: src('./src/index.ts') }],
  },
  test: {
    // Each command-line test starts the CLI and git several times; on a loaded
    // CI runner one can pass the 5 s default.
    testTimeout: 60000,
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
    },
  },
})
