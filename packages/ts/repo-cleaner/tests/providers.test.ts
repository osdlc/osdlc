/**
 * Pull request providers: GitLab's merge requests mapped to the shape
 * classification reads, the provider chosen by the remote's host, and a
 * sweep that classifies on a canned merged MR.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import { Gh } from '@osdlc/typed-gh'
import { makeOriginAndCheckout } from '@osdlc/typed-git/testing'

import {
  cannedGh,
  cannedGlab,
  git,
  interposedRunner,
  isGetUrlOrigin,
  type CannedPr,
} from './helpers.ts'
import { main } from '../src/cli.ts'
import { parsePlan } from '../src/plan.ts'
import { lookupPrs } from '../src/prs.ts'
import {
  CALL_TIMEOUT_MS,
  chooseProvider,
  forgeTarget,
  ghClient,
  githubProvider,
  OPEN_PR_LIMIT,
  gitlabProvider,
  PROBE_TIMEOUT_MS,
  providers,
  type PrProvider,
  type ProviderStatus,
} from '../src/providers/index.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import { type BranchRow, type RepoInfo, type SweepProgress } from '../src/types.ts'

const HOOK_TIMEOUT_MS = 60_000

const GITLAB: ProviderStatus = {
  name: 'gitlab',
  tool: 'glab',
  noun: 'merge request',
  listing: 'glab api',
  available: true,
  authenticated: true,
  host: 'gitlab.example.com',
  project: 'group/sub/proj',
}

const GITHUB: ProviderStatus = {
  name: 'github',
  tool: 'gh',
  noun: 'PR',
  listing: 'gh api',
  available: true,
  authenticated: true,
  host: 'github.example.com',
  project: 'fork-owner/proj',
}

/** `n` merged PRs, newest first, on branches `b0`, `b1`, ... */
function merged(n: number, from = 0): CannedPr[] {
  return Array.from({ length: n }, (_, i) => ({
    number: 10_000 - from - i,
    state: 'MERGED' as const,
    headRefName: `b${from + i}`,
    headRefOid: 's',
  }))
}

function repoWith(provider: ProviderStatus | null): RepoInfo {
  return {
    root: '/srv/proj',
    slug: null,
    mainBranch: 'main',
    remote: 'origin',
    currentBranch: 'main',
    provider,
    remotes: [],
    against: null,
    fetchedRemotes: [],
    allRemotes: ['origin'],
  }
}

describe('forgeTarget', () => {
  test.each([
    ['git@gitlab.com:group/sub/proj.git', 'gitlab.com', 'group/sub/proj'],
    ['gitlab.example.com:group/sub/proj.git', 'gitlab.example.com', 'group/sub/proj'],
    ['ssh://git@GitLab.Example.com:2222/a/b/c.git', 'gitlab.example.com', 'a/b/c'],
    ['https://gitlab.example.com/a/b.git/', 'gitlab.example.com', 'a/b'],
    ['https://user@github.com/o/r', 'github.com', 'o/r'],
    // SSH over port 443, under the forge's other name.
    ['ssh://git@ssh.github.com:443/o/r.git', 'github.com', 'o/r'],
    ['git@SSH.github.com:o/r.git', 'github.com', 'o/r'],
    ['ssh://git@altssh.gitlab.com:443/group/sub/proj.git', 'gitlab.com', 'group/sub/proj'],
  ])('%s is %s project %s', (url, host, project) => {
    expect(forgeTarget(url)).toEqual({ host, project })
  })

  test('a local path or file URL names no forge', () => {
    expect(forgeTarget('/srv/git/a/b.git')).toEqual({ host: null, project: null })
    expect(forgeTarget('file:///srv/git/a/b.git')).toEqual({ host: null, project: null })
    expect(forgeTarget(null)).toEqual({ host: null, project: null })
    expect(forgeTarget('C:/work/a/b')).toEqual({ host: null, project: null })
    expect(forgeTarget('./a/b:c')).toEqual({ host: null, project: null })
  })
})

