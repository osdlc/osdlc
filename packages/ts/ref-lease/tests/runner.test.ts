/**
 * The `runner` option: every git call goes through it, against a real bare authority.
 */

import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git, withoutRepositoryVars } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  buildLeaseCommit,
  casCreate,
  casDelete,
  casReplace,
  checkNamespaceConflict,
  claim,
  fetchNamespace,
  fetchRef,
  refStore,
  release,
  updateWithRetry,
  type GitOptions,
} from '@osdlc/ref-lease'

import { makePair, REF, type Pair } from './_fixture.ts'

// Each pass is a few pushes; a busy machine needs more than the default 5s.
vi.setConfig({ testTimeout: 30_000 })

interface P {
  holder: string
  n: number
}
const decode = (v: unknown): P => v as P

let env: Pair
beforeEach(() => {
  env = makePair()
})
afterEach(() => {
  vi.unstubAllEnvs()
  env.cleanup()
})

/**
 * One pass through every operation and recipe, with `git` on each call. Each read finds a ref, so
 * a read that skipped `git` would fetch or look up objects somewhere else.
 */
function everyOperation(git: GitOptions): void {
  const a = env.authority
  checkNamespaceConflict(a, 'refs/locks', git)
  const first = buildLeaseCommit({ holder: 'a', n: 1 }, git)
  casCreate(a, REF, first, git)
  const second = buildLeaseCommit({ holder: 'a', n: 2 }, { ...git, parentSha: first })
  casReplace(a, REF, first, second, git)
  expect(fetchRef(a, REF, { ...git, decode }).payload.n).toBe(2)

  // Taken over from the lease above, then changed and released.
  const got = claim<P>(a, REF, {
    ...git,
    decode,
    build: (prev) => ({ holder: 'b', n: (prev?.n ?? 0) + 1 }),
    isLive: () => false,
  })
  expect(got).toMatchObject({ won: true, payload: { n: 3 } })
  const out = updateWithRetry<P>(a, REF, (cur) => ({ holder: 'b', n: (cur?.payload.n ?? 0) + 1 }), {
    ...git,
    decode,
  })
  expect(out).toMatchObject({ kind: 'written', payload: { n: 4 } })
  if (out.kind === 'written') expect(release(a, REF, out.sha, git)).toBe(true)
  const last = buildLeaseCommit({ holder: 'c', n: 5 }, git)
  casCreate(a, REF, last, git)
  expect(Object.keys(fetchNamespace(a, 'refs/locks', git))).toEqual([REF])
  casDelete(a, REF, last, git)

  const store = refStore<P>({ remote: a, prefix: 'refs/records/', decode, ...git })
  store.update('k', () => ({ holder: 'a', n: 6 }))
  store.update('k', (cur) => ({ holder: 'a', n: (cur?.n ?? 0) + 1 }))
  // A second store loads what the first wrote.
  const again = refStore<P>({ remote: a, prefix: 'refs/records/', decode, ...git })
  expect(again.get('k')?.n).toBe(7)
  store.update('j', () => ({ holder: 'a', n: 8 }))
  expect(again.prune((p) => p.n === 7)).toBe(1)
}

describe('runner', () => {
  test('runs every git call, in cwd', () => {
    const real = spawnRunner('git', { absolutePathOnly: true })
    const calls: { argv: string[]; cwd: string }[] = []
    const runner: CommandRunner = {
      binary: 'git',
      run: (argv, opts) => {
        calls.push({ argv, cwd: opts.cwd })
        return real.run(argv, opts)
      },
    }
    everyOperation({ cwd: env.worker, runner })

    expect(calls.every((c) => c.cwd === env.worker)).toBe(true)
    const verbs = new Set(calls.flatMap((c) => c.argv))
    for (const verb of [
      'ls-remote',
      'hash-object',
      'mktree',
      'commit-tree',
      'push',
      'update-ref',
      'fetch',
      'show',
    ]) {
      expect(verbs, verb).toContain(verb)
    }
  })

  // A git hook exports GIT_DIR. A git call that inherits it acts on that repository instead of
  // cwd's, so a call that skipped the runner would write its objects or mirror refs there.
  describe('with GIT_DIR naming another repository', () => {
    let decoy: string
    beforeEach(() => {
      decoy = makeGitFixture({ dir: join(env.root, 'decoy') }).dir
    })

    /** Whether `dir`'s repository has object `sha`, asked with GIT_DIR back as it was. */
    const has = (dir: string, sha: string): boolean =>
      new Git(dir, { runner: withoutRepositoryVars() }).raw(['cat-file', '-e', sha]).exitCode === 0

    test('without a runner, git acts on that repository', () => {
      vi.stubEnv('GIT_DIR', join(decoy, '.git'))
      const sha = buildLeaseCommit({ holder: 'a', n: 1 }, { cwd: env.worker })
      expect(has(decoy, sha)).toBe(true)
      expect(has(env.worker, sha)).toBe(false)
    })

    const refs = (dir: string): string =>
      spawnRunner('git').run(['for-each-ref', '--format=%(refname)'], { cwd: dir }).stdout
    /** The refs and the loose and packed object counts of `dir`'s repository. */
    const state = (dir: string): string =>
      refs(dir) + spawnRunner('git').run(['count-objects', '-v'], { cwd: dir }).stdout

    test('a runner that clears it keeps every call in cwd', () => {
      const before = state(decoy)
      vi.stubEnv('GIT_DIR', join(decoy, '.git'))
      everyOperation({ cwd: env.worker, runner: withoutRepositoryVars() })
      vi.unstubAllEnvs()

      expect(state(decoy)).toEqual(before)
      expect(refs(env.authority)).toMatch(/^refs\/records\/j--/m)
    })
  })
})
