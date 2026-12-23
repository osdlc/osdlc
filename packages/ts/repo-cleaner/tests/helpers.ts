import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CommandResult, type CommandRunner, spawnRunner } from '@osdlc/command-seam'
import { fakeGitHub, prRow, repoRow, type GhPrJson } from '@osdlc/typed-gh/testing'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeGitFixture } from '@osdlc/typed-git/testing'

/** Run git in `cwd` with the fixture identity; a failing command throws. */
export function sh(cwd: string, args: string[]): string {
  return new Git(cwd, { env: { ...IDENTITY } }).rawChecked(args).stdout.trim()
}

/** Like {@link sh} with the arguments the other way round, and a failing command yields ''. */
export function git(args: string[], cwd: string): string {
  const result = new Git(cwd, { env: { ...IDENTITY } }).raw(args)
  return result.exitCode === 0 ? result.stdout.trim() : ''
}

/** Stage everything in `cwd` and commit it, even when nothing changed. */
export function commit(cwd: string, message: string): void {
  git(['add', '-A'], cwd)
  git(['commit', '--allow-empty', '-m', message], cwd)
}

/** Write `content` to `file` under `cwd` and commit it; returns the new commit's sha. */
export function commitFile(cwd: string, file: string, content: string, message: string): string {
  writeFileSync(join(cwd, file), content, 'utf-8')
  commit(cwd, message)
  return sh(cwd, ['rev-parse', 'HEAD'])
}

/**
 * A new repository on `main` with one commit, in a fresh temp directory. The
 * path is resolved, because macOS puts the temp dir behind a symlink and git
 * answers with the resolved path.
 */
export function newRepo(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)))
  makeGitFixture({ dir, initialBranch: 'main' })
  commitFile(dir, 'README.md', '# fixture\n', 'initial commit')
  return dir
}

/** The git dir of the checkout at `dir`. */
export const gitDirOf = (dir: string): string => sh(dir, ['rev-parse', '--absolute-git-dir'])

/**
 * Date the `HEAD` file of the checkout at `dir`, which git writes each time
 * HEAD moves: by default when {@link IDENTITY} dates the reflog. `daysAgo`
 * counts back from now.
 */
export function settleHead(dir: string, daysAgo?: number): void {
  const at =
    daysAgo === undefined
      ? new Date('2020-01-01T00:00:00Z')
      : new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
  utimesSync(join(gitDirOf(dir), 'HEAD'), at, at)
}

export interface CannedPr {
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  headRefName: string
  headRefOid: string
  baseRefName?: string
  isCrossRepository?: boolean
  headRepositoryOwner?: { login: string }
  /** Who opened it, as `gh --json author` prints it. */
  author?: { login: string }
}

/** One pull request listing a {@link cannedGh} was asked for. */
export interface CannedListing {
  /** The repository listed, `owner/name`. */
  repo: string
  /** The host it was asked on (`GH_HOST`), or `undefined` for gh's default. */
  host: string | undefined
  /** The states asked for, as the query names them: `OPEN`, or `OPEN,CLOSED,MERGED`. */
  states: string
  /** The head branch asked for, or `undefined` for every head. */
  head: string | undefined
}

/**
 * A `gh` that lists `prs` and answers the fork probe, and fails everything else.
 * `installed: false` fails `--version`, `authenticated: false` fails `auth`,
 * and `listError` fails the listing with that stderr. The listing goes
 * through `gh api graphql`, which `@osdlc/typed-gh`'s `fakeGitHub` answers
 * from the rows: it honours the states, the head and the page size asked
 * for, and keeps the rows' order, so list `prs` newest first. A clone (no
 * repository named) is `o/r`. `fork` is the parent `repos/<owner>/<name>`
 * reports; absent, the repository is not a fork. `byRepo` and `forks` answer
 * per repository, keyed `owner/name`: a listing of `owner/name` lists
 * `byRepo`'s rows for it, and `api repos/<owner/name>` reports `forks`'
 * parent for it; a repository in neither falls back to `prs` and `fork`.
 * `api repos/<owner/name>` reports the repository's `full_name` and
 * `html_url` under its name, or the one `renamed` maps it to.
 * `api repos/<owner/name>/commits/<sha>/pulls` answers `commits[sha]` as REST
 * pull requests (none by default; a cross-repository one with its head in
 * `someone/fork`), or fails with `commitError` and HTTP `commitStatus` (404 by
 * default); with `-i` the answer starts with its status line.
 * `calls` records every argv, `hosts` the `GH_HOST` each call was run with,
 * and `listings` every listing.
 */