describe('chooseProvider', () => {
  const at = (host: string | null) => ({ host, project: 'o/r' })

  test('auto picks GitLab for a host with gitlab in its name', () => {
    expect(chooseProvider('auto', at('gitlab.com'))).toBe('gitlab')
    expect(chooseProvider('auto', at('gitlab.corp.example'))).toBe('gitlab')
  })

  test('auto falls back to GitHub, as before providers existed', () => {
    expect(chooseProvider('auto', at('github.com'))).toBe('github')
    expect(chooseProvider('auto', at('git.example.com'))).toBe('github')
  })

  test('auto asks no provider for a remote that names no host, which can have no PRs', () => {
    expect(chooseProvider('auto', at(null))).toBeNull()
    expect(chooseProvider('github', at(null))).toBe('github')
  })

  test('an explicit choice wins over the host', () => {
    expect(chooseProvider('gitlab', at('git.example.com'))).toBe('gitlab')
    expect(chooseProvider('github', at('gitlab.com'))).toBe('github')
    expect(chooseProvider('none', at('gitlab.com'))).toBeNull()
  })
})

describe('the GitLab provider', () => {
  test('maps merge requests to PRs and drops a fork', () => {
    const glab = cannedGlab([
      { iid: 4, state: 'merged', source_branch: 'feat/a', sha: 'aaa', author: { username: 'ann' } },
      { iid: 5, state: 'opened', source_branch: 'feat/b', sha: 'bbb', target_branch: 'dev' },
      { iid: 6, state: 'merged', source_branch: 'feat/c', sha: 'ccc', source_project_id: 99 },
    ])
    const prs = lookupPrs(repoWith(GITLAB), gitlabProvider(glab)).prs
    expect([...prs.keys()].sort()).toEqual(['feat/a', 'feat/b'])
    expect(prs.get('feat/a')).toEqual({
      number: 4,
      state: 'MERGED',
      mergedAt: '2020-01-02T00:00:00Z',
      headRef: 'feat/a',
      headOid: 'aaa',
      baseRef: 'main',
      title: 'MR 4',
      url: 'https://gitlab.example.invalid/-/merge_requests/4',
      author: 'ann',
      repository: 'gitlab.example.com/group/sub/proj',
    })
    expect(prs.get('feat/b')).toMatchObject({ state: 'OPEN', baseRef: 'dev', author: null })
  })

  test('asks the host and the full project path the remote names', () => {
    const glab = cannedGlab([])
    lookupPrs(repoWith(GITLAB), gitlabProvider(glab))
    const api = glab.calls.find((argv) => argv[3]?.includes('state=all'))!
    expect(api.slice(0, 3)).toEqual(['api', '--hostname', 'gitlab.example.com'])
    expect(api[3]).toMatch(/^projects\/group%2Fsub%2Fproj\/merge_requests\?/)
    expect(api[3]).toContain('state=all')
  })

  test('open outranks merged outranks closed; a tie goes to the higher number', () => {
    const glab = cannedGlab([
      { iid: 1, state: 'merged', source_branch: 'x', sha: 'a' },
      { iid: 2, state: 'opened', source_branch: 'x', sha: 'b' },
      { iid: 3, state: 'closed', source_branch: 'x', sha: 'c' },
      { iid: 4, state: 'closed', source_branch: 'y', sha: 'd' },
      { iid: 7, state: 'closed', source_branch: 'y', sha: 'e' },
      { iid: 8, state: 'locked', source_branch: 'z', sha: 'f' },
    ])
    const prs = lookupPrs(repoWith(GITLAB), gitlabProvider(glab)).prs
    expect(prs.get('x')?.number).toBe(2)
    expect(prs.get('y')?.number).toBe(7)
    expect(prs.get('z')?.state).toBe('OPEN')
  })

  test('reads later pages, up to 300 merge requests', () => {
    const many = Array.from({ length: 350 }, (_, i) => ({
      iid: i + 1,
      state: 'closed' as const,
      source_branch: `b${i}`,
      sha: 's',
    }))
    const glab = cannedGlab(many)
    const looked = lookupPrs(repoWith(GITLAB), gitlabProvider(glab))
    expect(looked.prs.size).toBe(300)
    // One page of open MRs (none), then three of every state.
    expect(glab.calls.filter((argv) => argv[0] === 'api')).toHaveLength(4)
    // Open MRs were all read, so a closed one past the cap is not a gap in the gate.
    expect(looked.incomplete).toBeNull()
  })

  test('an open MR past the newest 300 is found, and a cap of open MRs is incomplete', () => {
    const closed = Array.from({ length: 400 }, (_, i) => ({
      iid: i + 2,
      state: 'closed' as const,
      source_branch: `b${i}`,
      sha: 's',
    }))
    const old = { iid: 1, state: 'opened' as const, source_branch: 'old', sha: 'o' }
    const glab = cannedGlab([...closed, old])
    const looked = lookupPrs(repoWith(GITLAB), gitlabProvider(glab))
    expect(looked.prs.get('old')?.state).toBe('OPEN')
    expect(looked.incomplete).toBeNull()

    const flooded = Array.from({ length: OPEN_PR_LIMIT }, (_, i) => ({
      iid: i + 1,
      state: 'opened' as const,
      source_branch: `o${i}`,
      sha: 's',
    }))
    const capped = lookupPrs(repoWith(GITLAB), gitlabProvider(cannedGlab(flooded)))
    expect(capped.incomplete).toContain(`${OPEN_PR_LIMIT} or more open merge requests`)
  })

  test('a branch is sent as the exact source branch, and other heads are dropped', () => {
    const glab = cannedGlab([
      { iid: 1, state: 'merged', source_branch: 'feat', sha: 'a' },
      { iid: 2, state: 'merged', source_branch: 'feat-2', sha: 'b' },
    ])
    const prs = lookupPrs(repoWith(GITLAB), gitlabProvider(glab), 'feat').prs
    expect([...prs.keys()]).toEqual(['feat'])
    expect(glab.calls.find((argv) => argv[0] === 'api')?.[3]).toMatch(/[?&]source_branch=feat(&|$)/)
  })

  test('GitHub is asked for an exact head, and other heads are dropped', () => {
    const canned = cannedGh([
      { number: 1, state: 'MERGED', headRefName: 'feat', headRefOid: 'a' },
      { number: 2, state: 'MERGED', headRefName: 'feat-2', headRefOid: 'b' },
    ])
    const gh = new Gh('/srv/proj', { runner: canned })
    const prs = lookupPrs(repoWith(GITHUB), githubProvider(gh), 'feat').prs
    expect([...prs.keys()]).toEqual(['feat'])
    expect(canned.listings.map((l) => l.head)).toEqual(['feat'])
    // The repository's own list, not a search, which matches a head by prefix.
    expect(canned.calls.some((argv) => argv.join(' ').includes('PullRequestSearch'))).toBe(false)
  })

  test('GitHub is asked for the swept remote by host and project, not the one gh prefers', () => {
    const canned = cannedGh([])
    const client = new Gh('/srv/proj', { runner: canned })
    lookupPrs(repoWith(GITHUB), githubProvider(client))
    expect(canned.listings).toHaveLength(2)
    for (const list of canned.listings) {
      expect(list).toMatchObject({ repo: 'fork-owner/proj', host: 'github.example.com' })
    }
  })

  test("GitHub's canonical name follows a rename, on the host gh asked", () => {
    const target = { host: 'github.com', project: 'acme/old-name' }
    const canned = cannedGh([], { renamed: { 'acme/old-name': 'acme/new-name' } })
    const github = githubProvider(new Gh('/srv/proj', { runner: canned }))
    expect(github.canonicalName?.('/srv/proj', target)).toEqual({
      host: 'github.com',
      project: 'acme/new-name',
    })
    // The fork probe reads the same answer: one call for both.
    lookupPrs(repoWith({ ...GITHUB, ...target }), github)
    expect(canned.calls.filter((argv) => argv[0] === 'api' && argv[1] !== 'graphql')).toHaveLength(
      1,
    )
    expect(github.canonicalName?.('/srv/proj', { ...target, project: null })).toBeNull()
    // An SSH alias gh holds no credentials for is asked of gh's own host.
    const alias = cannedGh([], { signedInHosts: ['github.com'] })
    const aliased = githubProvider(new Gh('/srv/proj', { runner: alias }))
    expect(aliased.canonicalName?.('/srv/proj', { ...target, host: 'github-work' })).toEqual({
      host: 'github.com',
      project: 'acme/old-name',
    })
    const failing = githubProvider(
      new Gh('/srv/proj', { runner: cannedGh([], { apiFails: true }) }),
    )
    expect(failing.canonicalName?.('/srv/proj', target)).toBeNull()
  })

  test('a repository with no project in its URL is listed as gh would, from the clone', () => {
    const canned = cannedGh([])
    lookupPrs(
      repoWith({ ...GITHUB, host: null, project: null }),
      githubProvider(new Gh('/srv/proj', { runner: canned })),
    )
    // gh says which repository the checkout is a clone of, and on which host.
    expect(canned.calls[0]?.slice(0, 2)).toEqual(['repo', 'view'])
    expect(canned.listings[0]).toMatchObject({ repo: 'o/r', host: 'github.com' })
  })

  test('an old open PR is found past 300 newer ones, and the open listing is whole', () => {
    const old: CannedPr = { number: 1, state: 'OPEN', headRefName: 'old', headRefOid: 'o' }
    const canned = cannedGh([...merged(400), old])
    const looked = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: canned })),
    )
    expect(looked.prs.get('old')?.state).toBe('OPEN')
    expect(looked.incomplete).toBeNull()
  })

  test('a full open listing is incomplete, so an unseen open PR cannot be ruled out', () => {
    const open = Array.from({ length: OPEN_PR_LIMIT + 1 }, (_, i) => ({
      number: i + 1,
      state: 'OPEN' as const,
      headRefName: `o${i}`,
      headRefOid: 's',
    }))
    const looked = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: cannedGh(open) })),
    )
    expect(looked.error).toBeNull()
    expect(looked.incomplete).toContain(`more than ${OPEN_PR_LIMIT} open PRs`)
  })

  test("a fork's PRs are read from its parent, by head repository owner", () => {
    const canned = cannedGh([], {
      fork: 'upstream-owner/proj',
      byRepo: {
        'fork-owner/proj': [],
        'upstream-owner/proj': [
          {
            number: 5,
            state: 'OPEN',
            headRefName: 'mine',
            headRefOid: 'a',
            isCrossRepository: true,
            headRepositoryOwner: { login: 'Fork-Owner' },
          },
          {
            number: 6,
            state: 'OPEN',
            headRefName: 'theirs',
            headRefOid: 'b',
            isCrossRepository: true,
            headRepositoryOwner: { login: 'someone-else' },
          },
          { number: 7, state: 'MERGED', headRefName: 'upstream-own', headRefOid: 'c' },
        ],
      },
    })
    const looked = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: canned })),
    )
    expect(looked.incomplete).toBeNull()
    expect([...looked.prs.keys()]).toEqual(['mine'])
    const at = canned.calls.findIndex((argv) => argv[0] === 'api' && argv[1] !== 'graphql')
    expect(canned.calls[at]).toContain('repos/fork-owner/proj')
    // The fork lookup names its host, as `GH_HOST`.
    expect(canned.hosts[at]).toBe('github.example.com')
    const parent = canned.calls.filter((argv) => argv.includes('owner=upstream-owner'))
    expect(parent.some((argv) => argv.join(' ').includes('headRepositoryOwner'))).toBe(true)
  })

  test("a fork whose parent's listing fails is incomplete, with the reason", () => {
    const canned = cannedGh([], { fork: 'upstream-owner/proj' })
    const failing: CommandRunner = {
      run: (argv, o) =>
        argv[1] === 'graphql' && argv.includes('owner=upstream-owner')
          ? { exitCode: 1, stdout: '', stderr: 'HTTP 404: Not Found' }
          : canned.run(argv, o),
    }
    const looked = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: failing })),
    )
    expect(looked.error).toBeNull()
    expect(looked.incomplete).toContain(
      'fork of upstream-owner/proj, whose PRs could not be listed',
    )
  })

  test('a host gh holds no credentials for, such as an SSH alias, is left to gh', () => {
    const canned = cannedGh([], { signedInHosts: ['github.com'] })
    const gh = new Gh('/srv/proj', { runner: canned })
    lookupPrs(repoWith({ ...GITHUB, host: 'github-work' }), githubProvider(gh))
    expect(canned.listings[0]).toMatchObject({ repo: 'fork-owner/proj', host: undefined })
  })

  test('a fork probe that fails marks the listing incomplete, and is asked once per repository', () => {
    const canned = cannedGh([], { apiFails: true })
    const provider = githubProvider(new Gh('/srv/proj', { runner: canned }))
    const first = lookupPrs(repoWith(GITHUB), provider)
    lookupPrs(repoWith(GITHUB), provider, 'feat')
    expect(first.incomplete).toContain('whether the repository is a fork could not be read')
    expect(canned.calls.filter((argv) => argv[0] === 'api' && argv[1] !== 'graphql')).toHaveLength(
      1,
    )
  })

  test('a fork with no parent name is still a fork', () => {
    const canned = cannedGh([], { forkWithoutParent: true })
    const looked = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: canned })),
    )
    expect(looked.incomplete).toContain('fork of its parent')
  })

  test('a branch with more than 300 PRs is incomplete, on both providers', () => {
    const many = (n: number): CannedPr[] =>
      Array.from({ length: n }, (_, i) => ({
        number: i + 1,
        state: 'CLOSED' as const,
        headRefName: 'busy',
        headRefOid: 's',
      }))
    const gh = lookupPrs(
      repoWith(GITHUB),
      githubProvider(new Gh('/srv/proj', { runner: cannedGh(many(301)) })),
      'busy',
    )
    expect(gh.incomplete).toContain('more than 300 PRs have the head busy')
    const mrs = Array.from({ length: 300 }, (_, i) => ({
      iid: i + 1,
      state: 'closed' as const,
      source_branch: 'busy',
      sha: 's',
    }))
    const gl = lookupPrs(repoWith(GITLAB), gitlabProvider(cannedGlab(mrs)), 'busy')
    expect(gl.incomplete).toContain('more than 300 merge requests have the source branch busy')
  })

  test('a failed listing says why, whether the provider answers null or throws', () => {
    const failing = {
      run: () => ({ exitCode: 1, stdout: '', stderr: '401 Unauthorized' }),
    }
    expect(lookupPrs(repoWith(GITLAB), gitlabProvider(failing))).toEqual({
      prs: new Map(),
      incomplete: null,
      error: '401 Unauthorized',
    })
    const silent: PrProvider = { ...gitlabProvider(failing), listPrs: () => null }
    expect(lookupPrs(repoWith(GITLAB), silent).error).toBe('the provider gave no reason')
    expect(lookupPrs(repoWith({ ...GITLAB, project: null }), gitlabProvider(failing)).error).toBe(
      'the remote URL names no GitLab project',
    )
    const notAList = { run: () => ({ exitCode: 0, stdout: '{"not":"a list"}', stderr: '' }) }
    expect(lookupPrs(repoWith(GITLAB), gitlabProvider(notAList)).error).toBe(
      'page 1 is not a merge request list',
    )
    const mute = { run: () => ({ exitCode: 2, stdout: '', stderr: '' }) }
    expect(lookupPrs(repoWith(GITLAB), gitlabProvider(mute)).error).toBe('glab exited 2')
    const throwing: PrProvider = {
      ...gitlabProvider(failing),
      listPrs: () => {
        throw new Error(
          'GitHub has no such pull request, issue or repository, or you cannot see it.',
        )
      },
    }
    expect(lookupPrs(repoWith(GITLAB), throwing)).toEqual({
      prs: new Map(),
      incomplete: null,
      error: 'GitHub has no such pull request, issue or repository, or you cannot see it.',
    })
    const unasked = lookupPrs(repoWith({ ...GITLAB, authenticated: false }), throwing)
    expect(unasked.error).toBeNull()
    // A failure spanning several lines of output reads as one line in a note.
    const verbose = { run: () => ({ exitCode: 1, stdout: '', stderr: 'boom\n  and more\n' }) }
    expect(lookupPrs(repoWith(GITLAB), gitlabProvider(verbose)).error).toBe('boom and more')
  })

  test("a provider's own bug is not a failed listing: it is thrown", () => {
    const buggy: PrProvider = {
      ...gitlabProvider(cannedGlab([])),
      listPrs: () => {
        throw new TypeError("Cannot read properties of undefined (reading 'iid')")
      },
    }
    expect(() => lookupPrs(repoWith(GITLAB), buggy)).toThrow(TypeError)
  })

  test('a page whose output was cut short is no evidence', () => {
    const page = JSON.stringify([
      {
        iid: 1,
        state: 'merged',
        source_branch: 'feat',
        sha: 'a',
        target_branch: 'main',
        source_project_id: 1,
        target_project_id: 1,
      },
    ])
    const cut = { run: () => ({ exitCode: 0, stdout: page, stderr: '', outputIncomplete: true }) }
    expect(lookupPrs(repoWith(GITLAB), gitlabProvider(cut))).toEqual({
      prs: new Map(),
      incomplete: null,
      error: 'page 1 was cut short',
    })
  })

  test('a merge request with a mistyped field is skipped', () => {
    const page = JSON.stringify([
      {
        iid: 1,
        state: 'merged',
        source_branch: 'feat',
        sha: 'a',
        merged_at: 7,
        target_branch: 'main',
        source_project_id: 1,
        target_project_id: 1,
      },
      {
        iid: 2,
        state: 'merged',
        source_branch: 'ok',
        sha: 'b',
        target_branch: 'main',
        source_project_id: 1,
        target_project_id: 1,
      },
    ])
    const glab = { run: () => ({ exitCode: 0, stdout: page, stderr: '' }) }
    expect([...lookupPrs(repoWith(GITLAB), gitlabProvider(glab)).prs.keys()]).toEqual(['ok'])
  })

  test('the provider is not asked when unauthenticated, absent or a different one', () => {
    const glab = cannedGlab([{ iid: 1, state: 'merged', source_branch: 'x', sha: 'a' }])
    const provider = gitlabProvider(glab)
    expect(lookupPrs(repoWith({ ...GITLAB, authenticated: false }), provider).prs.size).toBe(0)
    expect(lookupPrs(repoWith(null), provider).prs.size).toBe(0)
    expect(lookupPrs(repoWith({ ...GITLAB, name: 'github', tool: 'gh' }), provider).prs.size).toBe(
      0,
    )
    expect(glab.calls.filter((argv) => argv[0] === 'api')).toEqual([])
  })

  test('the probe tells a missing glab from a signed-out one', () => {
    const target = { host: 'gitlab.com', project: 'o/r' }
    expect(gitlabProvider(cannedGlab([], { installed: false })).probe('/srv', target)).toEqual({
      available: false,
      authenticated: false,
    })
    const signedOut = cannedGlab([], { authenticated: false })
    expect(gitlabProvider(signedOut).probe('/srv', target)).toEqual({
      available: true,
      authenticated: false,
    })
    expect(signedOut.calls).toContainEqual(['auth', 'status', '--hostname', 'gitlab.com'])
  })
})

