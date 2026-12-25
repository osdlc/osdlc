import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

// The examples, run as a consumer runs them: the package name resolves to the
// built dist/, as its `exports` map says, and not to src/ as the unit tests'
// config has it. `pnpm run examples` runs this after `pnpm run build`.
const dist = (file: string): string => fileURLToPath(new URL(`../dist/${file}`, import.meta.url))

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  resolve: {
    alias: [
      { find: /^@osdlc\/workstation-cleaner$/, replacement: dist('index.js') },
      { find: /^@osdlc\/workstation-cleaner\/(plugin|testing)$/, replacement: dist('$1.js') },
    ],
  },
  test: {
    include: ['examples/**/*.test.ts'],
    testTimeout: 20000,
    // The examples make git commits. A runner with no git identity, such as a
    // Linux CI image, would refuse them, so they name one.
    env: {
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
  },
})
