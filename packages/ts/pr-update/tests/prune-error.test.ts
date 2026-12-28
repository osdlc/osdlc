import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EXIT, captureContext } from '@osdlc/cli-tool'
import { afterAll, expect, test, vi } from 'vitest'

import { main } from '../src/cli.ts'
import { fakeTools, isolatedEnv } from './support.ts'

// An `update --apply` that used the cache, and a prune after it that fails before it walks.
vi.mock('../src/update.ts', async (original) => ({
  ...(await original<typeof import('../src/update.ts')>()),
  runUpdate: vi.fn(async () => ({
    applied: true,
    madeTargetWorktree: true,
    repos: [],
    counts: { updated: 0, upToDate: 0, conflict: 0, failed: 0, skipped: 0 },
    results: [],
    skipped: [],
    notFound: [],
  })),
}))
vi.mock('../src/prune.ts', async (original) => ({
  ...(await original<typeof import('../src/prune.ts')>()),
  pruneMirror: vi.fn(() => {
    throw new Error('the cache is gone\nat line 2')
  }),
}))

const cwd = mkdtempSync(join(tmpdir(), 'pr-update-prune-error-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

test('a prune that fails as a whole is a note and `pruned.error`, and the run still ends well', async () => {
  const ctx = captureContext({ cwd, env: isolatedEnv(cwd) })
  const code = await main(['update', '--repo', 'o/r', '--apply', '--json'], ctx, fakeTools)
  expect(code, ctx.io.err).toBe(EXIT.ok)
  expect(JSON.parse(ctx.io.out).pruned).toEqual({
    removed: [],
    skipped: [],
    failed: [],
    freedBytes: 0,
    error: 'the cache is gone',
  })
  expect(ctx.io.err).toContain('pruning after the run failed: the cache is gone')
})
