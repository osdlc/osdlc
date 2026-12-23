import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    // The examples and tests/conformance.ts import the package by name. Point the name at the
    // source, not dist/. The source still needs data/harness-knowledge.json, which the build writes.
    alias: [{ find: /^@osdlc\/harness-knowledge$/, replacement: src('./src/index.ts') }],
  },
  test: {
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
    },
  },
})
