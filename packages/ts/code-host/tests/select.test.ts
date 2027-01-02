/**
 * Tests for `../src/select.ts`, which picks a `CodeHost` from the `origin` remote.
 * All calls go through a fake `CommandRunner`, so nothing touches the network or
 * spawns a real `git` or `curl`.
 */

import { unwrap } from '@osdlc/result'
import { describe, expect, test } from 'vitest'

import { DEFAULT_FORGEJO_TOKEN_ENV } from '../src/forgejo.ts'
import { authChecksFor, codeHostNameForRemote, selectCodeHost } from '../src/select.ts'
import { GithubCodeHost } from '../src/github.ts'
import { ForgejoCodeHost } from '../src/forgejo.ts'
import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import { fakeGitHub, prRow, repoRow } from '@osdlc/typed-gh/testing'

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: '' }
}

function fail(stderr = 'not found'): CommandResult {
  return { exitCode: 2, stdout: '', stderr }
}

describe('codeHostNameForRemote', () => {
  test('an explicit override always wins', () => {
    expect(codeHostNameForRemote('https://github.com/o/r.git', 'forgejo')).toBe('forgejo')
    expect(codeHostNameForRemote('https://git.example.com/o/r.git', 'github')).toBe('github')
  })

  test('a github.com remote resolves to github', () => {
    expect(codeHostNameForRemote('https://github.com/o/r.git', null)).toBe('github')
    expect(codeHostNameForRemote('git@github.com:o/r.git', null)).toBe('github')
  })

  test('any other host resolves to forgejo', () => {
    expect(codeHostNameForRemote('https://codeberg.org/o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('git@git.example.com:o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('https://git.example.com:3000/o/r.git', null)).toBe('forgejo')
  })

  test('a GitHub Enterprise host is not github without the override', () => {
    expect(codeHostNameForRemote('git@github.acme.com:o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('https://github.acme.com/o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('https://github.acme.com/o/r.git', 'github')).toBe('github')
  })

  test('github.com in the path or inside another host name is not github', () => {
    expect(codeHostNameForRemote('https://git.example.com/github.com-mirror/r.git', null)).toBe(
      'forgejo',
    )
    expect(codeHostNameForRemote('https://notgithub.com/o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('https://github.com.example.org/o/r.git', null)).toBe('forgejo')
    expect(codeHostNameForRemote('ssh://git@ssh.github.com:443/o/r.git', null)).toBe('github')
    expect(codeHostNameForRemote('https://GitHub.com/o/r.git', null)).toBe('github')
  })

  test('no remote at all falls back to github, preserving pre-forgejo behavior', () => {
    expect(codeHostNameForRemote(null, null)).toBe('github')
  })
})

function fakeGitRunner(remoteUrl: string | null): CommandRunner {
  return {
    run(argv) {
      if (argv[0] === 'remote' && argv[1] === 'get-url') {
        return remoteUrl === null ? fail() : ok(remoteUrl)
      }
      return ok('')
    },
  }
}

const noopRunner: CommandRunner = { run: () => ok('') }

describe('selectCodeHost', () => {
  test('a github.com origin builds a GithubCodeHost, never touching curl', () => {
    const codeHost = unwrap(
      selectCodeHost('/repo', {
        git: fakeGitRunner('https://github.com/o/r.git'),
        gh: noopRunner,
      }),
    )
    expect(codeHost).toBeInstanceOf(GithubCodeHost)
    expect(codeHost.name).toBe('github')
  })

  /** A GitHub holding `repo` with one PR, and a `gh` that takes the clone for its upstream's. */
  function forkClone(repo: string, url = `https://github.com/${repo}`) {
    const github = fakeGitHub({
      repo: repoRow({ nameWithOwner: repo, url }),
      prs: [prRow({ number: 7, headRefName: 'task/x' })],
    })
    const calls: string[][] = []
    const gh: CommandRunner = {
      run(argv, opts) {
        calls.push([...argv])
        if (argv[0] !== 'repo') return github.runner.run(argv, opts)
        const upstream = { nameWithOwner: 'up/r', url: 'https://github.com/up/r' }
        return ok(JSON.stringify(upstream))
      },
    }
    return { gh, github, calls }
  }

  test('in a clone with origin and upstream, PRs are opened and found on origin', () => {
    const { gh, github, calls } = forkClone('me/r')
    const git = fakeGitRunner('git@github.com:me/r.git')
    const codeHost = unwrap(selectCodeHost('/repo', { git, gh }))
    expect(unwrap(codeHost.prForBranch('task/x'))).toBe(7)
    codeHost.createPr({ head: 'task/y', base: 'main', title: 't', body: '' })
    expect(github.prs()).toHaveLength(2)
    expect(calls.every((c) => c[0] === 'api')).toBe(true)
    expect(github.calls.every((c) => c.env?.['GH_HOST'] === 'github.com')).toBe(true)
  })

  test.each([
    ['https://github.acme.com:8443/me/r.git', 'github.acme.com:8443'],
    ['https://github.com:443/me/r.git', 'github.com'],
    ['http://github.acme.com:80/me/r.git', 'github.acme.com'],
    ['git@work:me/r.git', 'github.acme.com'],
    ['ssh://git@ssh.github.com:443/me/r.git', 'github.com'],
  ])('the GitHub adapter for origin %s calls %s', (url, hostname) => {
    const { gh, github } = forkClone('me/r')
    const codeHost = unwrap(
      selectCodeHost('/repo', {
        git: fakeGitRunner(url),
        gh,
        override: 'github',
        resolveAlias: (alias) => (alias === 'work' ? 'github.acme.com' : null),
      }),
    )
    expect(unwrap(codeHost.prForBranch('task/x'))).toBe(7)
    expect(github.calls.map((c) => c.env?.['GH_HOST'])).toEqual([hostname])
  })

  test('remote names the remote whose repository the GitHub adapter acts on', () => {
    const { gh, github, calls } = forkClone('up/r')
    const urls: Record<string, string> = {
      origin: 'https://github.com/me/r.git',
      upstream: 'https://github.com/up/r.git',
    }
    const git: CommandRunner = { run: (argv) => ok(urls[argv.at(-1)!] ?? '') }
    const codeHost = unwrap(selectCodeHost('/repo', { git, gh, remote: 'upstream' }))
    expect(unwrap(codeHost.prForBranch('task/x'))).toBe(7)
    expect(calls.every((c) => c[0] === 'api')).toBe(true)
    expect(github.calls[0]?.variables).toMatchObject({ owner: 'up', name: 'r' })
  })

  test.each([
    [null, 'no-remote'],
    ['/srv/git/r', 'bad-remote'],
    ['https://github.com/up/r.git?x=1', 'bad-remote'],
  ])('a named remote that is %s is a %s failure, not a repository gh picks', (url, kind) => {
    const git: CommandRunner = {
      run: (argv) => {
        if (argv.at(-1) === 'origin') return ok('https://github.com/me/r.git')
        return url === null ? fail() : ok(url)
      },
    }
    const result = selectCodeHost('/repo', { git, gh: noopRunner, remote: 'upstream' })
    expect(result).toMatchObject({ ok: false, error: { kind, host: 'github' } })
  })

  test.each([null, '/srv/git/r', 'https://github.com/me/-r.git', 'git@my_work:me/r.git'])(
    'gh picks the repository when origin is %s',
    (url) => {
      const { gh, calls } = forkClone('up/r')
      const codeHost = unwrap(
        selectCodeHost('/repo', {
          git: fakeGitRunner(url),
          gh,
          override: 'github',
          resolveAlias: () => null,
        }),
      )
      expect(unwrap(codeHost.prForBranch('task/x'))).toBe(7)
      expect(calls[0]).toEqual(['repo', 'view', '--json', 'nameWithOwner,url'])
    },
  )

  test('no origin remote falls back to GithubCodeHost', () => {
    const codeHost = unwrap(selectCodeHost('/repo', { git: fakeGitRunner(null), gh: noopRunner }))
    expect(codeHost.name).toBe('github')
  })

  test('an override beats the remote entirely', () => {
    const prevToken = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    process.env[DEFAULT_FORGEJO_TOKEN_ENV] = 'tok'
    try {
      const codeHost = unwrap(
        selectCodeHost('/repo', {
          git: fakeGitRunner('https://github.com/o/r.git'),
          gh: noopRunner,
          curl: noopRunner,
          override: 'forgejo',
        }),
      )
      expect(codeHost).toBeInstanceOf(ForgejoCodeHost)
    } finally {
      if (prevToken === undefined) delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
      else process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevToken
    }
  })

  test('a non-github origin builds a ForgejoCodeHost, given a token', () => {
    const prevToken = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    process.env[DEFAULT_FORGEJO_TOKEN_ENV] = 'tok'
    try {
      const codeHost = unwrap(
        selectCodeHost('/repo', {
          git: fakeGitRunner('git@git.example.com:o/r.git'),
          gh: noopRunner,
          curl: noopRunner,
        }),
      )
      expect(codeHost).toBeInstanceOf(ForgejoCodeHost)
      expect(codeHost.name).toBe('forgejo')
    } finally {
      if (prevToken === undefined) delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
      else process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevToken
    }
  })

  test('a remote with an explicit port reaches the adapter, not just the parse step', () => {
    const prevToken = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    process.env[DEFAULT_FORGEJO_TOKEN_ENV] = 'tok'
    try {
      const calls: string[][] = []
      const curl: CommandRunner = {
        run(argv) {
          calls.push([...argv])
          return ok('{}\nHTTPSTATUS:200')
        },
      }
      const codeHost = unwrap(
        selectCodeHost('/repo', {
          git: fakeGitRunner('https://git.example.com:3000/o/r.git'),
          gh: noopRunner,
          curl,
        }),
      )
      codeHost.listPrs({})
      const url = calls[0]?.[calls[0].length - 1]
      // Without the port, requests would go to the default port 443.
      expect(url).toBe(
        'https://git.example.com:3000/api/v1/repos/o/r/pulls?state=open&page=1&limit=50',
      )
    } finally {
      if (prevToken === undefined) delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
      else process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevToken
    }
  })

  test('an unparseable remote is a bad-remote failure, redacted, credentials included', () => {
    // No `owner/repo` path (`parseRemoteUrl` needs at least two segments), so
    // this gives the `bad-remote` failure. Its message must not repeat the
    // credentials in the raw remote.
    const prevToken = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    process.env[DEFAULT_FORGEJO_TOKEN_ENV] = 'tok'
    try {
      const result = selectCodeHost('/repo', {
        git: fakeGitRunner('https://user:secrettoken@git.example.com/onlyrepo'),
        gh: noopRunner,
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.error).toMatchObject({ kind: 'bad-remote', host: 'forgejo' })
      expect(JSON.stringify(result.error)).not.toContain('secrettoken')
      expect(result.error.message).toContain('***@git.example.com')
    } finally {
      if (prevToken === undefined) delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
      else process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevToken
    }
  })

  test.each([
    'https://user:made@up@git.example.com/o/r',
    'https://user:made/up@git.example.com/o/r',
    'https://user:12/up@git.example.com/o/r',
    'user:made-up@git.example.com/o/r',
    'made-up:x-oauth-basic@git.example.com:o/r',
    'https:/user:made-up@git.example.com/o/r',
    'https://git.example.com/o/r?private_token=made-up',
    'me@corp.example:made-up@git.example.com/r',
    'git@git.example.com:o/r?private_token=made-up',
  ])('a credential is never read as the host, owner or repository: %s', async (url) => {
    const result = selectCodeHost('/repo', {
      git: fakeGitRunner(url),
      gh: noopRunner,
      forgejoTokenEnv: 'CODE_HOST_TEST_UNSET',
    })
    expect(result).toMatchObject({ ok: false, error: { kind: 'bad-remote' } })
    expect(JSON.stringify(result)).not.toMatch(/made|12|up@/)
    const env = { FORGEJO_TOKEN: 'tok' }
    const checks = await authChecksFor('forgejo')({ gh: noopRunner, env }, url)
    expect(checks.at(-1)).toMatchObject({ name: 'forgejo host', ok: false })
    expect(JSON.stringify(checks)).not.toMatch(/made|12|up@/)
  })

  test.each([
    ['https://user:made-up@git.example.com:3000/o/r.git', 'git.example.com:3000'],
    ['https://user:made%40up@git.example.com/o/r', 'git.example.com'],
    ['ssh://git@git.example.com:2222/o/r.git', 'git.example.com'],
    ['git@git.example.com:o/r.git', 'git.example.com'],
    ['git.example.com:o/r', 'git.example.com'],
  ])('an ordinary remote is still read: %s', (url, host) => {
    const result = selectCodeHost('/repo', {
      git: fakeGitRunner(url),
      gh: noopRunner,
      forgejoTokenEnv: 'CODE_HOST_TEST_UNSET',
    })
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'missing-token', message: expect.stringContaining(`at ${host} needs`) },
    })
  })

  test('a forgejo override with no origin remote is a no-remote failure', () => {
    const result = selectCodeHost('/repo', {
      git: fakeGitRunner(null),
      gh: noopRunner,
      override: 'forgejo',
    })
    expect(result).toMatchObject({ ok: false, error: { kind: 'no-remote', host: 'forgejo' } })
  })

  test('a non-github origin with no token is a missing-token failure, naming the env var', () => {
    const prevToken = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    try {
      const result = selectCodeHost('/repo', {
        git: fakeGitRunner('git@git.example.com:o/r.git'),
        gh: noopRunner,
      })
      expect(result).toMatchObject({ ok: false, error: { kind: 'missing-token' } })
      if (!result.ok) {
        expect(result.error.message).toContain(DEFAULT_FORGEJO_TOKEN_ENV)
        expect(result.error.hint).toContain(DEFAULT_FORGEJO_TOKEN_ENV)
      }
    } finally {
      if (prevToken !== undefined) process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevToken
    }
  })

  test('the default token env var is FORGEJO_TOKEN', () => {
    expect(DEFAULT_FORGEJO_TOKEN_ENV).toBe('FORGEJO_TOKEN')
  })

  test('a custom forgejoTokenEnv is read, and named when unset', () => {
    const prevDefault = process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    delete process.env[DEFAULT_FORGEJO_TOKEN_ENV]
    const prevCustom = process.env.MY_FORGEJO_TOKEN
    const git = fakeGitRunner('git@git.example.com:o/r.git')
    try {
      const missing = selectCodeHost('/repo', {
        git,
        gh: noopRunner,
        forgejoTokenEnv: 'MY_FORGEJO_TOKEN',
      })
      expect(missing).toMatchObject({ ok: false, error: { kind: 'missing-token' } })
      expect(JSON.stringify(missing)).toContain('MY_FORGEJO_TOKEN')
      process.env.MY_FORGEJO_TOKEN = 'tok'
      const codeHost = unwrap(
        selectCodeHost('/repo', {
          git,
          gh: noopRunner,
          forgejoTokenEnv: 'MY_FORGEJO_TOKEN',
        }),
      )
      expect(codeHost.name).toBe('forgejo')
    } finally {
      if (prevCustom === undefined) delete process.env.MY_FORGEJO_TOKEN
      else process.env.MY_FORGEJO_TOKEN = prevCustom
      if (prevDefault !== undefined) process.env[DEFAULT_FORGEJO_TOKEN_ENV] = prevDefault
    }
  })

  test('authChecksFor threads forgejoTokenEnv to the forgejo checks', async () => {
    const checks = await authChecksFor('forgejo', { forgejoTokenEnv: 'MY_FORGEJO_TOKEN' })(
      { gh: noopRunner, env: {} },
      'git@git.example.com:o/r.git',
    )
    expect(checks[0]).toMatchObject({
      name: 'MY_FORGEJO_TOKEN set',
      ok: false,
      fix: 'export MY_FORGEJO_TOKEN=<token from Settings → Applications>',
    })
    const dflt = await authChecksFor('forgejo')({ gh: noopRunner, env: {} }, null)
    expect(dflt[0]?.name).toBe('FORGEJO_TOKEN set')
  })
})
