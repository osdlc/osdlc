import { fileURLToPath } from 'node:url'

import { configDefaults, defineConfig } from 'vitest/config'

/**
 * `vitest run` runs the unit tests and examples. `vitest run --mode
 * gh-releases` (`pnpm run test:gh-releases`) runs only the tests in
 * `tests/gh-releases/`, which run gh releases against `@osdlc/typed-gh`'s fake
 * GitHub API.
 */
export default defineConfig(({ mode }) => {
  const releases = mode === 'gh-releases'
  return {
    resolve: {
      // The examples import the package by name; run them on the source.
      alias: [
        {
          find: /^@osdlc\/code-host$/,
          replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
        },
      ],
    },
    test: {
      // A release run makes a hundred gh calls, and downloads the releases first.
      ...(releases ? { testTimeout: 600_000 } : {}),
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
