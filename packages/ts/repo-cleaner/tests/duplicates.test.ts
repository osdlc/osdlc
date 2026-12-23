/**
 * Two checkouts of one repository in one sweep: under the same name, or under
 * the old and new names of a renamed one. They are listed as duplicates, and
 * the repository's remote branches are judged in the first checkout only.
 * `clean` counts a remote branch deleted through one checkout as gone from all.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { captureContext } from '@osdlc/cli-tool'

import { cannedGh, commitFile, getUrlOf, sh } from './helpers.ts'
import { check, run, type CheckOptions } from '../src/clean.ts'
import { main } from '../src/cli.ts'
import { parsePlan, plan, type Plan } from '../src/plan.ts'
import { renderText } from '../src/render.ts'
import {
  addressOf,
  mayBeSameRepository,
  mayDeleteFrom,
  nameFromCanonical,
  nameFromUrl,
  repositoryAddress,
} from '../src/repository.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { RemoteInfo, RepoSweep } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const c of cleanups.splice(0)) c()
})

interface Checkouts {
  /** The directory holding the checkouts, and nothing else. */
  parent: string
  bare: string
  /** Each checkout's root, by the name it was given. */
  roots: Record<string, string>
  /** Real git, except that `remote get-url <name>` reports the URL each remote was given. */
  git: CommandRunner
  /** How many fetches ran, by checkout root. */
  fetches: Map<string, number>
}

/**
 * One bare repository holding `main`, `merged` (merged into `main`) and
 * `feature` (not merged), cloned once per entry of `slugs`. Each clone's
 * `origin` reports the GitHub repository its entry names; an entry that maps
 * remote names to repositories adds the others as remotes of the same bare
 * repository. An entry holding a `:` is a whole URL rather than a GitHub
 * `owner/name`. A clone named in `failFetch` cannot fetch.
 */
function checkouts(
  slugs: Record<string, string | Record<string, string>>,
  failFetch: string[] = [],
): Checkouts {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rc-dups-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const bare = join(dir, 'remote.git')
  sh(dir, ['init', '-q', '--bare', '-b', 'main', bare])
  const seed = join(dir, 'seed')
  sh(dir, ['clone', '-q', bare, seed])
  sh(seed, ['checkout', '-q', '-b', 'main'])
  commitFile(seed, 'README.md', '# seed\n', 'initial')
  sh(seed, ['push', '-q', '-u', 'origin', 'main'])
  sh(seed, ['checkout', '-q', '-b', 'merged'])
  commitFile(seed, 'merged.txt', 'merged\n', 'feat: merged')
  sh(seed, ['push', '-q', 'origin', 'merged'])
  sh(seed, ['checkout', '-q', 'main'])
  sh(seed, ['merge', '-q', '--ff-only', 'merged'])
  sh(seed, ['push', '-q', 'origin', 'main'])
  sh(seed, ['checkout', '-q', '-b', 'feature'])
  commitFile(seed, 'feature.txt', 'feature\n', 'feat: feature')
  sh(seed, ['push', '-q', 'origin', 'feature'])

  const parent = join(dir, 'checkouts')
  mkdirSync(parent)
  const roots: Record<string, string> = {}
  const urls = new Map<string, string>()
  for (const [name, spec] of Object.entries(slugs)) {
    const root = join(parent, name)
    sh(parent, ['clone', '-q', bare, root])
    roots[name] = root
    const remotes = typeof spec === 'string' ? { origin: spec } : spec
    for (const [remote, slug] of Object.entries(remotes)) {
      if (remote !== 'origin') sh(root, ['remote', 'add', remote, bare])
      const url = slug.includes(':') ? slug : `https://github.com/${slug}.git`
      urls.set(`${root}\0${remote}`, `${url}\n`)
    }
  }
  const failing = new Set(failFetch.map((name) => roots[name]!))
  const fetches = new Map<string, number>()
  const real = spawnRunner('git', { absolutePathOnly: true })
  const git: CommandRunner = {
    run(argv, opts) {
      const at = opts?.cwd ?? ''
      const url = urls.get(`${at}\0${getUrlOf(argv)}`)
      if (url !== undefined) return { exitCode: 0, stdout: url, stderr: '' }
      if (argv.includes('fetch') && Object.values(roots).includes(at)) {
        fetches.set(at, (fetches.get(at) ?? 0) + 1)
        if (failing.has(at)) return { exitCode: 1, stdout: '', stderr: 'fatal: unreachable' }
      }
      return real.run(argv, opts)
    },
  }
  return { parent, bare, roots, git, fetches }
}

