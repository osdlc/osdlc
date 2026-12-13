/**
 * `--mine` and `--author`: only one's own remote branches, or someone
 * else's, with the rest counted rather than dropped silently (#1312).
 */

import { afterEach, describe, expect, test } from 'vitest'

import { captureContext } from '@osdlc/cli-tool'
import type { CommandRunner } from '@osdlc/command-seam'
import { Gh } from '@osdlc/typed-gh'
import { Git } from '@osdlc/typed-git'
import { IDENTITY } from '@osdlc/typed-git/testing'

import { cannedGh, cannedGlab, sh, withRemotes, type CannedPr } from './helpers.ts'
import { isOwned, parseAuthors } from '../src/authors.ts'
import { main, type MainDeps } from '../src/cli.ts'
import { githubProvider, gitlabProvider } from '../src/providers/index.ts'
import { renderSummary, renderText } from '../src/render.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import { RepoCleanerError, type RemoteRow, type RepoSweep } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const c of cleanups.splice(0)) c()
})

const ME = 'fixture@example.invalid'

/** A checkout whose `origin` is `acme/app` on GitHub, with `user.email` set to the fixture's. */
function repo() {
  const fx = withRemotes('rc-authors', { origin: { github: 'acme/app' } })
  cleanups.push(fx.cleanup)
  sh(fx.root, ['config', 'user.email', ME])
  return fx
}

/** Commit on a new `branch` as `email`, push it to origin, and return to `main`; the sha. */
function pushAs(root: string, branch: string, email: string): string {
  sh(root, ['checkout', '-q', '-b', branch, 'main'])
  const as = new Git(root, {
    env: { ...IDENTITY, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email },
  })
  as.rawChecked(['commit', '-q', '--allow-empty', '-m', `feat: ${branch}`])
  const sha = sh(root, ['rev-parse', 'HEAD'])
  sh(root, ['push', '-q', 'origin', branch])
  sh(root, ['checkout', '-q', 'main'])
  return sha
}

/** Merge `branches` into `main` and push it, so each is `delete`. */
function land(root: string, ...branches: string[]): void {
  for (const b of branches) sh(root, ['merge', '-q', '--no-ff', '-m', `Merge ${b}`, b])
  sh(root, ['push', '-q', 'origin', 'main'])
}

const merged = (number: number, head: string, sha: string, login: string): CannedPr => ({
  number,
  state: 'MERGED',
  headRefName: head,
  headRefOid: sha,
  author: { login },
})

function sweepOne(fx: { root: string; git: CommandRunner }, opts: SweepOptions): RepoSweep {
  return sweep([fx.root], { cwd: fx.root, git: fx.git, remotes: [''], ...opts }).repos[0]!
}

const remoteIds = (s: RepoSweep): string[] =>
  s.rows.filter((r) => r.kind === 'remote').map((r) => r.id)

