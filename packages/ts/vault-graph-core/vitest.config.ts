import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const src = (file: string): string => fileURLToPath(new URL(`./src/${file}`, import.meta.url))

export default defineConfig({
  resolve: {
    // The example imports the package by name; run it on the source.
    alias: [{ find: /^@osdlc\/vault-graph-core$/, replacement: src('index.ts') }],
  },
  test: {
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
  },
})
