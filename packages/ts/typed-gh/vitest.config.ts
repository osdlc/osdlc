import { fileURLToPath } from 'node:url'

import { configDefaults, defineConfig } from 'vitest/config'

const src = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/**
 * `vitest run` runs the unit tests and examples. `vitest run --mode
 * gh-releases` (`pnpm run test:gh-releases`) runs only the tests in
 * `tests/gh-releases/`, which download gh releases and run them against a
 * fake GitHub API.
 */
export default defineConfig(({ mode }) => {
  const releases = mode === 'gh-releases'
  return {
    resolve: {
      // The examples import the package by name. Run them on the source, so they
      // need no build. The subpath first, then the bare name.
      alias: [
        { find: /^@osdlc\/typed-gh\/testing$/, replacement: src('./src/testing.ts') },
        { find: /^@osdlc\/typed-gh$/, replacement: src('./src/index.ts') },
      ],
    },
    test: {
      // Real git, sh and gh spawns on a loaded machine can pass the 5 s default.
      // A release run makes hundreds of gh calls.
      testTimeout: releases ? 600_000 : 20000,
      include: releases
        ? ['tests/gh-releases/**/*.test.ts']
        : ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
      exclude: releases
        ? configDefaults.exclude
        : [...configDefaults.exclude, 'tests/gh-releases/**'],
      coverage: {
        provider: 'v8',
        include: ['src/**/*.ts'],
        reporter: ['text'],
      },
    },
  }
})
