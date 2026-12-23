/**
 * `survey`: the stack graph, the drift measurement, and the ordering.
 *
 * The graph cases are taken from stacks that occurred in a real repository:
 * a three-deep chain where the blocking ancestor is not the immediate
 * parent, and a root whose base is a branch with no open PR of its own.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { Git, type CommandResult, type CommandRunner } from '@osdlc/typed-git'
import { makeOriginAndCheckout } from '@osdlc/typed-git/testing'

import type { CodeHost, CodeHostFailure, CodeHostPrDetail } from '@osdlc/code-host'
import { FailureError } from '@osdlc/result'

import { prUpdateConfigSchema } from '../src/config.ts'
import {
  hostKey,
  measure,
  nearestBehindAncestor,
  parentEdges,
  prKey,
  renderSurveyText,
  repoFailuresOf,
  statusFor,
  resolveTargets,
  runSurvey,
  SurveyUsageError,
  input as surveyInput,
  surveyRows,
  topoOrder,
  unpushedLocalWork,
} from '../src/survey.ts'

/** A PR with only the fields the survey reads. */
function pr(
  number: number,
  head: string,
  base: string,
  extra: Partial<CodeHostPrDetail> = {},
): CodeHostPrDetail {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    baseRef: base,
    headRef: head,
    headSha: null,
    isDraft: false,
    labels: [],
    reviewCount: 0,
    isCrossRepository: false,
    ...extra,
  }
}

/**
 * `git --version`, which typed-git runs before a version-gated verb such as
 * `mergeTree`. `runSurvey` builds its own clients from the runner, so the
 * runner there answers it; `fakeGit` pins the version instead.
 */
const GIT_VERSION: CommandResult = { exitCode: 0, stdout: 'git version 2.50.1\n', stderr: '' }

/** Answers `rev-list`, `merge-tree` and `rev-parse` from a table keyed by joined argv. */
function fakeGit(replies: Record<string, CommandResult>): { git: Git; calls: string[][] } {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run(argv) {
      calls.push([...argv])
      return replies[argv.join(' ')] ?? { exitCode: 128, stdout: '', stderr: 'no reply' }
    },
  }
  return { git: new Git('/repo', { runner, gitVersion: '2.50.1' }), calls }
}

const counts = (behind: number, ahead: number): CommandResult => ({
  exitCode: 0,
  stdout: `${behind}\t${ahead}\n`,
  stderr: '',
})

/** A `rev-parse --verify --quiet <ref>` reply resolving to `sha`. */
const resolved = (sha: string): CommandResult => ({ exitCode: 0, stdout: `${sha}\n`, stderr: '' })

const cleanTree: CommandResult = { exitCode: 0, stdout: 'abc123\x00', stderr: '' }

/** Per-repo options for `surveyRows`: no other worktrees, shipped defaults. */
function opts(patch: Record<string, unknown> = {}) {
  return {
    repo: 'o/r',
    worktrees: [],
    cfg: prUpdateConfigSchema.parse({}),
    measurable: true,
    ...patch,
  } as Parameters<typeof surveyRows>[2]
}

const conflictTree = (...paths: string[]): CommandResult => ({
  exitCode: 1,
  stdout: `abc123\x00${paths.join('\x00')}\x00\x00`,
  stderr: '',
})

// ---------------------------------------------------------------------------

describe('topoOrder', () => {
  test('a parent always precedes its children', () => {
    // The real shape: three PRs stacked on one root, listed out of order.
    const prs = [
      pr(1492, 'task/lifecycle', 'task/dispatcher'),
      pr(1437, 'task/dispatcher', 'main'),
      pr(1444, 'task/git-refs', 'task/dispatcher'),
    ]
    const { order, cycles } = topoOrder(prs)
    expect(order.map((p) => p.number)).toEqual([1437, 1444, 1492])
    expect(cycles).toEqual([])
  })

  test('PRs at the same depth keep number order, so two runs agree', () => {
    const prs = [pr(30, 'c', 'main'), pr(10, 'a', 'main'), pr(20, 'b', 'main')]
    expect(topoOrder(prs).order.map((p) => p.number)).toEqual([10, 20, 30])
  })

  test('a base with no open PR of its own is a root', () => {
    // #1808's base branch had already merged, so it has no parent here.
    const prs = [pr(1808, 'ux-12', 'ux-10-integration')]
    const { order } = topoOrder(prs)
    expect(order.map((p) => p.number)).toEqual([1808])
    expect(parentEdges(prs).get(1808)).toBeNull()
  })

  test('a cycle is reported rather than silently dropped', () => {
    const prs = [pr(1, 'a', 'b'), pr(2, 'b', 'a')]
    const { order, cycles } = topoOrder(prs)
    expect(order).toEqual([])
    expect(cycles).toEqual([1, 2])
  })

  test('a PR targeting its own head is a root, not a self-cycle', () => {
    const prs = [pr(1, 'a', 'a')]
    expect(topoOrder(prs).order.map((p) => p.number)).toEqual([1])
    expect(topoOrder(prs).cycles).toEqual([])
  })

  test("a fork PR is never a parent: its head is another repository's branch", () => {
    // #11 targets this repository's `develop`, not the contributor's.
    const prs = [pr(10, 'develop', 'main', { isCrossRepository: true }), pr(11, 'feat', 'develop')]
    expect(parentEdges(prs).get(11)).toBeNull()
  })
})

