/**
 * `--mine` and `--author`: only one's own remote branches, or someone
 * else's, with the rest counted rather than dropped silently (#1312).
 */

import { dirname, join } from 'node:path'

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
import { RepoCleanerError, type RepoSweep } from '../src/types.ts'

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

async function cli(fx: { root: string; git: CommandRunner }, argv: string[], deps: MainDeps = {}) {
  const ctx = captureContext({ cwd: fx.root })
  const code = await main(argv, ctx, { confirm: () => null, runners: { git: fx.git }, ...deps })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

describe('--mine', () => {
  test("lists a merged branch whose PR the signed-in user opened, and leaves out another user's", async () => {
    const fx = repo()
    const mine = fx.pushBranch('origin', 'feat/mine')
    const theirs = pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    land(fx.root, 'feat/mine', 'feat/theirs')
    const gh = cannedGh(
      [merged(1, 'feat/mine', mine, 'me'), merged(2, 'feat/theirs', theirs, 'them')],
      { user: { login: 'me', id: 7 } },
    )
    const res = await cli(fx, ['status', '--remote', '--mine', '--format', 'json'], {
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
      user: { login: 'me', id: 7, html_url: 'https://github.com/me' },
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

  test("someone else's branch is left out before it is classified", () => {
    const fx = repo()
    // Pushed from another clone, so this checkout has no local branch of the name.
    const other = join(dirname(fx.root), 'other')
    sh(dirname(fx.root), ['clone', '-q', fx.bare['origin']!, other])
    const theirs = pushAs(other, 'feat/theirs', 'them@example.invalid')
    const calls: string[][] = []
    const git: CommandRunner = {
      run(argv, opts) {
        calls.push([...argv])
        return fx.git.run(argv, opts)
      },
    }
    const s = sweepOne({ root: fx.root, git }, { mine: true, provider: 'none' })
    expect(s.othersLeftOut).toBe(1)
    // Its tip's emails are read, and nothing else is asked about it.
    const about = calls.filter((argv) => argv.some((a) => a.includes(theirs)))
    expect(about.flat()).not.toContain('merge-base')
    expect(about.flat()).not.toContain('rev-list')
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
    expect(s.notes).toContain(
      '`--mine` found no signed-in account on github.com (`gh` is not signed in), so remote branches there count as yours by commit email alone.',
    )
  })

  test('the note on a missing account is given once a sweep, not once a repository', () => {
    const a = repo()
    const b = repo()
    pushAs(a.root, 'feat/a', ME)
    pushAs(b.root, 'feat/b', ME)
    const gh = cannedGh([], { authenticated: false })
    const swept = sweep([a.root, b.root], {
      cwd: a.root,
      git: a.git,
      gh,
      remotes: [''],
      mine: true,
    })
    const said = swept.repos.flatMap((r) => r.notes).filter((n) => n.includes('`--mine` found'))
    expect(said).toHaveLength(1)
  })

  test('a tip that is not in the clone is shown, not judged, with a note', () => {
    const fx = repo()
    // Only main is fetched, and the branch is pushed from another clone, so
    // `ls-remote` sees a tip this clone does not hold.
    sh(fx.root, ['config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'])
    const other = join(dirname(fx.root), 'other')
    sh(dirname(fx.root), ['clone', '-q', fx.bare['origin']!, other])
    pushAs(other, 'feat/elsewhere', ME)
    const s = sweepOne(fx, { mine: true, provider: 'none' })
    const row = s.rows.find((r) => r.id === 'remote:origin/feat/elsewhere')
    expect(row?.notes).toContain('Not judged by author (see the repository note), so it is shown.')
    expect(s.othersLeftOut).toBe(0)
    expect(s.notes.join(' ')).toContain(
      '1 remote branch could not be judged by author: its tip is not in this clone',
    )
  })

  test('with no email and no PR author to compare, branches are shown with a note', () => {
    const fx = repo()
    pushAs(fx.root, 'feat/a', 'alice@example.invalid')
    pushAs(fx.root, 'feat/b', 'bob@example.invalid')
    const s = sweepOne(fx, { authors: ['alice'], provider: 'none' })
    expect(remoteIds(s)).toEqual(
      expect.arrayContaining(['remote:origin/feat/a', 'remote:origin/feat/b']),
    )
    expect(s.othersLeftOut).toBe(0)
    expect(s.notes.join(' ')).toContain(
      '2 remote branches could not be judged by author: no pull request author to compare and no email to match',
    )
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

  test('clean --remote --mine deletes only the rows the filter kept', async () => {
    const fx = repo()
    const mine = fx.pushBranch('origin', 'feat/mine')
    const theirs = pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    land(fx.root, 'feat/mine', 'feat/theirs')
    const gh = cannedGh(
      [merged(1, 'feat/mine', mine, 'me'), merged(2, 'feat/theirs', theirs, 'them')],
      { user: { login: 'me' } },
    )
    const res = await cli(fx, ['clean', '--remote', '--mine', '-y'], {
      runners: { git: fx.git, gh },
    })
    expect(res.code).toBe(0)
    const left = sh(fx.bare['origin']!, ['branch', '--format=%(refname:short)'])
    expect(left).not.toContain('feat/mine')
    expect(left).toContain('feat/theirs')
  })

  test('plan --mine holds only the rows the filter kept', async () => {
    const fx = repo()
    pushAs(fx.root, 'feat/mine', ME)
    pushAs(fx.root, 'feat/theirs', 'them@example.invalid')
    const res = await cli(fx, ['plan', '--remote', '--mine', '--provider', 'none'])
    expect(res.code).toBe(0)
    const ids = (JSON.parse(res.out) as { repos: { rows: { id: string }[] }[] }).repos[0]!.rows.map(
      (r) => r.id,
    )
    const plan = JSON.parse(res.out) as { options: { mine?: boolean; authors?: string[] } }
    expect(ids).toContain('remote:origin/feat/mine')
    expect(ids).not.toContain('remote:origin/feat/theirs')
    expect(res.err).toContain('1 remote branch by others not shown.')
    expect(plan.options.mine).toBe(true)
    expect(plan.options.authors).toBeUndefined()
  })

  test('is refused without remote rows, and with --plan', async () => {
    const fx = repo()
    const local = await cli(fx, ['status', '--mine'])
    expect(local.code).toBe(2)
    expect(local.err).toContain('--mine has no effect without remote rows')
    const author = await cli(fx, ['status', '--local', '--author', 'me'])
    expect(author.code).toBe(2)
    expect(author.err).toContain('--author has no effect without remote rows')
    const planned = await cli(fx, ['clean', '--plan', 'p.json', '--mine', '-y'])
    expect(planned.code).toBe(2)
    expect(planned.err).toContain('drop --mine')
  })
})

describe('--author', () => {
  test('takes a login or an email, and is repeatable', async () => {
    const fx = repo()
    const byPr = fx.pushBranch('origin', 'feat/by-pr')
    // Bob is named by email, and his branch has a PR: the tip's email still counts.
    const byEmail = pushAs(fx.root, 'feat/by-email', 'Bob@Example.invalid')
    pushAs(fx.root, 'feat/other', 'carol@example.invalid')
    const gh = cannedGh([
      merged(4, 'feat/by-pr', byPr, 'Alice'),
      merged(5, 'feat/by-email', byEmail, 'bob'),
    ])
    const res = await cli(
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
    const out = JSON.parse(res.out) as {
      options: { authors?: string[] }
      repos: { rows: { id: string }[] }[]
    }
    const ids = out.repos[0]!.rows.map((r) => r.id)
    expect(out.options.authors).toEqual(['alice', 'bob@example.invalid'])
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

describe('who owns a branch', () => {
  const tip = ['me@x.io']

  test("yes when the PR's author is a login, or the tip's email is an email", () => {
    expect(isOwned('me', parseAuthors(['me']), [])).toBe(true)
    expect(isOwned('them', parseAuthors(['bob', 'me@x.io']), tip)).toBe(true)
    expect(isOwned(undefined, parseAuthors(['me@x.io']), tip)).toBe(true)
    expect(isOwned(null, parseAuthors(['me', 'me@x.io']), tip)).toBe(true)
  })

  test('no when neither matches and one of them could have', () => {
    expect(isOwned('them', parseAuthors(['me']), null)).toBe(false)
    expect(isOwned(undefined, parseAuthors(['me', 'other@x.io']), tip)).toBe(false)
  })

  test('null when nothing could tell', () => {
    // No PR author and no email; no login at all; an email but no tip read.
    expect(isOwned(undefined, parseAuthors(['me']), tip)).toBeNull()
    expect(isOwned('them', parseAuthors([]), tip)).toBeNull()
    expect(isOwned('them', parseAuthors(['me', 'me@x.io']), null)).toBeNull()
  })
})

describe('the providers name the signed-in account', () => {
  const target = { host: 'github.com', project: 'acme/app' }

  test('GitHub: the login, the public and verified emails, and the no-reply addresses', () => {
    const gh = cannedGh([], {
      user: { login: 'Me', id: 7, email: 'Public@x.io', html_url: 'https://github.com/Me' },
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

  test('GitHub: the no-reply addresses are those of the host that answered, not the alias', () => {
    const gh = cannedGh([], {
      user: { login: 'me', id: 7, html_url: 'https://github.com/me' },
      signedInHosts: [],
    })
    const user = githubProvider(new Gh('/', { runner: gh })).whoami!('/', {
      host: 'github-work',
      project: 'acme/app',
    })
    expect(user?.emails.sort()).toEqual([
      '7+me@users.noreply.github.com',
      'me@users.noreply.github.com',
    ])
  })

  test("GitHub: the PR listing asks for the author, and carries the author's login", () => {
    const fx = repo()
    const sha = fx.pushBranch('origin', 'feat/a')
    const gh = cannedGh([merged(1, 'feat/a', sha, 'alice')])
    const s = sweepOne(fx, { gh })
    const row = s.rows.find((r) => r.id === 'remote:origin/feat/a')
    expect(row?.evidence.pr?.author).toBe('alice')
    const list = gh.calls.find(
      (c) =>
        c[0] === 'api' &&
        c[1] === 'graphql' &&
        c.some((a) => a.startsWith('query=query PullRequestList')),
    )!
    expect(list.find((a) => a.startsWith('query='))).toMatch(/\bauthor\b/)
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