/** A worktree of `root` on a new `feature` that tracks `origin/feature`, clean; its path. */
function featureWorktree(root: string): string {
  const path = `${root}-feature`
  sh(root, ['worktree', 'add', '-q', '--track', '-b', 'feature', path, 'origin/feature'])
  return path
}

/** `git`, but `remote` of the checkout at `root` fetches from `fetchUrl` and pushes to `pushUrls`. */
const withUrls = (
  git: CommandRunner,
  root: string,
  remote: string,
  fetchUrl: string,
  pushUrls: string[],
): CommandRunner => ({
  run(argv, opts) {
    if (opts?.cwd !== root || getUrlOf(argv) !== remote) return git.run(argv, opts)
    const urls = argv.includes('--push') ? pushUrls : [fetchUrl]
    const whole = urls.map((url) => (url.includes(':') ? url : `https://github.com/${url}.git`))
    return { exitCode: 0, stdout: `${whole.join('\n')}\n`, stderr: '' }
  },
})

/** An `ssh` whose config maps each alias in `hosts` to its host. */
const sshConfig = (hosts: Record<string, string>): CommandRunner => ({
  run: (argv) => ({
    exitCode: 0,
    stdout: `hostname ${hosts[argv.at(-1)!] ?? argv.at(-1)!}\n`,
    stderr: '',
  }),
})

const remoteRows = (s: RepoSweep | undefined) =>
  (s?.rows ?? []).filter((r) => r.kind === 'remote').map((r) => r.name)

const byRoot = (swept: { repos: RepoSweep[] }, root: string) =>
  swept.repos.find((r) => r.repo?.root === root)