describe('nearestBehindAncestor', () => {
  // #1491 sat on #1444 which sat on #1437. Only #1437 was behind, and
  // checking the immediate parent alone would have called #1491 ready.
  const prs = [
    pr(1437, 'dispatcher', 'main'),
    pr(1444, 'git-refs', 'dispatcher'),
    pr(1491, 'executor', 'git-refs'),
  ]
  const edges = parentEdges(prs)

  test('walks past a clean parent to the grandparent that is behind', () => {
    const behind = new Map([
      [1437, 171],
      [1444, 0],
      [1491, 0],
    ])
    expect(nearestBehindAncestor(1491, edges, behind)).toBe(1437)
  })

  test('stops at the nearest one, not the furthest', () => {
    const behind = new Map([
      [1437, 171],
      [1444, 12],
      [1491, 0],
    ])
    expect(nearestBehindAncestor(1491, edges, behind)).toBe(1444)
  })

  test('an ancestry that is entirely up to date blocks nothing', () => {
    const behind = new Map([
      [1437, 0],
      [1444, 0],
      [1491, 0],
    ])
    expect(nearestBehindAncestor(1491, edges, behind)).toBeNull()
  })

  test('an unmeasurable ancestor does not count as behind', () => {
    // Null is "not known". Treating it as drift would block the whole stack
    // on a ref this checkout never fetched.
    const behind = new Map<number, number | null>([
      [1437, null],
      [1444, 0],
      [1491, 0],
    ])
    expect(nearestBehindAncestor(1491, edges, behind)).toBeNull()
  })
})

describe('statusFor', () => {
  test("blocked outranks the PR's own drift", () => {
    expect(statusFor(0, 1437)).toBe('blocked')
    expect(statusFor(50, 1437)).toBe('blocked')
  })

  test('zero is up to date, null is unknown', () => {
    expect(statusFor(0, null)).toBe('up-to-date')
    expect(statusFor(null, null)).toBe('unknown')
    expect(statusFor(3, null)).toBe('behind')
  })
})

describe('measure', () => {
  test('an up-to-date PR costs no merge-tree call', () => {
    const { git, calls } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(0, 4),
      'rev-parse --verify --quiet refs/remotes/origin/main': resolved('cafe'),
    })
    expect(measure(git, pr(1, 'topic', 'main'))).toEqual({
      baseOid: 'cafe',
      ahead: 4,
      behind: 0,
      merge: 'clean',
      conflicts: [],
      conflictBaseSha: null,
    })
    expect(calls.some((c) => c[0] === 'merge-tree')).toBe(false)
  })

  test('a behind PR is predicted, names its conflicts, and the base sha it was measured against', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(12, 1),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/topic refs/remotes/origin/main':
        conflictTree('bun.lock', 'docs/index.md'),
      'rev-parse --verify --quiet refs/remotes/origin/main': resolved('deadbeef'),
    })
    expect(measure(git, pr(1, 'topic', 'main'))).toEqual({
      baseOid: 'deadbeef',
      ahead: 1,
      behind: 12,
      merge: 'conflict',
      conflicts: ['bun.lock', 'docs/index.md'],
      conflictBaseSha: 'deadbeef',
    })
  })

  test('an unresolvable base sha leaves conflictBaseSha null, not thrown', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(12, 1),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/topic refs/remotes/origin/main':
        conflictTree('a.ts'),
      // No reply configured for `rev-parse`, so it gets the default exit 128.
    })
    expect(measure(git, pr(1, 'topic', 'main')).conflictBaseSha).toBeNull()
  })

  test('a ref this checkout never fetched is unknown, not zero', () => {
    const { git } = fakeGit({})
    expect(measure(git, pr(1, 'gone', 'main'))).toEqual({
      baseOid: null,
      ahead: null,
      behind: null,
      merge: 'unknown',
      conflicts: [],
      conflictBaseSha: null,
    })
  })

  test('reads the tracking refs of the remote it is given', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/upstream/main...refs/remotes/upstream/topic --':
        counts(3, 1),
      'merge-tree --write-tree --name-only -z refs/remotes/upstream/topic refs/remotes/upstream/main':
        cleanTree,
      'rev-parse --verify --quiet refs/remotes/upstream/main': resolved('cafe'),
    })
    expect(measure(git, pr(1, 'topic', 'main'), 'upstream')).toMatchObject({
      baseOid: 'cafe',
      ahead: 1,
      behind: 3,
      merge: 'clean',
    })
  })

  test('drift still reports when only the prediction fails', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(9, 2),
    })
    expect(measure(git, pr(1, 'topic', 'main'))).toEqual({
      baseOid: null,
      ahead: 2,
      behind: 9,
      merge: 'unknown',
      conflicts: [],
      conflictBaseSha: null,
    })
  })
})