describe("the GitHub probe asks about the remote's own host", () => {
  const at = (host: string | null) => ({ ...GITHUB, host })
  const probe = (gh: CommandRunner, host: string | null) =>
    githubProvider(new Gh('/srv', { runner: gh })).probe('/srv', at(host))

  test('signed in only to another server, github.com is signed out and never listed there', () => {
    const gh = cannedGh([], { signedInHosts: ['ghe.example.com'] })
    expect(probe(gh, 'github.com')).toEqual({ available: true, authenticated: false })
    // Even asked outright, a github.com repository is listed on github.com.
    lookupPrs(repoWith(at('github.com')), githubProvider(new Gh('/srv', { runner: gh })))
    expect(gh.listings.map((l) => l.host)).toEqual(['github.com', 'github.com'])
  })

  test('a broken login on another host does not sign github.com out', () => {
    // `gh auth status` alone fails when any host's login does.
    const gh = cannedGh([], { signedInHosts: ['github.com'], authenticated: false })
    expect(probe(gh, 'github.com')).toEqual({ available: true, authenticated: true })
    expect(gh.calls).toEqual([['--version'], ['auth', 'status', '--hostname', 'github.com']])
  })

  test.each(['github-work', 'github_work', null])(
    'a host gh does not know (%s) goes by any login, as an SSH alias needs',
    (host) => {
      expect(probe(cannedGh([], { signedInHosts: ['github.com'] }), host)).toEqual({
        available: true,
        authenticated: true,
      })
      const out = cannedGh([], { signedInHosts: [], authenticated: false })
      expect(probe(out, host)).toEqual({ available: true, authenticated: false })
    },
  )
})