function cli(fx: { root: string; git: CommandRunner }, argv: string[], deps: MainDeps = {}) {
  const ctx = captureContext({ cwd: fx.root })
  const code = main(argv, ctx, { confirm: () => null, runners: { git: fx.git }, ...deps })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

describe('--mine', () => {
  test("lists a merged branch whose PR the signed-in user opened, and leaves out another user's", () => {
    const fx = repo()
    const mine = fx.pushBranch('origin', 'feat/mine')
    const theirs = fx.pushBranch('origin', 'feat/theirs')
    land(fx.root, 'feat/mine', 'feat/theirs')
    const gh = cannedGh(
      [merged(1, 'feat/mine', mine, 'me'), merged(2, 'feat/theirs', theirs, 'them')],
      { user: { login: 'me', id: 7 } },
    )
    const res = cli(fx, ['status', '--remote', '--mine', '--format', 'json'], {
      runners: { git: fx.git, gh },
    })
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as {
      repos: { rows: { id: string; verdict: string }[]; othersLeftOut: number }[]
      othersLeftOut: number
    }
    const rows = out.repos[0]!.rows
    expect(rows.find((r) => r.id === 'remote:origin/feat/mine')?.verdict).toBe('delete')
    expect(rows.some((r) => r.id === 'remote:origin/feat/theirs')).toBe(false)
    // The default branch is no one's, and is still shown.
    expect(rows.some((r) => r.id === 'remote:origin/main')).toBe(true)
    expect(out.repos[0]!.othersLeftOut).toBe(1)
    expect(out.othersLeftOut).toBe(1)
  })

  test('a branch with no PR whose tip the user authored is listed; one by someone else is not', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/mine', ME)
    pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    const s = sweepOne(fx, { mine: true, gh: cannedGh([], { user: { login: 'me' } }) })
    expect(remoteIds(s)).toContain('remote:origin/feat/mine')
    expect(remoteIds(s)).not.toContain('remote:origin/feat/theirs')
    expect(s.othersLeftOut).toBe(1)
    expect(s.notes).toEqual([])
  })

  test('an email the forge lists for the account counts as the user', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/web', '7+me@users.noreply.github.com')
    pushAs(fx.root, 'feat/work', 'me@work.example')
    pushAs(fx.root, 'feat/unverified', 'old@example.invalid')
    const gh = cannedGh([], {
      user: { login: 'me', id: 7 },
      emails: [
        { email: 'ME@work.example', verified: true },
        { email: 'old@example.invalid', verified: false },
      ],
    })
    const ids = remoteIds(sweepOne(fx, { mine: true, gh }))
    expect(ids).toContain('remote:origin/feat/web')
    expect(ids).toContain('remote:origin/feat/work')
    expect(ids).not.toContain('remote:origin/feat/unverified')
  })

  test('the summary and the totals count the rows left out', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/a', 'them@example.invalid')
    pushAs(fx.root, 'feat/b', 'them@example.invalid')
    const swept = sweep([fx.root], {
      cwd: fx.root,
      git: fx.git,
      remotes: [''],
      mine: true,
      gh: cannedGh([], { user: { login: 'me' } }),
    })
    expect(swept.othersLeftOut).toBe(2)
    const text = renderText(swept)
    expect(text).toContain('  2 remote branches by others not shown')
    expect(text).toMatch(/across 1 repository\. 2 remote branches by others not shown\.\n$/)
    expect(renderSummary(swept)).toContain('2 remote branches by others not shown.')
  })

  test('local rows are not filtered', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    const s = sweepOne(fx, { mine: true, gh: cannedGh([], { user: { login: 'me' } }) })
    expect(s.rows.some((r) => r.id === 'branch:feat/theirs')).toBe(true)
    expect(remoteIds(s)).not.toContain('remote:origin/feat/theirs')
  })

  test('without a signed-in account, goes by commit email and says so', () => {
    const fx = repo()
    const sha = pushAs(fx.root, 'feat/mine', ME)
    // A PR whose author cannot be compared with any login: the tip's email decides.
    const gh = cannedGh([{ ...merged(3, 'feat/mine', sha, 'someone'), state: 'OPEN' }], {
      authenticated: false,
    })
    const s = sweepOne(fx, { mine: true, gh })
    expect(remoteIds(s)).toContain('remote:origin/feat/mine')
    expect(
      s.notes.some((n) => n.includes('`--mine` found no signed-in account for `origin`')),
    ).toBe(true)
    expect(s.notes.join(' ')).toContain('`gh` is not signed in')
  })

  test('the account is asked once per host, however many repositories', () => {
    const a = repo()
    const b = repo()
    a.pushBranch('origin', 'feat/a')
    b.pushBranch('origin', 'feat/b')
    const gh = cannedGh([], { user: { login: 'me' } })
    sweep([a.root, b.root], { cwd: a.root, git: a.git, gh, remotes: [''], mine: true })
    expect(gh.calls.filter((c) => c.at(-1) === 'user')).toHaveLength(1)
  })

  test('clean --remote --mine deletes only the rows the filter kept', () => {
    const fx = repo()
    const mine = fx.pushBranch('origin', 'feat/mine')
    const theirs = fx.pushBranch('origin', 'feat/theirs')
    land(fx.root, 'feat/mine', 'feat/theirs')
    const gh = cannedGh(
      [merged(1, 'feat/mine', mine, 'me'), merged(2, 'feat/theirs', theirs, 'them')],
      { user: { login: 'me' } },
    )
    const res = cli(fx, ['clean', '--remote', '--mine', '-y'], { runners: { git: fx.git, gh } })
    expect(res.code).toBe(0)
    const left = sh(fx.bare['origin']!, ['branch', '--format=%(refname:short)'])
    expect(left).not.toContain('feat/mine')
    expect(left).toContain('feat/theirs')
  })

  test('plan --mine holds only the rows the filter kept', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/mine', ME)
    pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    const res = cli(fx, ['plan', '--remote', '--mine', '--provider', 'none'])
    expect(res.code).toBe(0)
    const ids = (JSON.parse(res.out) as { repos: { rows: { id: string }[] }[] }).repos[0]!.rows.map(
      (r) => r.id,
    )
    expect(ids).toContain('remote:origin/feat/mine')
    expect(ids).not.toContain('remote:origin/feat/theirs')
    expect(res.err).toContain('1 remote branch by others not shown.')
  })

  test('is refused without remote rows, and with --plan', () => {
    const fx = repo()
    const local = cli(fx, ['status', '--mine'])
    expect(local.code).toBe(2)
    expect(local.err).toContain('--mine has no effect without remote rows')
    const author = cli(fx, ['status', '--local', '--author', 'me'])
    expect(author.code).toBe(2)
    expect(author.err).toContain('--author has no effect without remote rows')
    const planned = cli(fx, ['clean', '--plan', 'p.json', '--mine', '-y'])
    expect(planned.code).toBe(2)
    expect(planned.err).toContain('drop --mine')
  })
})