describe('surveyRows', () => {
  test('the real stack: one behind root, three children blocked on it', () => {
    const prs = [
      pr(1492, 'lifecycle', 'dispatcher'),
      pr(1437, 'dispatcher', 'main'),
      pr(1444, 'git-refs', 'dispatcher'),
      pr(1491, 'executor', 'git-refs'),
    ]
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/dispatcher --':
        counts(171, 9),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/dispatcher refs/remotes/origin/main':
        cleanTree,
      'rev-list --left-right --count refs/remotes/origin/dispatcher...refs/remotes/origin/git-refs --':
        counts(0, 1),
      'rev-list --left-right --count refs/remotes/origin/git-refs...refs/remotes/origin/executor --':
        counts(0, 1),
      'rev-list --left-right --count refs/remotes/origin/dispatcher...refs/remotes/origin/lifecycle --':
        counts(0, 2),
    })

    const { rows, cycles } = surveyRows(git, prs, opts())
    expect(cycles).toEqual([])
    expect(rows.map((r) => r.number)).toEqual([1437, 1444, 1491, 1492])
    expect(rows.map((r) => r.status)).toEqual(['behind', 'blocked', 'blocked', 'blocked'])
    // Every child names the root, including the one two levels down.
    expect(rows.map((r) => r.blockedBy)).toEqual([null, 1437, 1437, 1437])
    expect(rows[0]!.behind).toBe(171)
  })

  test('a fork PR is not measured, so it cannot block a same-repo PR on its base name', () => {
    // This repository's `develop` is behind `main`. Read as the fork's head,
    // it would mark #10 behind and #11 blocked on a PR that is never updated.
    const { git, calls } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/develop --':
        counts(5, 0),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/develop refs/remotes/origin/main':
        cleanTree,
      'rev-list --left-right --count refs/remotes/origin/develop...refs/remotes/origin/feat --':
        counts(0, 1),
    })
    const prs = [pr(10, 'develop', 'main', { isCrossRepository: true }), pr(11, 'feat', 'develop')]
    const { rows } = surveyRows(git, prs, opts())
    const fork = rows.find((r) => r.number === 10)!
    const child = rows.find((r) => r.number === 11)!
    expect(fork.behind).toBeNull()
    expect(fork.strategy).toBe('skip')
    expect(child.parent).toBeNull()
    expect(child.blockedBy).toBeNull()
    expect(child.status).toBe('up-to-date')
    expect(calls.flat().join(' ')).not.toContain(
      'refs/remotes/origin/main...refs/remotes/origin/develop',
    )
  })

  test('measures against the remote in opts, not origin', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/upstream/main...refs/remotes/upstream/topic --':
        counts(4, 1),
      'merge-tree --write-tree --name-only -z refs/remotes/upstream/topic refs/remotes/upstream/main':
        cleanTree,
    })
    const { rows } = surveyRows(git, [pr(7, 'topic', 'main')], opts({ remote: 'upstream' }))
    expect(rows[0]!.behind).toBe(4)
    expect(rows[0]!.status).toBe('behind')
  })

  test('a lone up-to-date PR is neither behind nor blocked', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(0, 3),
    })
    const { rows } = surveyRows(git, [pr(7, 'topic', 'main')], opts())
    expect(rows[0]!.status).toBe('up-to-date')
    expect(rows[0]!.blockedBy).toBeNull()
    expect(rows[0]!.parent).toBeNull()
  })
})

