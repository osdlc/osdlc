import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// The examples import this package by name; the aliases resolve those names to the sources.
// `@osdlc/pack-schema`, which the generated modules import, resolves to its built dist/.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@osdlc\/pack-document\/(types|packs|validate)$/, replacement: here('./src/$1.ts') },
    ],
  },
  test: {
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**'],
      reporter: ['text'],
    },
  },
})