describe('--author', () => {
  test('takes a login or an email, and is repeatable', () => {
    const fx = repo()
    const byPr = fx.pushBranch('origin', 'feat/by-pr')
    pushAs(fx.root, 'feat/by-email', 'Bob@Example.invalid')
    pushAs(fx.root, 'feat/other', 'carol@example.invalid')
    const gh = cannedGh([merged(4, 'feat/by-pr', byPr, 'Alice')])
    const res = cli(
      fx,
      [
        'status',
        '--remote',
        '--author',
        'alice',
        '--author',
        'bob@example.invalid',
        '--format',
        'json',
      ],
      { runners: { git: fx.git, gh } },
    )
    expect(res.code).toBe(0)
    const ids = (JSON.parse(res.out) as { repos: { rows: { id: string }[] }[] }).repos[0]!.rows.map(
      (r) => r.id,
    )
    expect(ids).toContain('remote:origin/feat/by-pr')
    expect(ids).toContain('remote:origin/feat/by-email')
    expect(ids).not.toContain('remote:origin/feat/other')
    // `--author` alone asks for no account.
    expect(gh.calls.some((c) => c.at(-1) === 'user')).toBe(false)
  })

  test('with --mine, keeps theirs and yours', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/mine', ME)
    pushAs(fx.root, 'feat/bob', 'bob@example.invalid')
    pushAs(fx.root, 'feat/carol', 'carol@example.invalid')
    const s = sweepOne(fx, {
      mine: true,
      authors: ['bob@example.invalid'],
      provider: 'none',
    })
    expect(remoteIds(s)).toEqual(
      expect.arrayContaining(['remote:origin/feat/mine', 'remote:origin/feat/bob']),
    )
    expect(remoteIds(s)).not.toContain('remote:origin/feat/carol')
    expect(s.othersLeftOut).toBe(1)
  })

  test('an empty author is refused', () => {
    expect(() => parseAuthors([' '])).toThrow(RepoCleanerError)
    expect(parseAuthors(['Alice', 'B@X.io'])).toEqual({
      logins: new Set(['alice']),
      emails: new Set(['b@x.io']),
    })
  })
})