describe('time limits', () => {
  const STUCK: CommandResult = {
    exitCode: 1,
    stdout: '',
    stderr: '',
    neverExited: true,
    reason: 'timeout',
    error: 'spawnSync ETIMEDOUT',
  }
  /** `runner`, stopped by its time limit on the calls `stuck` picks; `limits` records each call's. */
  function limited(runner: CommandRunner, stuck: (argv: string[]) => boolean = () => false) {
    const limits: Array<[string, number | undefined]> = []
    const wrapped: CommandRunner = {
      run(argv, opts) {
        limits.push([argv[0]!, opts.timeoutMs])
        return stuck(argv) ? STUCK : runner.run(argv, opts)
      },
    }
    return { limits, runner: wrapped }
  }
  const all = (runner: CommandRunner) =>
    providers({ gh: ghClient('/srv/proj', runner), glab: runner })

  test.each([
    ['github', cannedGh([]), GITHUB],
    ['gitlab', cannedGlab([]), GITLAB],
  ] as const)('every %s call has one, shorter for a probe', (name, runner, target) => {
    const seen = limited(runner)
    const provider = all(seen.runner)[name]
    provider.probe('/srv/proj', target)
    provider.listPrs('/srv/proj', target)
    provider.whoami!('/srv/proj', target)
    expect(new Set(seen.limits.map(([word]) => word))).toEqual(
      new Set(['--version', 'auth', 'api']),
    )
    for (const [word, ms] of seen.limits) {
      expect([word, ms]).toEqual([word, word === 'api' ? CALL_TIMEOUT_MS : PROBE_TIMEOUT_MS])
    }
    expect([PROBE_TIMEOUT_MS, CALL_TIMEOUT_MS]).toEqual([15_000, 60_000])
  })

  test.each([
    ['github', cannedGh([]), GITHUB],
    ['gitlab', cannedGlab([]), GITLAB],
  ] as const)(
    'a %s that does not answer is not signed in, or a failed listing',
    (name, runner, target) => {
      for (const word of ['--version', 'auth']) {
        const provider = all(limited(runner, (argv) => argv[0] === word).runner)[name]
        // Installed: a CLI that hangs is there.
        expect(provider.probe('/srv/proj', target)).toEqual({
          available: true,
          authenticated: false,
        })
      }
      const provider = all(limited(runner, (argv) => argv[0] === 'api').runner)[name]
      const looked = lookupPrs(repoWith(target), provider)
      expect(looked.prs.size).toBe(0)
      expect(looked.error).toBe(`\`${target.tool}\` timed out and was stopped.`)
    },
  )
})