describe('resolveTargets', () => {
  /** A stand-in for the host's own repo-registry scan. */
  const locate = (known: Record<string, string>) => (repo: string) => known[repo] ?? null
  const root = {
    repo: 'o/r',
    host: 'github.com',
    path: '/repo',
    source: 'root',
    remote: 'origin',
    found: null,
  }
  const at = (repo: string, path: string | null, host = 'github.com') => ({
    repo,
    host,
    path,
    source: path === null ? null : 'located',
    remote: 'origin',
    found: null,
    github: hostKey(host) === 'github.com',
  })
  const opts = { rootHost: 'github.com', defaultHost: 'github.com' }

  test('the repository you are standing in needs no config', () => {
    expect(resolveTargets('o/r', '/repo', [], locate({}), opts)).toEqual([root])
  })

  test('a bare run stays local, however many containers are configured', () => {
    // The host's registry says where checkouts are, not that all of them are
    // in scope. Surveying every checkout on the machine by default would be a
    // surprise.
    const out = resolveTargets('o/r', '/repo', [], locate({ 'x/y': '/x', 'a/b': '/a' }), opts)
    expect(out).toEqual([root])
  })

  test('--repo names the repositories to survey, and they are located', () => {
    const out = resolveTargets('o/r', '/repo', ['x/y'], locate({ 'x/y': '/x' }), opts)
    expect(out).toEqual([at('x/y', '/x')])
  })

  test('the local checkout is used for its own repo without a scan, in any letter case', () => {
    // Running inside the repository is enough. No registry needs to list it.
    expect(resolveTargets('o/r', '/repo', ['o/r'], locate({}), opts)).toEqual([root])
    expect(resolveTargets('o/r', '/repo', ['O/R'], locate({}), opts)).toEqual([root])
    expect(resolveTargets('o/r', '/repo', ['github.com/o/r'], locate({}), opts)).toEqual([root])
  })

  test('the same owner/name on another host is not the project root', () => {
    const out = resolveTargets('o/r', '/repo', ['git.example.com/o/r'], locate({}), opts)
    expect(out).toEqual([at('o/r', null, 'git.example.com')])
  })

  test('a repeated --repo yields one target, however it is spelt', () => {
    const out = resolveTargets(
      'o/r',
      '/repo',
      ['x/y', 'X/Y', 'github.com/x/y'],
      locate({ 'x/y': '/x' }),
      opts,
    )
    expect(out).toEqual([at('x/y', '/x')])
  })

  test('a target is lower-cased once, and locate is asked with its host', () => {
    const asked: unknown[] = []
    const out = resolveTargets(
      'o/r',
      '/repo',
      ['Acme/API'],
      (repo, target) => {
        asked.push([repo, target])
        return null
      },
      { rootHost: 'github.acme.com', defaultHost: 'github.acme.com' },
    )
    expect(asked).toEqual([
      ['acme/api', { host: 'github.acme.com', owner: 'acme', name: 'api', github: false }],
    ])
    expect(out).toEqual([at('acme/api', null, 'github.acme.com')])
  })

  test('a target on github.com, or on the GitHub host of the project root, is one a clone could serve', () => {
    const out = resolveTargets(
      'o/r',
      '/repo',
      ['github.acme.com:8443/acme/api', 'github.com/x/y', 'forgejo.example/z/w'],
      locate({}),
      {
        rootHost: 'github.acme.com',
        defaultHost: 'github.acme.com',
        githubHost: 'github.acme.com',
      },
    )
    expect(out.map((t) => [t.repo, t.github])).toEqual([
      ['acme/api', true],
      ['x/y', true],
      ['z/w', false],
    ])
  })

  test('a checkout that names its own remote is read through it', () => {
    const found = { path: '/x', source: 'located', remote: 'origin' } as const
    const out = resolveTargets('o/r', '/repo', ['x/y'], () => found, {
      ...opts,
      remote: 'upstream',
    })
    expect(out).toEqual([
      {
        repo: 'x/y',
        host: 'github.com',
        path: '/x',
        source: 'located',
        remote: 'origin',
        found,
        github: true,
      },
    ])
  })

  test('a bare path is read through --remote, as before', () => {
    const out = resolveTargets('o/r', '/repo', ['x/y'], () => '/x', { ...opts, remote: 'upstream' })
    expect(out[0]!.remote).toBe('upstream')
  })

  test('a named repository with no checkout is listed, not dropped', () => {
    // Surveying fewer repositories than asked for is the worse failure. The
    // caller would read a short list as "nothing to do there".
    expect(resolveTargets('o/r', '/repo', ['far/away'], locate({}), opts)).toEqual([
      at('far/away', null),
    ])
  })

  test('one owner/name on two hosts is a usage error naming both', () => {
    const both = () =>
      resolveTargets('o/r', '/repo', ['github.com/x/y', 'git.example.com/X/Y'], locate({}), opts)
    expect(both).toThrow(SurveyUsageError)
    expect(both).toThrow(
      '--repo github.com/x/y and --repo git.example.com/X/Y are x/y on different hosts; a run takes one of them',
    )
    // Two ports of one host may be two servers.
    expect(() =>
      resolveTargets(
        'o/r',
        '/repo',
        ['ghe.example:3000/x/y', 'ghe.example:4000/x/y'],
        locate({}),
        opts,
      ),
    ).toThrow(
      '--repo ghe.example:3000/x/y and --repo ghe.example:4000/x/y are x/y on different hosts',
    )
    // The project root counts, on its own host.
    expect(() =>
      resolveTargets('o/r', '/repo', ['o/r', 'git.example.com/o/r'], locate({}), opts),
    ).toThrow('--repo o/r and --repo git.example.com/o/r are o/r on different hosts')
  })

  test.each([
    'nope',
    'https://github.com/o/r',
    'o/..',
    './r',
    'github.com/../r',
    'o/r\\x',
    'o/r x',
    'o:x/r',
    'o/r:x',
    'a/b/c/d',
  ])('--repo %s is a usage error', (text) => {
    expect(() => resolveTargets('o/r', '/repo', [text], locate({}), opts)).toThrow(
      `--repo ${text}: not owner/name or host/owner/name`,
    )
  })

  test.each([
    ['o/r.git', 'o/r'],
    ['O/R.GIT', 'O/R'],
    ['github.com/o/r.git', 'github.com/o/r'],
  ])('--repo %s is a usage error naming the form without .git', (text, bare) => {
    expect(() => resolveTargets('o/r', '/repo', [text], locate({}), opts)).toThrow(
      `--repo ${text}: name the repository without .git, as ${bare}`,
    )
  })

  test.each([
    ['acme/con', 'con'],
    ['acme/Aux.txt', 'aux.txt'],
    ['nul/api', 'nul'],
    ['acme/COM1', 'com1'],
    ['acme/lpt9.tar.gz', 'lpt9.tar.gz'],
    ['acme/api.', 'api.'],
    ['acme/a<b', 'a<b'],
    ['acme/a>b', 'a>b'],
    ['a"b/api', 'a"b'],
    ['acme/a|b', 'a|b'],
    ['acme/a?b', 'a?b'],
    ['acme/a*b', 'a*b'],
  ])('--repo %s, which Windows cannot use as a folder, is a usage error', (text, part) => {
    expect(() => resolveTargets('o/r', '/repo', [text], locate({}), opts)).toThrow(
      `--repo ${text}: ${part} cannot be a folder name on Windows`,
    )
  })

  test.each(['acme/console', 'acme/com10', 'acme/lpt', 'acme/a.b'])(
    '--repo %s is a folder name Windows takes',
    (text) => {
      expect(() => resolveTargets('o/r', '/repo', [text], locate({}), opts)).not.toThrow()
    },
  )

  test.each(['under_score.example/x/y', 'ghe.example:port/x/y', 'host:/x/y'])(
    '--repo %s, whose host is not a host name, is a usage error',
    (text) => {
      expect(() => resolveTargets('o/r', '/repo', [text], locate({}), opts)).toThrow(
        /^--repo .*: .* is not a host name$/,
      )
    },
  )

  test('an owner or a name longer than a trust key takes is a usage error', () => {
    const long = 'n'.repeat(201)
    expect(() => resolveTargets('o/r', '/repo', [`o/${long}`], locate({}), opts)).toThrow(
      'not owner/name or host/owner/name',
    )
  })

  test('a host may carry a port', () => {
    expect(resolveTargets('o/r', '/repo', ['ghe.example:8443/x/y'], locate({}), opts)).toEqual([
      at('x/y', null, 'ghe.example:8443'),
    ])
  })

  test('a checkout whose remote cannot be resolved contributes no default target', () => {
    expect(resolveTargets(null, '/repo', [], locate({}))).toEqual([])
    // But an explicit --repo still works, located by the scan.
    expect(resolveTargets(null, '/repo', ['x/y'], locate({ 'x/y': '/x' }))).toEqual([
      at('x/y', '/x'),
    ])
  })
})

