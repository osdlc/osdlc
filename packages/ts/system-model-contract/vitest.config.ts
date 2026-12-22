import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// The examples import this package by name; the aliases resolve those names to the sources.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@osdlc\/system-model-contract\/registry$/, replacement: here('./src/registry.ts') },
      { find: /^@osdlc\/system-model-contract$/, replacement: here('./src/index.ts') },
    ],
  },
  test: {
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: { provider: 'v8', include: ['src/**/*.ts'], reporter: ['text'] },
  },
})
