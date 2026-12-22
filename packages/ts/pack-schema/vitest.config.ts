import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// The fixture packs' generated modules import this package and each other by package name, as
// real packs do; the aliases resolve those names to the sources and the fixtures. The `./ir`
// and `./zod` subpaths come first, so the bare name does not swallow them.
export default defineConfig({
  resolve: {
    alias: [
      { find: '@osdlc/pack-schema/zod', replacement: here('./src/emit/zod.ts') },
      { find: '@osdlc/pack-schema/ir', replacement: here('./src/ir.ts') },
      { find: /^@osdlc\/pack-schema$/, replacement: here('./src/index.ts') },
      {
        find: /^@osdlc\/pack-([a-z0-9-]+)\/packs$/,
        replacement: here('./tests/fixtures/$1/generated/packs.ts'),
      },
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