export function cannedGh(
  prs: CannedPr[],
  opts: {
    installed?: boolean
    authenticated?: boolean
    listError?: string
    fork?: string
    /** `auth status --hostname <h>` succeeds only for these hosts. */
    signedInHosts?: string[]
    /** `api repos/...` fails, as under a rate limit. */
    apiFails?: boolean
    /** The fork probe reports a fork with no parent name. */
    forkWithoutParent?: boolean
    /** A listing of `owner/name` answers with these instead of `prs`. */
    byRepo?: Record<string, CannedPr[]>
    /** `api repos/<owner/name>` reports this parent instead of `fork`. */
    forks?: Record<string, string>
    /** `api …/commits/<sha>/pulls` answers these PRs for `sha`. */
    commits?: Record<string, CannedPr[]>
    /** `api …/commits/<sha>/pulls` fails with this message. */
    commitError?: string
    /** The HTTP status of `commitError`. */
    commitStatus?: number
    /** `api repos/<owner/name>` answers with the new name of a renamed repository. */
    renamed?: Record<string, string>
    /** `api user` answers with this account; absent, it fails. */
    user?: { login: string; id?: number; email?: string | null; html_url?: string }
    /** `api user/emails` answers with these; absent, it fails as without the `user:email` scope. */
    emails?: Array<{ email: string; verified: boolean }>
  } = {},
): CommandRunner & {
  calls: string[][]
  hosts: (string | undefined)[]
  listings: CannedListing[]
} {
  const calls: string[][] = []
  const hosts: (string | undefined)[] = []
  const listings: CannedListing[] = []
  const shape = (list: CannedPr[]) =>
    list.map((pr) =>
      prRow({
        baseRefName: 'main',
        isCrossRepository: false,
        mergedAt: pr.state === 'MERGED' ? '2020-01-02T00:00:00Z' : null,
        title: `PR ${pr.number}`,
        url: `https://example.invalid/pull/${pr.number}`,
        ...pr,
        headRepositoryOwner:
          pr.headRepositoryOwner === undefined ? undefined : { id: '', ...pr.headRepositoryOwner },
      }),
    )
  const rows = shape(prs)
  const byRepo = new Map(Object.entries(opts.byRepo ?? {}).map(([k, v]) => [k, shape(v)]))
  /** The value of a `-F`/`-f` field of a `gh api` call. */
  const field = (argv: readonly string[], key: string) => {
    const at = argv.findIndex(
      (a, i) => (a === '-F' || a === '-f') && argv[i + 1]?.startsWith(`${key}=`) === true,
    )
    return at === -1 ? undefined : argv[at + 1]!.slice(key.length + 1)
  }
  return {
    calls,
    hosts,
    listings,
    run(argv, runOpts) {
      calls.push([...argv])
      hosts.push(runOpts?.env?.['GH_HOST'])
      const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
      const fail = (stderr: string) => ({ exitCode: 1, stdout: '', stderr })
      if (argv[0] === '--version') return opts.installed === false ? fail('not installed') : ok()
      if (argv[0] === 'auth') {
        const host = argv[argv.indexOf('--hostname') + 1]
        if (opts.signedInHosts !== undefined && argv.includes('--hostname')) {
          return opts.signedInHosts.includes(host!) ? ok() : fail('not signed in')
        }
        return opts.authenticated === false ? fail('not signed in') : ok()
      }
      const host = runOpts?.env?.['GH_HOST']
      const owner = field(argv, 'owner')
      const name = field(argv, 'name')
      const repo = owner === undefined || name === undefined ? 'o/r' : `${owner}/${name}`
      const github = fakeGitHub({
        repo: repoRow({ nameWithOwner: repo, url: `https://${host ?? 'github.com'}/${repo}` }),
        prs: byRepo.get(repo) ?? rows,
      })
      if (argv[0] === 'repo' && argv[1] === 'view') return github.answer(argv) ?? fail('?')
      if (argv[0] === 'api' && argv[1] === 'graphql') {
        const query = field(argv, 'query') ?? ''
        if (/^query PullRequestList\b/.test(query)) {
          listings.push({
            repo,
            host,
            states: /states:\[([A-Z,]+)\]/.exec(query)?.[1] ?? '',
            head: field(argv, 'head'),
          })
          if (opts.listError !== undefined) return fail(opts.listError)
        }
        return github.answer(argv) ?? fail('not canned')
      }
      if (argv[0] === 'api' && argv.at(-1) === 'user') {
        return opts.user === undefined ? fail('HTTP 401') : ok(JSON.stringify(opts.user))
      }
      if (argv[0] === 'api' && argv.at(-1) === 'user/emails') {
        return opts.emails === undefined ? fail('HTTP 404') : ok(JSON.stringify(opts.emails))
      }
      if (argv[0] === 'api') {
        const pulls = argv.find((a) => /^repos\/.+\/commits\/[0-9a-f]+\/pulls/.test(a))
        if (pulls !== undefined) {
          const head = (status: number) =>
            argv.includes('-i') ? `HTTP/2.0 ${status} X\r\n\r\n` : ''
          if (opts.commitError !== undefined) {
            const status = opts.commitStatus ?? 404
            return {
              exitCode: 1,
              stdout: `${head(status)}${JSON.stringify({ message: opts.commitError })}`,
              stderr: `gh: ${opts.commitError} (HTTP ${status})`,
            }
          }
          const sha = /\/commits\/([0-9a-f]+)\/pulls/.exec(pulls)![1]!
          return ok(
            `${head(200)}${JSON.stringify(shape(opts.commits?.[sha] ?? []).map(restShape))}`,
          )
        }
        if (opts.apiFails === true) return fail('HTTP 403: rate limit')
        if (opts.forkWithoutParent === true) return ok('{"fork":true}')
        const endpoint = argv.find((a) => a.startsWith('repos/'))
        const named = endpoint?.slice('repos/'.length) ?? ''
        const parent = opts.forks?.[named] ?? opts.fork
        const fullName = opts.renamed?.[named] ?? named
        const host = argv.includes('--hostname')
          ? argv[argv.indexOf('--hostname') + 1]
          : 'github.com'
        return ok(
          JSON.stringify({
            full_name: fullName,
            html_url: `https://${host}/${fullName}`,
            ...(parent === undefined
              ? { fork: false }
              : { fork: true, parent: { full_name: parent } }),
          }),
        )
      }
      return { exitCode: 1, stdout: '', stderr: 'not canned' }
    },
  }
}