describe('who owns a row', () => {
  /** A remote row; `undefined` for one with no PR. */
  const row = (author?: string | null): RemoteRow =>
    ({
      kind: 'remote',
      evidence: {
        branch: 'feat/x',
        remote: 'origin',
        sha: 'abc',
        hasLocal: false,
        ...(author === undefined
          ? {}
          : {
              pr: {
                number: 1,
                state: 'MERGED',
                mergedAt: null,
                headOid: 'abc',
                baseRef: 'main',
                title: '',
                url: '',
                author,
              },
            }),
      },
    }) as RemoteRow
  const tip = () => ['me@x.io']

  test("a PR's author decides when there is a login to compare it with", () => {
    const owners = parseAuthors(['me', 'me@x.io'])
    expect(isOwned(row('me'), owners, tip)).toBe(true)
    // Someone else's PR on a tip you committed is theirs.
    expect(isOwned(row('them'), owners, tip)).toBe(false)
  })

  test('with only emails, with no PR, or a PR with no author, the tip decides', () => {
    expect(isOwned(row('them'), parseAuthors(['me@x.io']), tip)).toBe(true)
    expect(isOwned(row(), parseAuthors(['me', 'me@x.io']), tip)).toBe(true)
    expect(isOwned(row(null), parseAuthors(['me', 'me@x.io']), tip)).toBe(true)
    expect(isOwned(row(), parseAuthors(['me', 'other@x.io']), tip)).toBe(false)
  })
})

describe('the providers name the signed-in account', () => {
  const target = { host: 'github.com', project: 'acme/app' }

  test('GitHub: the login, the public and verified emails, and the no-reply addresses', () => {
    const gh = cannedGh([], {
      user: { login: 'Me', id: 7, email: 'Public@x.io' },
      emails: [
        { email: 'work@x.io', verified: true },
        { email: 'stale@x.io', verified: false },
      ],
    })
    const user = githubProvider(new Gh('/', { runner: gh })).whoami!('/', target)
    expect(user?.login).toBe('Me')
    expect(user?.emails.sort()).toEqual(
      [
        'public@x.io',
        'work@x.io',
        'me@users.noreply.github.com',
        '7+me@users.noreply.github.com',
      ].sort(),
    )
  })

  test('GitHub: null when `gh api user` fails; the emails are optional', () => {
    const none = githubProvider(new Gh('/', { runner: cannedGh([]) })).whoami!('/', target)
    expect(none).toBeNull()
    const gh = cannedGh([], { user: { login: 'me' } })
    const user = githubProvider(new Gh('/', { runner: gh })).whoami!('/', {
      host: 'ghe.example.com',
      project: 'acme/app',
    })
    expect(user).toEqual({ login: 'me', emails: [] })
  })

  test("GitHub: the PR listing asks for the author, and carries the author's login", () => {
    const fx = repo()
    const sha = fx.pushBranch('origin', 'feat/a')
    const gh = cannedGh([merged(1, 'feat/a', sha, 'alice')])
    const s = sweepOne(fx, { gh })
    const row = s.rows.find((r) => r.id === 'remote:origin/feat/a')
    expect(row?.evidence.pr?.author).toBe('alice')
    const list = gh.calls.find((c) => c[0] === 'pr' && c[1] === 'list')!
    expect(list[list.indexOf('--json') + 1]).toContain('author')
  })

  test('GitLab: the username, and the confirmed emails', () => {
    const glab = cannedGlab([], {
      user: { username: 'me', email: 'Me@x.io', commit_email: 'commit@x.io', public_email: '' },
      emails: [
        { email: 'second@x.io', confirmed_at: '2020-01-01T00:00:00Z' },
        { email: 'pending@x.io', confirmed_at: null },
      ],
    })
    const user = gitlabProvider(glab).whoami!('/', { host: 'gitlab.example.com', project: 'g/p' })
    expect(user?.login).toBe('me')
    expect(user?.emails.sort()).toEqual(['commit@x.io', 'me@x.io', 'second@x.io'])
    expect(glab.calls[0]).toEqual(['api', '--hostname', 'gitlab.example.com', 'user'])
    expect(gitlabProvider(cannedGlab([])).whoami!('/', target)).toBeNull()
  })
})