describe('a sweep of a GitLab checkout', () => {
  const GITLAB_URL = 'git@gitlab.example.com:group/sub/proj.git'
  let parent: string
  let checkout: string
  let tip: string

  beforeAll(() => {
    parent = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-gitlab-')))
    const fx = makeOriginAndCheckout({ parent }).checkout
    checkout = fx.dir
    git(['checkout', '-q', '-b', 'feat'], checkout)
    tip = fx.commit('feat: work', { 'feat.txt': 'feat\n' })
    git(['checkout', '-q', 'main'], checkout)
  }, HOOK_TIMEOUT_MS)

  afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

  /**
   * Real git, except that `remote get-url origin` names a GitLab project. The
   * remote itself stays the fixture's origin on disk, and an offline sweep
   * reads its branches from the remote-tracking refs.
   */
  const gitlabUrlGit = interposedRunner((argv) =>
    isGetUrlOrigin(argv) ? { exitCode: 0, stdout: `${GITLAB_URL}\n`, stderr: '' } : undefined,
  )

  /** Remote branches too, read from the refs on disk: nothing is fetched. */
  const remoteSweep = (opts: SweepOptions = {}) => {
    const swept = sweep([checkout], {
      cwd: checkout,
      remotes: [''],
      offline: true,
      git: gitlabUrlGit,
      ...opts,
    }).repos[0]!
    expect(swept.error).toBeNull()
    return swept
  }

  const localFeat = (opts: SweepOptions) =>
    remoteSweep(opts).rows.find((r): r is BranchRow => r.id === 'branch:feat')

  test('picks GitLab by host and deletes a branch whose MR merged at its tip', () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const progress: SweepProgress[] = []
    const swept = remoteSweep({ glab, onProgress: (p) => progress.push(p) })
    expect(swept.repo?.provider).toMatchObject({
      name: 'gitlab',
      host: 'gitlab.example.com',
      project: 'group/sub/proj',
      authenticated: true,
    })
    const feat = swept.rows.find((r): r is BranchRow => r.id === 'branch:feat')
    expect(feat?.verdict).toBe('delete')
    expect(feat?.evidence.pr).toMatchObject({ number: 12, proof: 'exact-head' })
    expect(progress.find((p) => p.step === 'prs')?.tool).toBe('glab')
  })

  test('without the MR the branch is left for review, and the reason names glab', () => {
    const feat = localFeat({ glab: cannedGlab([]) })
    expect(feat?.verdict).toBe('review')
    expect(feat?.notes.join(' ')).toContain('No merge request found via `glab api`.')
  })

  test('--provider github overrides the host', () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const gh = cannedGh([])
    const feat = localFeat({ provider: 'github', glab, gh })
    expect(feat?.verdict).toBe('review')
    expect(glab.calls).toEqual([])
  })

  test("a sweep without remote branches asks the default remote's provider for its local rows", () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const swept = sweep([checkout], { cwd: checkout, git: gitlabUrlGit, glab })
    expect(swept.options.provider).toBe('auto')
    expect(swept.repos[0]?.repo?.provider).toMatchObject({ name: 'gitlab', authenticated: true })
    const feat = swept.repos[0]?.rows.find((r): r is BranchRow => r.id === 'branch:feat')
    expect(feat?.verdict).toBe('delete')
    expect(feat?.evidence.pr).toMatchObject({ number: 12, proof: 'exact-head' })
    expect(swept.repos[0]?.rows.some((r) => r.kind === 'remote')).toBe(false)
  })

  test("provider 'none' with remote branches asks no provider either", () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const swept = remoteSweep({ provider: 'none', glab })
    expect(swept.repo?.provider).toBeNull()
    expect(glab.calls).toEqual([])
  })

  test('a provider without remote branches is taken, and none asks nothing', () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const feat = (opts: SweepOptions) =>
      sweep([checkout], { cwd: checkout, git: gitlabUrlGit, glab, ...opts }).repos[0]?.rows.find(
        (r): r is BranchRow => r.id === 'branch:feat',
      )
    expect(feat({ provider: 'gitlab', only: ['branch'] })?.verdict).toBe('delete')
    const asked = glab.calls.length
    expect(feat({ provider: 'none', only: ['branch'] })?.verdict).toBe('review')
    expect(glab.calls).toHaveLength(asked)
  })

  test('a plan records the provider choice in its options, and a plan without one is refused', async () => {
    const ctx = captureContext({ cwd: checkout })
    const code = await main(
      ['plan', '--remote', '--offline', '--provider', 'gitlab', '--no-progress'],
      ctx,
      {},
    )
    expect(ctx.io.err).not.toContain('unreadable')
    expect(code).toBe(0)
    const plan = parsePlan(ctx.io.out, 'stdout')
    expect(plan.options.provider).toBe('gitlab')
    expect(plan.options.remotes).toEqual([''])
    const { provider: _, ...old } = plan.options
    expect(() => parsePlan(JSON.stringify({ ...plan, options: old }), 'old')).toThrow(
      expect.objectContaining({ code: 'bad-plan' }),
    )
  })

  test('without --remote the plan records the provider choice, and its fingerprints the PR', async () => {
    const glab = cannedGlab([{ iid: 12, state: 'merged', source_branch: 'feat', sha: tip }])
    const runners = { git: gitlabUrlGit, glab }
    const ctx = captureContext({ cwd: checkout })
    expect(await main(['plan', '--no-progress'], ctx, { runners })).toBe(0)
    const plan = parsePlan(ctx.io.out, 'stdout')
    expect(plan.options.remotes).toEqual([])
    expect(plan.options.provider).toBe('auto')
    expect(plan.options.only).toEqual(['worktree', 'branch'])
    const feat = plan.repos[0]?.rows.find((r) => r.id === 'branch:feat')
    expect(feat?.fingerprint).toEqual({
      sha: tip,
      prNumber: 12,
      prState: 'MERGED',
      landedAgainst: 'origin/main',
    })

    // With none, the fingerprint carries no PR, since none was looked up.
    const none = captureContext({ cwd: checkout })
    expect(await main(['plan', '--provider', 'none', '--no-progress'], none, { runners })).toBe(0)
    const unlooked = parsePlan(none.io.out, 'stdout')
    expect(unlooked.options.provider).toBe('none')
    expect(unlooked.repos[0]?.rows.find((r) => r.id === 'branch:feat')?.fingerprint).toMatchObject({
      prNumber: null,
      prState: null,
    })
  })

  test('--no-gh is gone: --provider none does the same', async () => {
    const ctx = captureContext({ cwd: checkout })
    const code = await main(['status', '--no-gh'], ctx, { confirm: () => null })
    expect(code).toBe(2)
    expect(ctx.io.err).toContain("unknown option '--no-gh'")
  })
})