/** A canned PR as GitHub's REST API spells it. */
function restShape(pr: GhPrJson) {
  const own = { full_name: 'acme/app' }
  return {
    number: pr.number,
    state: pr.state === 'OPEN' ? 'open' : 'closed',
    merged_at: pr.mergedAt,
    title: pr.title,
    html_url: pr.url,
    user: pr.author === null ? null : { login: pr.author.login },
    head: {
      ref: pr.headRefName,
      sha: pr.headRefOid,
      repo: pr.isCrossRepository === true ? { full_name: 'someone/fork' } : own,
    },
    base: { ref: pr.baseRefName, repo: own },
  }
}

export interface CannedMr {
  iid: number
  state: 'opened' | 'merged' | 'closed' | 'locked'
  source_branch: string
  sha: string
  target_branch?: string
  /** Defaults to the target project's id, so the MR is not a fork's. */
  source_project_id?: number
  author?: { username: string }
}

/**
 * A `glab` that answers `api …/merge_requests` with `mrs` (100 to a page,
 * filtered by `source_branch` and `state=opened`) and fails everything else. `calls` records
 * every argv it was given.
 */
export function cannedGlab(
  mrs: CannedMr[],
  opts: {
    installed?: boolean
    authenticated?: boolean
    /** `api user` answers with this account; absent, it fails. */
    user?: Record<string, unknown>
    /** `api user/emails` answers with these; absent, it fails. */
    emails?: Array<{ email: string; confirmed_at: string | null }>
  } = {},
): CommandRunner & { calls: string[][] } {
  const rows = mrs.map((mr) => ({
    target_branch: 'main',
    source_project_id: 1,
    target_project_id: 1,
    merged_at: mr.state === 'merged' ? '2020-01-02T00:00:00Z' : null,
    title: `MR ${mr.iid}`,
    web_url: `https://gitlab.example.invalid/-/merge_requests/${mr.iid}`,
    ...mr,
  }))
  const calls: string[][] = []
  return {
    calls,
    run(argv) {
      calls.push([...argv])
      const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
      if (opts.installed === false) {
        return { exitCode: 1, stdout: '', stderr: '', neverExited: true, reason: 'spawn' as const }
      }
      if (argv[0] === '--version') return ok('glab 1.50.0')
      if (argv[0] === 'auth') {
        return opts.authenticated === false ? { exitCode: 1, stdout: '', stderr: 'no token' } : ok()
      }
      if (argv[0] === 'api' && (argv.at(-1) === 'user' || argv.at(-1) === 'user/emails')) {
        const body = argv.at(-1) === 'user' ? opts.user : opts.emails
        return body === undefined
          ? { exitCode: 1, stdout: '', stderr: '401 Unauthorized' }
          : ok(JSON.stringify(body))
      }
      if (argv[0] === 'api') {
        const url = new URL(`https://x/${argv.at(-1)!}`)
        const page = Number(url.searchParams.get('page') ?? '1')
        const branch = url.searchParams.get('source_branch')
        const state = url.searchParams.get('state')
        const matching = rows.filter(
          (r) =>
            (branch === null || r.source_branch === branch) &&
            (state !== 'opened' || r.state === 'opened'),
        )
        return ok(JSON.stringify(matching.slice((page - 1) * 100, page * 100)))
      }
      return { exitCode: 1, stdout: '', stderr: 'not canned' }
    },
  }
}