describe('unpushedLocalWork — the force-push interlock', () => {
  const wt = (branch: string, head: string | null) => ({
    path: `/wt/${branch}`,
    head,
    branch,
    detached: false,
    bare: false,
    locked: false,
    lockReason: null,
  })

  test('worktrees that could not be listed count as unsafe, not as none', () => {
    const { git } = fakeGit({})
    expect(unpushedLocalWork(git, null, 'topic')).toBe(true)
  })

  test('a branch nobody has checked out is safe', () => {
    const { git } = fakeGit({})
    expect(unpushedLocalWork(git, [], 'topic')).toBe(false)
  })

  test('a checkout in sync with the remote is safe', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/topic...abc --': counts(0, 0),
    })
    expect(unpushedLocalWork(git, [wt('topic', 'abc')], 'topic')).toBe(false)
  })

  test('a checkout holding commits the remote lacks is not safe', () => {
    // --force-with-lease would not catch this: the remote ref is unchanged.
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/topic...abc --': counts(0, 3),
    })
    expect(unpushedLocalWork(git, [wt('topic', 'abc')], 'topic')).toBe(true)
  })

  test('compares against the remote it is given', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/topic...abc --': counts(0, 0),
      'rev-list --left-right --count refs/remotes/upstream/topic...abc --': counts(0, 2),
    })
    expect(unpushedLocalWork(git, [wt('topic', 'abc')], 'topic', 'upstream')).toBe(true)
  })

  test('unreadable refs count as unsafe, not safe', () => {
    const { git } = fakeGit({})
    expect(unpushedLocalWork(git, [wt('topic', 'abc')], 'topic')).toBe(true)
  })

  test('a worktree reporting no HEAD counts as unsafe', () => {
    const { git } = fakeGit({})
    expect(unpushedLocalWork(git, [wt('topic', null)], 'topic')).toBe(true)
  })
})

