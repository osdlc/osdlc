import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// Suites that need a DOM register happy-dom themselves (the Vue ones via tests/setup-dom.ts).
export default defineConfig({
  resolve: {
    // The examples and tests import the package by name. Point the name at the
    // source so they need no build. The siblings resolve to their source too,
    // so a fresh checkout needs no build first.
    alias: [
      { find: /^@osdlc\/markdown-editor$/, replacement: src('./src/index.ts') },
      { find: /^@osdlc\/markdown-editor\/vue$/, replacement: src('./src/vue/index.ts') },
      { find: /^@osdlc\/markdown-editor\/limits$/, replacement: src('./src/limits.ts') },
    ],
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