describe('a renamed repository', () => {
  const renamed = { 'acme/old-name': 'acme/new-name' }

  test('the old and new names are one repository, listed with renamedFrom', () => {
    const fx = checkouts({ a: 'acme/old-name', b: 'acme/new-name', c: 'acme/old-name' })
    const gh = cannedGh([], { renamed })
    const swept = sweep([fx.parent], { cwd: fx.parent, git: fx.git, gh, remotes: [''] })
    expect(swept.duplicates).toEqual([
      {
        slug: 'acme/new-name',
        roots: [fx.roots['a'], fx.roots['b'], fx.roots['c']],
        renamedFrom: ['acme/old-name'],
      },
    ])
    expect(renderText(swept)).toContain(
      'Duplicate checkouts\n  acme/new-name (renamed from acme/old-name)\n',
    )
    // The name comes from the call the fork probe makes anyway: one per
    // repository name in the sweep, none added for the canonical name. The
    // listings are `api graphql` calls of their own.
    const asked = gh.calls
      .filter((c) => c[0] === 'api' && c[1] !== 'graphql')
      .map((c) => c.find((a) => a.startsWith('repos/')))
    expect(asked.sort()).toEqual(['repos/acme/new-name', 'repos/acme/old-name'])
    expect(byRoot(swept, fx.roots['a']!)?.repo?.remotes[0]?.canonical).toBe('acme/new-name')
  })

  test('names that differ only in case are one repository, with no renamedFrom', () => {
    const fx = checkouts({ a: 'Acme/App', b: 'acme/app' })
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      remotes: [''],
      provider: 'none',
    })
    expect(swept.duplicates).toEqual([{ slug: 'Acme/App', roots: [fx.roots['a'], fx.roots['b']] }])
    expect(remoteRows(byRoot(swept, fx.roots['b']!))).toEqual([])
  })

  test('a lookup that fails is noted, and the URL name is the key', () => {
    const fx = checkouts({ a: 'acme/old-name', b: 'acme/new-name' })
    const gh = cannedGh([], { renamed, apiFails: true })
    const swept = sweep([fx.parent], { cwd: fx.parent, git: fx.git, gh, remotes: [''] })
    expect(swept.duplicates).toEqual([])
    expect(byRoot(swept, fx.roots['a']!)?.notes).toContain(
      'The provider did not give the current name of acme/old-name, so its checkouts are matched by the name in the remote URL.',
    )
  })

  test('without remote rows, or with one checkout and one remote, no name is asked', () => {
    const fx = checkouts({ a: 'acme/old-name', b: 'acme/new-name' })
    const gh = cannedGh([], { renamed })
    const local = sweep([fx.parent], { cwd: fx.parent, git: fx.git, gh })
    expect(local.repos.map((r) => r.repo?.remotes[0]?.canonical)).toEqual([null, null])
    // What gh is asked is for the local rows' pull requests; without them, nothing.
    const quiet = cannedGh([], { renamed })
    sweep([fx.parent], { cwd: fx.parent, git: fx.git, gh: quiet, provider: 'none' })
    expect(quiet.calls).toEqual([])
    const one = sweep([fx.roots['a']!], { cwd: fx.parent, git: fx.git, gh, remotes: [''] })
    expect(one.repos[0]?.repo?.remotes[0]?.canonical).toBeNull()
  })

  test('a provider that is signed out keys by slug', () => {
    const fx = checkouts({ a: 'acme/old-name', b: 'acme/new-name' })
    const gh = cannedGh([], { renamed, authenticated: false })
    const swept = sweep([fx.parent], { cwd: fx.parent, git: fx.git, gh, remotes: [''] })
    expect(swept.duplicates).toEqual([])
    expect(gh.calls.filter((c) => c[0] === 'api')).toEqual([])
  })

  test('--provider none keys by slug, as before', () => {
    const fx = checkouts({ a: 'acme/old-name', b: 'acme/new-name' })
    const gh = cannedGh([], { renamed })
    const opts: SweepOptions = { cwd: fx.parent, git: fx.git, gh, provider: 'none' }
    const swept = sweep([fx.parent], { ...opts, remotes: [''] })
    expect(swept.duplicates).toEqual([])
    expect(gh.calls).toEqual([])
    // Two names, so two repositories: each judges its own remote branches.
    expect(remoteRows(byRoot(swept, fx.roots['a']!)).length).toBeGreaterThan(0)
    expect(remoteRows(byRoot(swept, fx.roots['b']!))).toEqual(
      remoteRows(byRoot(swept, fx.roots['a']!)),
    )
  })
})

