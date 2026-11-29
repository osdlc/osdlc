import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // The examples import the package by name; run them on the source.
    alias: [
      {
        find: /^@osdlc\/pr-update$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    // The tests run real git (clones, merges, rebases, worktrees) and a test
    // can make several updates in a row; on a loaded CI runner that passes the
    // 5 s default.
    testTimeout: 20000,
    // pr-update makes its own commits (merges, rebases) in the fixtures' repos.
    // A runner with no git identity configured, such as a Linux CI image,
    // would refuse them, so the tests name one.
    //
    // git reads no global or system config, so a developer's settings (an
    // `insteadOf`, a hook path) cannot change what a test sees. The variables
    // blanked below, and why, are in `isolatedEnv` (tests/support.ts), which
    // each CLI test also gives its run.
    env: {
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_CONFIG_GLOBAL: fileURLToPath(new URL('./tests/empty.gitconfig', import.meta.url)),
      GIT_CONFIG_NOSYSTEM: '1',
      OSDLC_REPOSITORIES: '',
      PR_UPDATE_MACHINE_CONFIG: '',
      PR_UPDATE_HOME: '',
    },
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    // A test, and a hook that builds its fixtures, run real git many times
    // over. Starting a process costs several times more on Windows, where the
    // defaults (5 s and 10 s) are not enough.
    ...(process.platform === 'win32' ? { testTimeout: 30_000, hookTimeout: 60_000 } : {}),
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
    },
  },
})
