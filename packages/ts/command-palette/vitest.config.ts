import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    // The examples and tests import the package by name. Point the name at the
    // source so they need no build.
    alias: [
      { find: /^@osdlc\/command-palette$/, replacement: src('./src/index.ts') },
      { find: /^@osdlc\/command-palette\/vue$/, replacement: src('./src/vue/index.ts') },
    ],
  },
  test: {
    // The core's tests run under Node, which proves it needs no DOM. Each test of the Vue layer
    // asks for jsdom with a `@vitest-environment` comment.
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
    },
  },
})