describe('remote branches judged once per repository', () => {
  const renamed = { 'acme/old-name': 'acme/new-name' }

  test('the first checkout by path judges them; the other says where', () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      gh: cannedGh([], { renamed }),
      remotes: [''],
    })
    const [a, b] = [byRoot(swept, fx.roots['a']!), byRoot(swept, fx.roots['b']!)]
    expect(a?.error).toBeNull()
    expect(b?.error).toBeNull()
    expect(remoteRows(a).sort()).toEqual(['origin/feature', 'origin/main', 'origin/merged'])
    expect(remoteRows(b)).toEqual([])
    expect(b?.notes).toContain(
      `Remote branches of \`origin\` are judged in ${fx.roots['a']}, a checkout of the same repository.`,
    )
    // The totals count each remote branch once.
    expect(swept.counts.remote.total).toBe(3)
    // The other checkout still judges its local rows against a fetched default branch.
    expect(b?.repo?.fetchedRemotes).toEqual(['origin'])
    expect(b?.rows.some((r) => r.kind === 'branch')).toBe(true)
    // Its plan judges no remote, so a re-check does not judge them there either.
    const p = plan(swept)
    expect(p.repos.find((r) => r.root === fx.roots['b'])?.remotes).toEqual([])
  })

  test('two remotes of one checkout that name one repository are judged once', () => {
    const fx = checkouts({ a: { origin: 'acme/old-name', renamed: 'acme/new-name' } })
    const swept = sweep([fx.roots['a']!], {
      cwd: fx.parent,
      git: fx.git,
      gh: cannedGh([], { renamed }),
      remotes: ['*'],
    })
    const a = swept.repos[0]
    expect(a?.error).toBeNull()
    expect(remoteRows(a).sort()).toEqual(['origin/feature', 'origin/main', 'origin/merged'])
    expect(a?.notes).toContain(
      "Remote branches of `renamed` are judged as `origin`'s: both name the same repository.",
    )
    expect(plan(swept).repos[0]?.remotes).toEqual(['origin'])
  })

  test('one name in two checkouts, without a provider, is judged once too', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' })
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      remotes: [''],
      provider: 'none',
    })
    expect(swept.duplicates).toEqual([{ slug: 'acme/app', roots: [fx.roots['a'], fx.roots['b']] }])
    expect(remoteRows(byRoot(swept, fx.roots['a']!))).toHaveLength(3)
    expect(remoteRows(byRoot(swept, fx.roots['b']!))).toEqual([])
  })

  test('remote rows alone: the other checkout fetches nothing', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' })
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      only: ['remote'],
      remotes: [''],
      provider: 'none',
    })
    expect(byRoot(swept, fx.roots['b']!)?.repo?.fetchedRemotes).toEqual([])
    expect(fx.fetches.get(fx.roots['b']!)).toBeUndefined()
  })

  test('a checkout that fails leaves them to the next one', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' }, ['a'])
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      remotes: [''],
      provider: 'none',
    })
    expect(byRoot(swept, fx.roots['a']!)?.error).toContain('fetch of origin failed')
    const b = byRoot(swept, fx.roots['b']!)
    expect(remoteRows(b)).toHaveLength(3)
    expect(b?.notes).toEqual([])
  })

  test('status --all prints each remote branch once', async () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const ctx = captureContext({ cwd: fx.parent })
    const code = await main(['status', '--all', fx.parent], ctx, {
      confirm: () => null,
      runners: { git: fx.git, gh: cannedGh([], { renamed }) },
    })
    expect(code).toBe(0)
    const out = ctx.io.out
    expect(out.match(/origin\/merged/g)).toHaveLength(1)
    expect(out).toContain('acme/new-name (renamed from acme/old-name)')
  })

  test('clean --all over both checkouts deletes each remote branch once', () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const runners = { git: fx.git, gh: cannedGh([], { renamed }) }
    const p = plan(sweep([fx.parent], { cwd: fx.parent, remotes: [''], ...runners }))
    const receipt = run(check(p, {}, { cwd: fx.parent, ...runners }), {
      cwd: fx.parent,
      source: '(test)',
      ...runners,
    })
    expect(receipt.status).toBe('complete')
    const deletes = receipt.steps.filter((s) => s.action === 'delete-remote')
    expect(deletes.map((s) => [s.repo, s.row])).toEqual([[fx.roots['a'], 'remote:origin/merged']])
    expect(receipt.dropped.filter((d) => d.reason === 'duplicate')).toEqual([])
    expect(sh(fx.bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/'])).not.toContain(
      'refs/heads/merged',
    )
  })
})

