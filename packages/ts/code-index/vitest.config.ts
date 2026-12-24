import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (file: string): string => fileURLToPath(new URL(`./src/${file}`, import.meta.url))

export default defineConfig({
  resolve: {
    // The tests import the package by name; run them on the source.
    alias: [
      { find: /^@osdlc\/code-index$/, replacement: src('index.ts') },
      { find: /^@osdlc\/code-index\/store$/, replacement: src('store.ts') },
      { find: /^@osdlc\/code-index\/query$/, replacement: src('query.ts') },
      { find: /^@osdlc\/code-index\/schema$/, replacement: src('schema.ts') },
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
