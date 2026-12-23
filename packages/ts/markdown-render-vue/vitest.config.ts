import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

// Component tests opt into jsdom per file (`// @vitest-environment jsdom`): jsdom
// replaces the global URL, which breaks `new URL(..., import.meta.url)` elsewhere.
export default defineConfig({
  resolve: {
    // The examples import the package by name. Point the name at the source.
    // The core resolves to its source too, so a change there needs no rebuild. The other
    // workspace packages resolve to their dist/, so build those first.
    alias: [
      {
        find: /^@osdlc\/markdown-render$/,
        replacement: fileURLToPath(new URL('../markdown-render/src/index.ts', import.meta.url)),
      },
      {
        find: /^@osdlc\/markdown-render\/shiki$/,
        replacement: fileURLToPath(new URL('../markdown-render/src/shiki.ts', import.meta.url)),
      },
      {
        find: /^@osdlc\/markdown-render-vue$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    // Tests that draw a real mermaid fence load the mermaid package; on a loaded machine that
    // can pass the 5 s default.
    testTimeout: 20000,
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
    },
  },
})