/** A git runner that answers some argv itself and runs the rest for real. */
export function interposedRunner(
  answer: (argv: string[]) => CommandResult | undefined,
): CommandRunner {
  const real = spawnRunner('git', { absolutePathOnly: true })
  return {
    run(argv, opts) {
      return answer(argv) ?? real.run(argv, opts)
    },
  }
}

/** Whether `argv` is `git remote get-url origin`. */
export function isGetUrlOrigin(argv: string[]): boolean {
  return getUrlOf(argv) === 'origin'
}

/** The remote `argv` asks the URL of, when it is `git remote get-url <name>`. */
export function getUrlOf(argv: string[]): string | null {
  return argv.includes('remote') && argv.includes('get-url') ? (argv.at(-1) ?? null) : null
}

/** One remote of a {@link withRemotes} fixture. */
export interface RemoteSpec {
  /** Its default branch: what its `HEAD` points at. Default `main`. */
  defaultBranch?: string
  /** `owner/name` on GitHub: `git remote get-url` reports it there, so its pull requests are looked up with `gh --repo`. */
  github?: string
  /** The host in that URL, as an SSH alias: `git@<alias>:owner/name.git`. */
  alias?: string
}

export interface Remotes {
  /** The checkout, on `main`, tracking the first remote. */
  root: string
  /** Each remote's bare repository. */
  bare: Record<string, string>
  /**
   * A git runner for the sweep: real, except that `git remote get-url` reports
   * each remote's GitHub URL where it has one.
   */
  git: CommandRunner
  /** Commit `file` on a new `branch` from `main`, push it to `remote`, and return to `main`; the commit's sha. */
  pushBranch(remote: string, branch: string): string
  cleanup(): void
}

/**
 * A checkout with a bare repository for each of `remotes`, in order, each
 * holding the checkout's `main` as its own default branch, with every
 * `refs/remotes/<name>/HEAD` set. For a fork and its parent, or remotes with
 * different default branches.
 */
export function withRemotes(prefix: string, remotes: Record<string, RemoteSpec>): Remotes {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)))
  const root = join(parent, 'checkout')
  mkdirSync(root)
  makeGitFixture({ dir: root, initialBranch: 'main' })
  commitFile(root, 'README.md', '# fixture\n', 'initial commit')
  const bare: Record<string, string> = {}
  for (const [name, spec] of Object.entries(remotes)) {
    const dir = join(parent, `${name}.git`)
    const head = spec.defaultBranch ?? 'main'
    makeGitFixture({ dir, bare: true, initialBranch: head })
    // Not `git remote add`: newer git refuses a name inside another's, such as
    // `origin/mirror` beside `origin`, though a config that has both still works.
    sh(root, ['config', `remote.${name}.url`, dir])
    sh(root, ['config', `remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${name}/*`])
    sh(root, ['push', '-q', name, `main:${head}`])
    sh(root, ['remote', 'set-head', name, '--auto'])
    bare[name] = dir
  }
  const first = Object.keys(remotes)[0]
  if (first !== undefined) {
    sh(root, [
      'branch',
      '-q',
      '--set-upstream-to',
      `${first}/${remotes[first]!.defaultBranch ?? 'main'}`,
    ])
  }
  const git = interposedRunner((argv) => {
    const named = getUrlOf(argv)
    const { github: project, alias } = (named === null ? undefined : remotes[named]) ?? {}
    const base = alias === undefined ? 'https://github.com/' : `git@${alias}:`
    return project === undefined
      ? undefined
      : { exitCode: 0, stdout: `${base}${project}.git\n`, stderr: '' }
  })
  return {
    root,
    bare,
    git,
    pushBranch(remote, branch) {
      sh(root, ['checkout', '-q', '-b', branch, 'main'])
      const sha = commitFile(
        root,
        `${branch.replaceAll('/', '-')}.txt`,
        `${branch}\n`,
        `feat: ${branch}`,
      )
      sh(root, ['push', '-q', remote, branch])
      sh(root, ['checkout', '-q', 'main'])
      return sha
    },
    cleanup: () => rmSync(parent, { recursive: true, force: true }),
  }
}
