/**
 * Two checkouts of one repository in one sweep: under the same name, or under
 * the old and new names of a renamed one. They are listed as duplicates, and
 * the repository's remote branches are judged in the first checkout only.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { captureContext } from '@osdlc/cli-tool'

import { cannedGh, commitFile, getUrlOf, sh } from './helpers.ts'
import { check, run } from '../src/clean.ts'
import { main } from '../src/cli.ts'
import { plan } from '../src/plan.ts'
import { renderText } from '../src/render.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import type { RepoSweep } from '../src/types.ts'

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
  /** Real git, except that `remote get-url <name>` reports each remote's GitHub URL. */
  git: CommandRunner
  /** How many fetches ran, by checkout root. */
  fetches: Map<string, number>
}

/**
 * One bare repository holding `main`, `merged` (merged into `main`) and
 * `feature` (not merged), cloned once per entry of `slugs`. Each clone's
 * `origin` reports the GitHub repository its entry names; an entry that maps
 * remote names to repositories adds the others as remotes of the same bare
 * repository. A clone named in `failFetch` cannot fetch.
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
      urls.set(`${root}\0${remote}`, `https://github.com/${slug}.git\n`)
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
    // checkout that lists PRs, none added for the name. The listings are
    // `api graphql` calls of their own.
    const asked = gh.calls
      .filter((c) => c[0] === 'api' && c[1] !== 'graphql')
      .map((c) => c.find((a) => a.startsWith('repos/')))
    expect(asked.sort()).toEqual([
      'repos/acme/new-name',
      'repos/acme/old-name',
      'repos/acme/old-name',
    ])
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
    expect(gh.calls).toEqual([])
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