describe('which repository a remote names', () => {
  const swept = (specs: Record<string, string>, opts: Partial<SweepOptions> = {}) => {
    const fx = checkouts(specs)
    const result = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      ssh: sshConfig({}),
      remotes: [''],
      only: ['remote'],
      provider: 'none',
      ...opts,
    })
    const rows = Object.values(fx.roots).map((root) => remoteRows(byRoot(result, root)).length)
    return { fx, duplicates: result.duplicates, rows, result }
  }

  test('a same-named repository on a host gh is not signed in to is another one', () => {
    for (const url of ['https://codeberg.org/acme/app.git', 'git@codeberg.org:acme/app.git']) {
      const { duplicates, rows } = swept(
        { a: 'acme/app', b: url },
        { provider: 'auto', gh: cannedGh([], { signedInHosts: ['github.com'] }) },
      )
      expect(duplicates).toEqual([])
      expect(rows).toEqual([3, 3])
    }
  })

  test('an SSH alias is the host ssh maps it to, and is not a rename', () => {
    const gh = () =>
      cannedGh([], { signedInHosts: ['github.com'], renamed: { 'acme/old': 'acme/app' } })
    const ssh = sshConfig({ 'github-work': 'github.com' })
    const alias = { a: 'acme/app', b: 'git@github-work:acme/app.git' }
    const one = swept(alias, { provider: 'auto', gh: gh(), ssh })
    expect(one.duplicates).toEqual([
      { slug: 'acme/app', roots: [one.fx.roots['a'], one.fx.roots['b']] },
    ])
    expect(one.rows).toEqual([3, 0])
    // Renamed as well: the old name is still listed.
    const both = swept(
      { a: 'acme/app', b: 'git@github-work:acme/old.git' },
      { provider: 'auto', gh: gh(), ssh },
    )
    expect(both.duplicates[0]?.renamedFrom).toEqual(['github-work/acme/old'])
    // An alias ssh does not know, and an https host that only shares its name.
    expect(swept(alias, { provider: 'auto', gh: gh() }).rows).toEqual([3, 3])
    const web = { a: 'acme/app', b: 'https://github-work/acme/app.git' }
    expect(swept(web, { provider: 'auto', gh: gh(), ssh }).rows).toEqual([3, 3])
  })

  test('the whole path and the port count, though the slugs are the same', () => {
    const groups = swept({
      a: 'https://git.corp/team-one/web/app.git',
      b: 'https://git.corp/team-two/web/app.git',
    })
    expect(groups.result.repos.map((r) => r.repo?.slug)).toEqual([
      'git.corp/web/app',
      'git.corp/web/app',
    ])
    expect(groups.duplicates).toEqual([])
    expect(groups.rows).toEqual([3, 3])
    const ports = swept({
      a: 'https://git.corp:8443/web/app.git',
      b: 'https://git.corp:9443/web/app.git',
    })
    expect(ports.duplicates).toEqual([])
    expect(ports.rows).toEqual([3, 3])
  })

  test('case is ignored only on a GitHub or GitLab host', () => {
    const [upper, lower] = ['Acme/App', 'acme/app']
    const same = (host: string): boolean =>
      repositoryAddress(`https://${host}/${upper}.git`) ===
      repositoryAddress(`git@${host}:${lower}.git`)
    expect(['github.com', 'gitlab.com', 'gitlab.corp', 'git.corp'].map(same)).toEqual([
      true,
      true,
      true,
      false,
    ])
    // github.com by its SSH-over-443 name, and a scheme's own port.
    expect(repositoryAddress('ssh://git@ssh.github.com:443/acme/app.git')).toBe(
      'github.com/acme/app',
    )
    expect(repositoryAddress('https://git.corp:443/a/b')).toBe('git.corp/a/b')
    expect(repositoryAddress('/srv/git/a/b.git')).toBeNull()
  })

  test('a remote with no canonical name is keyed by its address', () => {
    // `canonical` and `address` are optional: a host may build one without them.
    const remote: RemoteInfo = {
      name: 'origin',
      judged: true,
      defaultBranch: 'main',
      slug: 'acme/app',
      provider: null,
    }
    expect(addressOf(remote)).toBeNull()
    expect(addressOf({ ...remote, address: 'github.com/acme/app' })).toBe('github.com/acme/app')
    expect(addressOf({ ...remote, canonical: 'Acme/New' })).toBe('github.com/acme/new')
  })

  test('mayBeSameRepository is careful only where the names match', () => {
    const none = () => null
    const name = (url: string) => nameFromUrl(url, '/srv/checkout')
    const github = name('https://github.com/acme/app.git')
    const may = (url: string, resolveAlias: (alias: string) => string | null = none): boolean =>
      mayBeSameRepository(github, name(url), resolveAlias)
    expect(may('git@github.com:Acme/App.git')).toBe(true)
    expect(may('git@work:acme/app.git')).toBe(true)
    expect(may('git@github.com-work:acme/app.git')).toBe(true)
    expect(may('git@work:acme/app.git', () => 'gitlab.com')).toBe(false)
    expect(may('git@work:acme/other.git', () => 'github.com')).toBe(false)
    expect(may('git@codeberg.org:acme/app.git')).toBe(false)
    expect(may('/srv/git/acme/app.git')).toBe(false)
    expect(mayBeSameRepository(github, nameFromCanonical('acme/app'), none)).toBe(true)
    // One server's SSH port and path prefix differ from its web ones.
    expect(
      mayBeSameRepository(
        name('ssh://git@git.corp:7999/proj/app.git'),
        name('https://git.corp/scm/proj/app.git'),
        none,
      ),
    ).toBe(true)
  })

  test('mayDeleteFrom also matches a self-hosted server with an SSH and a web host name', () => {
    const may = (push: string, fetch: string): boolean =>
      mayDeleteFrom(nameFromUrl(push, '/srv'), nameFromUrl(fetch, '/srv'), () => null)
    const ssh = 'ssh://git@ssh.corp.example/acme/app.git'
    const web = 'https://git.corp.example/acme/app'
    expect(may(ssh, web)).toBe(true)
    expect(may(web, ssh)).toBe(true)
    expect(may(ssh, 'https://git.corp.example/scm/acme/app')).toBe(false)
    expect(may('https://other.example/acme/app', web)).toBe(false)
    expect(may(ssh, 'https://github.com/acme/app')).toBe(false)
    expect(may('git@codeberg.org:acme/app.git', web)).toBe(false)
  })
})