describe('surveyRows carries the plan', () => {
  test('an ordinary behind PR is planned as a rebase', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(12, 2),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/topic refs/remotes/origin/main':
        cleanTree,
    })
    const { rows } = surveyRows(git, [pr(7, 'topic', 'main')], opts())
    expect(rows[0]!.strategy).toBe('rebase')
    expect(rows[0]!.strategyRule).toBe('default')
  })

  test('a reviewed PR is planned as a merge instead', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(12, 2),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/topic refs/remotes/origin/main':
        cleanTree,
    })
    const reviewed = pr(7, 'topic', 'main', {
      reviewCount: 1,
    } as never)
    const { rows } = surveyRows(git, [reviewed], opts())
    expect(rows[0]!.reviews).toBe(1)
    expect(rows[0]!.strategy).toBe('merge')
    expect(rows[0]!.strategyRule).toBe('guard:reviewed')
  })

  test('worktrees that could not be listed plan no rebase', () => {
    const { git } = fakeGit({
      'rev-list --left-right --count refs/remotes/origin/main...refs/remotes/origin/topic --':
        counts(12, 2),
      'merge-tree --write-tree --name-only -z refs/remotes/origin/topic refs/remotes/origin/main':
        cleanTree,
    })
    const { rows } = surveyRows(git, [pr(7, 'topic', 'main')], opts({ worktrees: null }))
    expect(rows[0]!.unpushedLocal).toBe(true)
    expect(rows[0]!.strategyRule).toBe('guard:unpushed-local')
    // The reason names the real cause, not a checkout that may not exist.
    expect(rows[0]!.strategyReason).toBe(
      'could not list worktrees, so assuming unpushed work in another checkout',
    )
  })

  test('an unmeasurable repository still lists its PRs', () => {
    const { git, calls } = fakeGit({})
    const { rows } = surveyRows(git, [pr(7, 'topic', 'main')], opts({ measurable: false }))
    expect(rows[0]!.behind).toBeNull()
    expect(rows[0]!.status).toBe('unknown')
    // And it never shells out to a checkout it does not have.
    expect(calls).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The interlock against real git
// ---------------------------------------------------------------------------

/**
 * The one check whose failure loses work for good, so it is tested against
 * real git, not a fake runner. A fake tests the branching. Only real git shows
 * that the refs mean what the code assumes.
 */
describe('unpushedLocalWork — real git', () => {
  let fx: ReturnType<typeof makeOriginAndCheckout>

  beforeAll(() => {
    fx = makeOriginAndCheckout({ initialBranch: 'main' })
  })
  afterAll(() => fx.cleanup())

  test('a pushed branch is safe; one local commit later it is not', () => {
    const { git } = fx.checkout
    git.checkout('main', { branch: 'topic' })
    fx.checkout.commit('shared', { 'a.txt': 'one\n' })
    git.push('origin', 'topic')
    git.fetch('origin')

    const worktrees = git.worktrees()
    // The clone's own worktree is on `topic`, in sync with the remote.
    expect(unpushedLocalWork(git, worktrees, 'topic')).toBe(false)

    // One commit that never left this machine. A lease cannot see it, because
    // the remote ref has not moved.
    fx.checkout.commit('local only', { 'a.txt': 'two\n' })
    expect(unpushedLocalWork(git, git.worktrees(), 'topic')).toBe(true)
  })

  test('a branch with no worktree at all is safe', () => {
    expect(unpushedLocalWork(fx.checkout.git, fx.checkout.git.worktrees(), 'no-such')).toBe(false)
  })
})

/**
 * A tag or a local branch may be named `origin/main`, and git reads a short name as a tag or a
 * local branch before a remote's tracking branch.
 */
describe('tracking refs a tag or a local branch shadows — real git', () => {
  let fx: ReturnType<typeof makeOriginAndCheckout>

  beforeAll(() => {
    fx = makeOriginAndCheckout({ initialBranch: 'main' })
    const { git } = fx.checkout
    const old = git.resolveRef('HEAD')!
    git.checkout('main', { branch: 'topic' })
    fx.checkout.commit('topic work', { 'a.txt': 'one\n' })
    git.push('origin', 'topic')
    // The branch is behind by the commit `next` holds, which stands for main.
    git.checkout('main', { branch: 'next' })
    fx.checkout.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'next')
    git.fetch('origin')
    git.rawChecked(['tag', 'origin/next', old])
    git.checkout('topic')
    fx.checkout.commit('local only', { 'a.txt': 'two\n' })
    git.rawChecked(['branch', 'origin/topic', 'topic'])
  })
  afterAll(() => fx.cleanup())

  test('drift is measured against the remote, not the tag of the same name', () => {
    const { git } = fx.checkout
    const got = measure(git, pr(1, 'topic', 'next'))
    // Predicting the merge needs `merge-tree --write-tree`, from git 2.38: an older git
    // gives no prediction.
    const probe = git.try.mergeTree('HEAD', 'HEAD')
    const tooOld = !probe.ok && probe.error.kind === 'unsupported-git'
    expect(got).toMatchObject({ ahead: 1, behind: 1, merge: tooOld ? 'unknown' : 'clean' })
    expect(got.baseOid).toBe(git.resolveRef('refs/remotes/origin/next'))
  })

  test('unpushed work is seen past a local branch of the same name', () => {
    const { git } = fx.checkout
    expect(unpushedLocalWork(git, git.worktrees(), 'topic')).toBe(true)
  })
})

describe('runSurvey through the CodeHost port', () => {
  test('lists each target via env.codeHost, naming --repo only for a non-local repo', () => {
    const queries: Record<string, unknown>[] = []
    const cwds: string[] = []
    const git: CommandRunner = {
      run: (argv) =>
        argv.join(' ') === 'remote get-url origin'
          ? { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
          : { exitCode: 128, stdout: '', stderr: 'no reply' },
    }
    const report = runSurvey(
      surveyInput.parse({ repo: ['o/r', 'x/y'], noFetch: true, author: 'me', limit: 7 }),
      {
        projectRoot: '/repo',
        dryRun: false,
        git,
        gh: git,
        codeHost: ({ cwd }) => {
          cwds.push(cwd)
          return {
            listPrDetails: (q: Record<string, unknown>) => {
              queries.push(q)
              return { ok: true, value: [pr(1, 'topic', 'main')] }
            },
          } as unknown as CodeHost
        },
        cfg: prUpdateConfigSchema.parse({}),
        ports: { locate: (repo) => (repo === 'o/r' ? '/repo' : null) },
      },
    )
    expect(queries).toEqual([
      { limit: 7, author: 'me' },
      { limit: 7, repo: 'x/y', author: 'me' },
    ])
    expect(cwds).toEqual(['/repo', '/repo'])
    expect(report.prs.map((p) => p.repo)).toEqual(['o/r', 'x/y'])
  })

  describe('--pr owner/name#N', () => {
    const git: CommandRunner = {
      run: (argv) =>
        argv.join(' ') === 'remote get-url origin'
          ? { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
          : { exitCode: 128, stdout: '', stderr: 'no reply' },
    }
    const surveyWith = (selectors: (number | string)[]) =>
      runSurvey(surveyInput.parse({ repo: ['o/r', 'x/y'], pr: selectors, noFetch: true }), {
        projectRoot: '/repo',
        dryRun: false,
        git,
        gh: git,
        codeHost: () =>
          ({
            listPrDetails: () => ({
              ok: true,
              value: [pr(1, 'one', 'main'), pr(2, 'two', 'main')],
            }),
          }) as unknown as CodeHost,
        cfg: prUpdateConfigSchema.parse({}),
        ports: { locate: () => null },
      })

    test('selects that PR in its repository only', () => {
      const report = surveyWith(['x/y#2'])
      expect(report.prs.map((p) => prKey(p.repo, p.number))).toEqual(['x/y#2'])
    })

    test('a bare number still selects that PR in every repository', () => {
      const report = surveyWith([1])
      expect(report.prs.map((p) => prKey(p.repo, p.number))).toEqual(['o/r#1', 'x/y#1'])
    })

    test('a repository outside the run is a usage error, not an empty selection', () => {
      expect(() => surveyWith(['a/b#1'])).toThrow(SurveyUsageError)
      expect(() => surveyWith(['a/b#1'])).toThrow('add --repo a/b')
    })
  })

  test('--remote is the remote measured against, not only the one fetched', () => {
    const git: CommandRunner = {
      run(argv) {
        const key = argv.join(' ')
        if (key === 'remote get-url upstream') {
          return { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
        }
        if (
          key ===
          'rev-list --left-right --count refs/remotes/upstream/main...refs/remotes/upstream/topic --'
        ) {
          return counts(2, 1)
        }
        if (argv[0] === 'merge-tree') return cleanTree
        return { exitCode: 128, stdout: '', stderr: 'no reply' }
      },
    }
    const report = runSurvey(surveyInput.parse({ remote: 'upstream', noFetch: true }), {
      projectRoot: '/repo',
      dryRun: false,
      git,
      gh: git,
      codeHost: () =>
        ({
          listPrDetails: () => ({ ok: true, value: [pr(1, 'topic', 'main')] }),
        }) as unknown as CodeHost,
      cfg: prUpdateConfigSchema.parse({}),
      ports: { locate: () => null },
    })
    expect(report.prs.map((p) => [p.number, p.status, p.behind])).toEqual([[1, 'behind', 2]])
  })
})

describe('runSurvey over several repositories', () => {
  const git: CommandRunner = {
    run(argv) {
      if (argv.join(' ') === 'remote get-url origin') {
        return { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
      }
      if (argv[0] === 'rev-list') return counts(0, 0)
      if (argv[0] === 'merge-tree') return cleanTree
      if (argv[0] === 'rev-parse') return resolved('b'.repeat(40))
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  }
  const refused: CodeHostFailure = {
    kind: 'not-authenticated',
    message: 'gh is not signed in to GitHub.',
    hint: 'Run `gh auth login`.',
    host: 'github',
  }
  const surveyOf = (repo: string[], failing: string[]) =>
    runSurvey(surveyInput.parse({ repo, noFetch: true }), {
      projectRoot: '/repo',
      dryRun: false,
      git,
      gh: git,
      codeHost: ({ repo }) =>
        ({
          listPrDetails: () =>
            failing.includes(repo)
              ? { ok: false, error: refused }
              : { ok: true, value: [pr(1, `head-${repo.replace('/', '-')}`, 'main')] },
        }) as unknown as CodeHost,
      cfg: prUpdateConfigSchema.parse({}),
      ports: { locate: () => '/repo' },
    })

  test('one failed listing does not abort the others: it is recorded on its repo entry', () => {
    const report = surveyOf(['x/y', 'o/a'], ['x/y'])
    expect(report.repos.map((r) => [r.repo, r.failure?.kind])).toEqual([
      ['x/y', 'not-authenticated'],
      ['o/a', undefined],
    ])
    expect(report.prs.map((p) => p.repo)).toEqual(['o/a'])
    expect(repoFailuresOf(report)).toEqual([
      {
        kind: 'not-authenticated',
        message: 'x/y: gh is not signed in to GitHub.',
        hint: 'Run `gh auth login`.',
      },
    ])
    expect(renderSurveyText(report)).toContain(
      'x/y: could not be listed — gh is not signed in to GitHub.',
    )
  })

  test('a single repository still throws its failure', () => {
    expect(() => surveyOf(['x/y'], ['x/y'])).toThrow(FailureError)
  })
})

describe('runSurvey scoped by --pr', () => {
  /** Counts every git call by verb and the code-host listings. */
  function scopedRun(
    pr_: number[],
    listing: CodeHostPrDetail[] = [
      pr(1, 'root', 'main'),
      pr(2, 'child', 'root'),
      pr(3, 'other-a', 'main'),
      pr(4, 'other-b', 'main'),
    ],
    version: CommandResult = GIT_VERSION,
  ) {
    const calls: string[][] = []
    let listings = 0
    const git: CommandRunner = {
      run(argv) {
        calls.push([...argv])
        if (argv.join(' ') === 'remote get-url origin') {
          return { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
        }
        if (argv[0] === 'rev-list') return counts(2, 1)
        if (argv[0] === 'merge-tree') return cleanTree
        if (argv[0] === '--version') return version
        if (argv[0] === 'rev-parse') return resolved('b'.repeat(40))
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    }
    const report = runSurvey(surveyInput.parse({ pr: pr_ }), {
      projectRoot: '/repo',
      dryRun: false,
      git,
      gh: git,
      codeHost: () =>
        ({
          listPrDetails: () => {
            listings += 1
            return { ok: true, value: listing }
          },
        }) as unknown as CodeHost,
      cfg: prUpdateConfigSchema.parse({}),
      ports: { locate: () => '/repo' },
    })
    return { report, calls, listings: () => listings }
  }

  test('a git too old to list worktrees does not clear a force-push', () => {
    // Below typed-git's 2.34 floor `worktrees()` fails as `unsupported-git`.
    // Read as "no checkout holds the branch", that would plan a rebase.
    const old: CommandResult = { exitCode: 0, stdout: 'git version 2.30.2\n', stderr: '' }
    const { report, calls } = scopedRun([1], undefined, old)
    expect(calls.some((c) => c[0] === 'worktree')).toBe(false)
    expect(report.prs[0]!.unpushedLocal).toBe(true)
    expect(report.prs[0]!.strategy).not.toBe('rebase')
    expect(report.prs[0]!.strategyRule).toBe('guard:unpushed-local')
    expect(report.prs[0]!.strategyReason).toMatch(/^could not list worktrees/)
  })

  test('AC-2: fetches and merge-trees only the PR and its stack parents, listing once', () => {
    const { report, calls, listings } = scopedRun([2])
    expect(listings()).toBe(1)
    expect(report.prs.map((p) => p.number)).toEqual([1, 2])
    const fetches = calls.filter((c) => c[0] === 'fetch')
    expect(fetches).toHaveLength(1)
    const refspecs = fetches[0]!.filter((a) => a.startsWith('+refs/'))
    expect(refspecs.sort()).toEqual(
      [
        '+refs/heads/child:refs/remotes/origin/child',
        '+refs/heads/main:refs/remotes/origin/main',
        '+refs/heads/root:refs/remotes/origin/root',
      ].sort(),
    )
    // At most one merge-tree per measured PR, none for the unrelated two.
    const trees = calls.filter((c) => c[0] === 'merge-tree')
    expect(trees.length).toBeLessThanOrEqual(2)
    expect(trees.flat().join(' ')).not.toContain('other-')
    expect(calls.flat().join(' ')).not.toContain('other-')
  })

  test('a fork head is not asked of the remote, only its base', () => {
    const { calls } = scopedRun(
      [1, 2],
      [pr(1, 'mine', 'main'), pr(2, 'their-fork', 'main', { isCrossRepository: true })],
    )
    const refspecs = calls
      .filter((c) => c[0] === 'fetch')
      .flatMap((c) => c.filter((a) => a.startsWith('+refs/')))
    expect(refspecs.sort()).toEqual(
      [
        '+refs/heads/main:refs/remotes/origin/main',
        '+refs/heads/mine:refs/remotes/origin/mine',
      ].sort(),
    )
  })

  test('blocked-parent detection survives the narrowing', () => {
    const child = scopedRun([2]).report.prs.find((p) => p.number === 2)!
    expect(child.blockedBy).toBe(1)
    expect(child.status).toBe('blocked')
  })

  test('with no scope every PR is measured and the whole remote is fetched', () => {
    const { report, calls } = scopedRun([])
    expect(report.prs).toHaveLength(4)
    expect(calls.filter((c) => c[0] === 'merge-tree')).toHaveLength(4)
    expect(calls.find((c) => c[0] === 'fetch')).toContain('--prune')
  })
})

describe('runSurvey listing filters', () => {
  const git: CommandRunner = {
    run(argv) {
      if (argv.join(' ') === 'remote get-url origin') {
        return { exitCode: 0, stdout: 'git@github.com:o/r.git\n', stderr: '' }
      }
      if (argv[0] === 'rev-list') return counts(0, 1)
      return { exitCode: 128, stdout: '', stderr: 'no reply' }
    },
  }
  function surveyWith(
    args: Record<string, unknown>,
    listing: CodeHostPrDetail[],
    cfgPatch: Record<string, unknown> = {},
  ) {
    const queries: Record<string, unknown>[] = []
    const report = runSurvey(surveyInput.parse({ noFetch: true, ...args }), {
      projectRoot: '/repo',
      dryRun: false,
      git,
      gh: git,
      codeHost: () =>
        ({
          listPrDetails: (q: Record<string, unknown>) => {
            queries.push(q)
            return { ok: true, value: listing }
          },
        }) as unknown as CodeHost,
      cfg: prUpdateConfigSchema.parse(cfgPatch),
      ports: { locate: () => null },
    })
    return { numbers: report.prs.map((p) => p.number), queries }
  }
  const withDraft = [pr(1, 'a', 'main'), pr(2, 'b', 'main', { isDraft: true })]

  test('drafts are included by default, and excluded by --no-drafts or include_drafts: false', () => {
    expect(surveyWith({}, withDraft).numbers).toEqual([1, 2])
    expect(surveyWith({ noDrafts: true }, withDraft).numbers).toEqual([1])
    expect(surveyWith({}, withDraft, { include_drafts: false }).numbers).toEqual([1])
  })

  test('the author comes from config when no flag names one, and the flag wins', () => {
    const cfgAuthor = { author: 'cfg-user' }
    expect(surveyWith({}, withDraft, cfgAuthor).queries[0]).toMatchObject({ author: 'cfg-user' })
    expect(surveyWith({ author: 'me' }, withDraft, cfgAuthor).queries[0]).toMatchObject({
      author: 'me',
    })
  })

  test("--branch skips a fork PR whose head has the branch's name", () => {
    const fork = pr(2, 'topic', 'main', { isCrossRepository: true })
    expect(surveyWith({ branch: 'topic' }, [pr(1, 'topic', 'main'), fork]).numbers).toEqual([1])
    expect(() => surveyWith({ branch: 'topic' }, [fork])).toThrow(SurveyUsageError)
  })
})

describe('renderSurveyText', () => {
  const base = {
    repo: 'o/r',
    title: 't',
    url: 'u',
    base: 'main',
    isDraft: false,
    crossRepo: false,
    headOid: null,
    baseOid: null,
    ahead: 1,
    behind: 2,
    parent: null,
    blockedBy: null,
    status: 'behind' as const,
    merge: 'clean' as const,
    conflicts: [],
    conflictBaseSha: null,
    reviews: 0,
    unpushedLocal: false,
    strategy: 'rebase',
    strategyRule: 'default',
    strategyReason: 'project default (rebase)',
  }

  test('prints the notes, the cycle line and the counts line', () => {
    const text = renderSurveyText({
      repos: [
        {
          repo: 'o/r',
          measurable: true,
          checkout: { path: '/repo', source: 'root' },
          fetched: true,
          cycles: [7, 8],
        },
      ],
      prs: [
        { ...base, number: 1, head: 'root' },
        {
          ...base,
          number: 2,
          head: 'child',
          base: 'root',
          parent: 1,
          blockedBy: 1,
          status: 'blocked',
          merge: 'conflict',
          conflicts: ['a', 'b', 'c', 'd', 'e'],
          strategy: 'merge',
          strategyRule: 'guard:reviewed',
          strategyReason: 'reviewed',
        },
      ],
      counts: {
        total: 2,
        upToDate: 0,
        behind: 1,
        blocked: 1,
        conflicted: 1,
        unknown: 0,
        rebase: 1,
        merge: 1,
        skip: 0,
      },
    })
    expect(text).toContain('← blocked on #1; conflicts: a, b, c (+2); reviewed')
    expect(text).toContain('o/r#2  blocked')
    expect(text).toContain('unordered (base/head cycle): o/r#7, o/r#8')
    expect(text).toContain(
      'PR-SURVEY: total=2 up-to-date=0 behind=1 blocked=1 conflicted=1 unknown=0 | plan rebase=1 merge=1 skip=0',
    )
    expect(text).not.toContain('REPO')
  })
})