describe('a later checkout with nothing left to judge', () => {
  test('does not need the --against remote it never fetched', () => {
    const both = { origin: 'acme/app', upstream: 'up/app' }
    const fx = checkouts({ a: both, b: both })
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      only: ['remote'],
      remotes: [''],
      against: 'upstream',
      provider: 'none',
    })
    const b = byRoot(swept, fx.roots['b']!)
    expect(b?.error).toBeNull()
    expect(b?.rows).toEqual([])
    expect(fx.fetches.get(fx.roots['b']!)).toBeUndefined()
    expect(remoteRows(byRoot(swept, fx.roots['a']!))).toHaveLength(3)
  })

  test('with local rows, reads every remote it would alone, and gives the same verdict', () => {
    const both = { origin: 'acme/app', upstream: 'up/app' }
    const fx = checkouts({ a: both, b: both })
    const path = featureWorktree(fx.roots['b']!)
    const opts: SweepOptions = { cwd: fx.parent, git: fx.git, remotes: ['*'], provider: 'none' }
    const worktree = (result: { repos: RepoSweep[] }) =>
      byRoot(result, fx.roots['b']!)?.rows.find((r) => r.name === path)
    const alone = worktree(sweep([fx.roots['b']!], opts))
    const together = sweep([fx.parent], opts)
    expect(alone?.verdict).toBe('delete')
    expect(alone?.evidence).toMatchObject({
      recoverableFrom: ['origin/feature', 'upstream/feature'],
    })
    expect(worktree(together)).toEqual(alone)
    const b = byRoot(together, fx.roots['b']!)
    expect([...(b?.repo?.fetchedRemotes ?? [])].sort()).toEqual(['origin', 'upstream'])
    expect(remoteRows(b)).toEqual([])
    // The re-check reads the same remotes, so the row has not changed.
    const row = `worktree:${path}`
    const shown = check(plan(together), { select: [row] }, { cwd: fx.parent, git: fx.git })
    expect(shown.dropped).toEqual([])
    // Deleting one copy through the other checkout leaves the second; deleting both does not.
    const deleting = (...ids: string[]) =>
      check(
        plan(together),
        {
          select: [row, ...ids],
          allow: ids.map((id) => ({ risk: 'abandon-unmerged' as const, row: id })),
        },
        { cwd: fx.parent, git: fx.git },
      ).dropped.map((d) => [d.row, d.reason])
    expect(deleting('remote:origin/feature')).toEqual([])
    expect(deleting('remote:origin/feature', 'remote:upstream/feature')).toEqual([
      [row, 'not-allowed'],
    ])
  })
})

describe('an --offline sweep', () => {
  test('judges each checkout on its own refs, and still lists duplicates', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' })
    const a = fx.roots['a']!
    for (const ref of sh(a, ['for-each-ref', '--format=%(refname)', 'refs/remotes/']).split('\n')) {
      sh(a, ['update-ref', '--no-deref', '-d', ref])
    }
    const swept = sweep([fx.parent], {
      cwd: fx.parent,
      git: fx.git,
      remotes: [''],
      offline: true,
      provider: 'none',
    })
    expect(remoteRows(byRoot(swept, a))).toEqual([])
    const b = byRoot(swept, fx.roots['b']!)
    expect(remoteRows(b)).toHaveLength(3)
    expect(b?.notes.filter((n) => n.includes('are judged in'))).toEqual([])
    expect(swept.duplicates).toHaveLength(1)
  })

  test('clean deletes a branch both checkouts list once, a renamed repository included', () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const runners = {
      git: fx.git,
      gh: cannedGh([], { renamed: { 'acme/old-name': 'acme/new-name' } }),
    }
    const p = plan(sweep([fx.parent], { cwd: fx.parent, remotes: [''], offline: true, ...runners }))
    const shown = check(p, {}, { cwd: fx.parent, ...runners })
    expect(shown.steps.filter((s) => s.action === 'delete-remote').map((s) => s.repo)).toEqual([
      fx.roots['a'],
    ])
    expect(shown.dropped.filter((d) => d.reason === 'duplicate').map((d) => d.repo)).toEqual([
      fx.roots['b'],
    ])
  })
})

describe('a worktree only a remote branch covers, deleted through another remote', () => {
  const renamed = { 'acme/old-name': 'acme/new-name' }

  /** Deletes `remote` with `path`'s worktree, and answers why the worktree was dropped, if it was. */
  function dropOf(p: Plan, path: string, remote: string, opts: CheckOptions): string | null {
    const shown = check(
      p,
      { select: [`worktree:${path}`, remote], allow: [{ risk: 'abandon-unmerged', row: remote }] },
      opts,
    )
    expect(shown.steps.map((s) => s.row)).toContain(remote)
    const dropped = shown.dropped.find((d) => d.row === `worktree:${path}`)
    expect(shown.steps.some((s) => s.row === `worktree:${path}`)).toBe(dropped === undefined)
    return dropped === undefined ? null : `${dropped.reason}: ${dropped.detail}`
  }

  test('two checkouts with one URL: the worktree stays unless abandon-unmerged is allowed', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' })
    const path = featureWorktree(fx.roots['b']!)
    const opts = { cwd: fx.parent, git: fx.git }
    const swept = sweep([fx.parent], { ...opts, remotes: [''], provider: 'none' })
    const p = plan(swept)
    expect(p.repos.every((r) => r.canonical === undefined)).toBe(true)
    expect(dropOf(p, path, 'remote:origin/feature', opts)).toBe(
      `not-allowed: needs abandon-unmerged: this run also deletes origin/feature (from ${fx.roots['a']}), the only remote copies of its HEAD`,
    )
    const allowed = check(
      p,
      { select: [`worktree:${path}`, 'remote:origin/feature'], allow: ['abandon-unmerged'] },
      opts,
    )
    expect(allowed.dropped).toEqual([])
  })

  test('the old and new names of a renamed repository, by the name the plan carries', () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const path = featureWorktree(fx.roots['b']!)
    const opts = { cwd: fx.parent, git: fx.git, gh: cannedGh([], { renamed }) }
    const p = plan(sweep([fx.parent], { ...opts, remotes: [''] }))
    expect(p.repos.map((r) => r.canonical)).toEqual([
      { origin: 'acme/new-name' },
      { origin: 'acme/new-name' },
    ])
    const read = parsePlan(JSON.stringify(p), 'test')
    expect(dropOf(read, path, 'remote:origin/feature', opts)).toContain('needs abandon-unmerged')
    // A plan from before the field still loads, and goes by the URLs.
    const repos = p.repos.map((repo) => ({ ...repo, canonical: undefined }))
    const old = parsePlan(JSON.stringify({ ...p, repos }), 'old')
    expect(dropOf(old, path, 'remote:origin/feature', opts)).toBeNull()
  })

  test('two remotes of one checkout that name one repository', () => {
    const fx = checkouts({ a: { origin: 'acme/old-name', renamed: 'acme/new-name' } })
    const path = featureWorktree(fx.roots['a']!)
    const opts = { cwd: fx.parent, git: fx.git, gh: cannedGh([], { renamed }) }
    const every = plan(sweep([fx.roots['a']!], { ...opts, remotes: ['*'] }))
    expect(dropOf(every, path, 'remote:origin/feature', opts)).toContain(
      'also deletes origin/feature, renamed/feature, the only',
    )
    // Fetched only to judge against, and never judged itself.
    const against = plan(sweep([fx.roots['a']!], { ...opts, remotes: [''], against: 'renamed' }))
    expect(against.repos[0]?.remotes).toEqual(['origin'])
    expect(dropOf(against, path, 'remote:origin/feature', opts)).toContain('needs abandon-unmerged')
  })

  test('separate clones of one local path, which no name matches', () => {
    const fx = checkouts({ a: 'acme/app', b: 'acme/app' })
    const [a, b] = [fx.roots['a']!, fx.roots['b']!]
    // Each row needs its own id to be picked by, and the second spells the path another way.
    sh(a, ['remote', 'rename', 'origin', 'first'])
    sh(b, ['remote', 'set-url', 'origin', `file://${fx.bare}/`])
    const path = featureWorktree(b)
    const opts = { cwd: fx.parent }
    const swept = sweep([fx.parent], { ...opts, remotes: [''], provider: 'none' })
    expect(swept.duplicates).toEqual([])
    expect(swept.repos.map((r) => remoteRows(r).length)).toEqual([3, 3])
    const p = plan(swept)
    expect(dropOf(p, path, 'remote:first/feature', opts)).toContain(`(from ${a})`)
    // Spared through this checkout, the branch stays, and so does the cover.
    const spared = check(
      p,
      {
        select: [`worktree:${path}`, 'remote:first/feature'],
        spare: ['remote:origin/feature'],
        allow: [{ risk: 'abandon-unmerged', row: 'remote:first/feature' }],
      },
      opts,
    )
    expect(spared.dropped.map((d) => [d.row, d.reason])).toEqual([
      ['remote:first/feature', 'spared'],
    ])
  })

  test('a branch of the same name in another repository is not its cover', () => {
    const fx = checkouts({ a: 'acme/other', b: 'acme/app' })
    const path = featureWorktree(fx.roots['b']!)
    sh(fx.roots['a']!, ['remote', 'rename', 'origin', 'first'])
    const git: CommandRunner = {
      run: (argv, opts) =>
        getUrlOf(argv) === 'first'
          ? { exitCode: 0, stdout: 'https://github.com/acme/other.git\n', stderr: '' }
          : fx.git.run(argv, opts),
    }
    const opts = { cwd: fx.parent, git }
    const p = plan(sweep([fx.parent], { ...opts, remotes: [''], provider: 'none' }))
    expect(dropOf(p, path, 'remote:first/feature', opts)).toBeNull()
  })

  test.each([
    ['one of two push URLs', 'acme/mirror', ['acme/mirror', 'acme/app'], 'acme/app'],
    [
      'the SSH host name of a self-hosted server',
      'ssh://git@ssh.corp.example/acme/app',
      ['ssh://git@ssh.corp.example/acme/app'],
      'https://git.corp.example/acme/app',
    ],
  ])('a delete that reaches it through %s', (_, fetchUrl, pushUrls, covering) => {
    const fx = checkouts({ a: fetchUrl, b: covering })
    const [a, b] = [fx.roots['a']!, fx.roots['b']!]
    sh(a, ['remote', 'rename', 'origin', 'first'])
    const path = featureWorktree(b)
    const opts = {
      cwd: fx.parent,
      git: withUrls(fx.git, a, 'first', fetchUrl, pushUrls),
      ssh: sshConfig({}),
    }
    const p = plan(sweep([fx.parent], { ...opts, remotes: [''], provider: 'none' }))
    expect(dropOf(p, path, 'remote:first/feature', opts)).toContain(`(from ${a})`)
  })
})

describe('a remote whose push URL is another repository', () => {
  test('its deletes repeat none of the canonical repository, and none repeats them', () => {
    const fx = checkouts({ a: 'acme/new-name', b: 'acme/old-name' })
    const runners = {
      git: withUrls(fx.git, fx.roots['a']!, 'origin', 'acme/new-name', ['me/fork']),
      gh: cannedGh([], { renamed: { 'acme/old-name': 'acme/new-name' } }),
    }
    // Offline, each checkout lists its own rows, so both plan the delete.
    const p = plan(sweep([fx.parent], { cwd: fx.parent, remotes: [''], offline: true, ...runners }))
    const shown = check(p, {}, { cwd: fx.parent, ...runners })
    expect(shown.steps.filter((s) => s.action === 'delete-remote').map((s) => s.repo)).toEqual([
      fx.roots['a'],
      fx.roots['b'],
    ])
    expect(shown.dropped.filter((d) => d.reason === 'duplicate')).toEqual([])
  })
})
