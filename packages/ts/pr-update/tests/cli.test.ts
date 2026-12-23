import { afterAll, describe, expect, test, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isatty } from 'node:tty'

import { EXIT, captureContext } from '@osdlc/cli-tool'
import { overlayPath } from '@osdlc/config-layers'
import { normalizeTrustPath } from '@osdlc/trust-repo'
import { Git } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'

import { PR_UPDATE_CONFIG_FILE, main } from '../src/cli.ts'
import { FIXTURE_REMOTE, fakeTools, isolatedEnv } from './support.ts'
import { forwarded } from './support-signal.ts'

vi.mock('@osdlc/command-seam', async (original) =>
  (await import('./support-signal.ts')).mockForwarding(original),
)

const PR_UPDATE_CONFIG_FILE_NAME = PR_UPDATE_CONFIG_FILE.name

const LOCAL_FILE_NAME = overlayPath(PR_UPDATE_CONFIG_FILE_NAME)

describe('pr-update update --confirm-push', () => {
  // Not a repository: a run that got past the checks would fail loudly. `--repo`
  // spares the run its local remote, and `fakeTools` its real tool lookup.
  const cwd = mkdtempSync(join(tmpdir(), 'pr-update-cli-'))
  afterAll(() => rmSync(cwd, { recursive: true, force: true }))

  test('--confirm-push without --apply is a usage error', async () => {
    const ctx = captureContext({ cwd, env: isolatedEnv(cwd) })
    expect(await main(['update', '--confirm-push', '--repo', 'o/r'], ctx, fakeTools)).toBe(
      EXIT.usage,
    )
    expect(ctx.io.err).toContain('--confirm-push needs --apply')
  })

  test.skipIf(isatty(0))('without a terminal on stdin is a usage error', async () => {
    const ctx = captureContext({ cwd, env: isolatedEnv(cwd) })
    expect(
      await main(['update', '--confirm-push', '--apply', '--repo', 'o/r'], ctx, fakeTools),
    ).toBe(EXIT.usage)
    expect(ctx.io.err).toContain('needs a terminal')
  })
})

describe('pr-update --pr owner/name#N', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  /** A repo whose origin is `o/r`, with a faked `gh` that lists no PRs. */
  function project(): { dir: string; env: Record<string, string> } {
    const repo = makeGitFixture({ dir: mkdtempSync(join(tmpdir(), 'pr-update-cli-key-')) })
    dirs.push(repo.dir)
    repo.commit('init', { 'a.txt': 'a' })
    repo.git.remoteAdd('origin', FIXTURE_REMOTE)
    return { dir: repo.dir, env: isolatedEnv(repo.dir) }
  }

  test('a key for a repository outside the run is a usage error naming the fix', async () => {
    const { dir, env } = project()
    const ctx = captureContext({ cwd: dir, env })
    expect(await main(['update', '--pr', 'a/b#1'], ctx, fakeTools)).toBe(EXIT.usage)
    expect(ctx.io.err).toContain('a/b is not a repository of this run; add --repo a/b')
  })

  test('a key for this repository that matches no open PR is listed in notFound', async () => {
    const { dir, env } = project()
    const ctx = captureContext({ cwd: dir, env })
    const argv = ['update', '--pr', 'o/r#5', '--pr', '6', '--output', 'json']
    expect(await main(argv, ctx, fakeTools)).toBe(EXIT.ok)
    const out = JSON.parse(ctx.io.out) as { notFound: string[]; counts: { notFound: number } }
    expect(out.notFound).toEqual(['o/r#5', '#6'])
    expect(out.counts.notFound).toBe(2)
  })
})

describe('pr-update update with verify: test', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  /** Its own repo (a github origin, with a faked `gh` that lists no PRs) holding `config`. */
  function project(config: string): { dir: string; env: Record<string, string> } {
    const repo = makeGitFixture({ dir: mkdtempSync(join(tmpdir(), 'pr-update-cli-test-')) })
    dirs.push(repo.dir)
    repo.commit('init', { 'a.txt': 'a' })
    repo.git.remoteAdd('origin', FIXTURE_REMOTE)
    writeFileSync(join(repo.dir, LOCAL_FILE_NAME), config)
    return { dir: repo.dir, env: isolatedEnv(repo.dir) }
  }

  test('a project root with an old .pr-update/ gets one note that it is no longer used, and keeps it (one layout)', async () => {
    const { dir, env } = project('pr_update:\n  verify: none\n')
    const ctx = captureContext({ cwd: dir, env })
    expect(await main(['update'], ctx, fakeTools)).toBe(EXIT.ok)
    expect(ctx.io.err).not.toContain('.pr-update')
    mkdirSync(join(dir, '.pr-update', 'failed'), { recursive: true })
    const again = captureContext({ cwd: dir, env })
    expect(await main(['update'], again, fakeTools)).toBe(EXIT.ok)
    const old = join(dir, '.pr-update')
    expect(again.io.err.split(old).length - 1).toBe(1)
    expect(again.io.err).toContain(`${old} is no longer used`)
    expect(existsSync(join(old, 'failed'))).toBe(true)
  })

  test('accepts test_command as the verify list', async () => {
    const { dir, env } = project('pr_update:\n  verify: test\n  test_command: make test\n')
    expect(await main(['update'], captureContext({ cwd: dir, env }), fakeTools)).toBe(EXIT.ok)
  })

  test('a run stopped by a forwarded signal exits 128 + the signal, and an unsignalled one exits 0', async () => {
    const { dir, env } = project('pr_update:\n  verify: test\n  test_command: make test\n')
    try {
      forwarded.signal = 'SIGINT'
      expect(await main(['update'], captureContext({ cwd: dir, env }), fakeTools)).toBe(130)
      forwarded.signal = 'SIGTERM'
      expect(await main(['update'], captureContext({ cwd: dir, env }), fakeTools)).toBe(143)
    } finally {
      forwarded.signal = undefined
    }
    expect(await main(['update'], captureContext({ cwd: dir, env }), fakeTools)).toBe(EXIT.ok)
  })

  test('without test_command fails before touching any PR: exit 1 and the reason', async () => {
    const { dir, env } = project('pr_update:\n  verify: test\n  test_command: null\n')
    const ctx = captureContext({ cwd: dir, env })
    expect(await main(['update'], ctx, fakeTools)).toBe(EXIT.error)
    expect(ctx.io.err).toContain('pr-update: verify: test needs test_command')
    expect(ctx.io.out).toBe('')
  })
})

describe('pr-update update --report', () => {
  const dirs: string[] = []
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  })

  function project(config: string): { dir: string; env: Record<string, string> } {
    const repo = makeGitFixture({ dir: mkdtempSync(join(tmpdir(), 'pr-update-cli-report-')) })
    dirs.push(repo.dir)
    repo.commit('init', { 'a.txt': 'a' })
    repo.git.remoteAdd('origin', FIXTURE_REMOTE)
    writeFileSync(join(repo.dir, LOCAL_FILE_NAME), config)
    return { dir: repo.dir, env: isolatedEnv(repo.dir) }
  }

  test('a run that throws replaces the previous report with an error report', async () => {
    const { dir, env } = project('pr_update:\n  verify: test\n  test_command: null\n')
    const file = join(dir, 'out.json')
    writeFileSync(file, '{"stale":true}')
    const ctx = captureContext({ cwd: dir, env })
    expect(await main(['update', '--report', file], ctx, fakeTools)).toBe(EXIT.error)
    expect(ctx.io.err).toContain('verify: test needs test_command')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      error: expect.stringContaining('verify: test needs test_command'),
    })
  })

  test('a refusal before the run leaves no stale report', async () => {
    const { dir, env } = project('')
    const file = join(dir, 'out.json')
    writeFileSync(file, '{"stale":true}')
    const ctx = captureContext({ cwd: dir, env })
    const argv = ['update', '--repair-agent', 'claude', '--repair-command', 'x', '--report', file]
    expect(await main(argv, ctx)).toBe(EXIT.usage)
    expect(existsSync(file)).toBe(false)
  })

  test('nor does a bare --branch on a detached HEAD', async () => {
    const { dir, env } = project('')
    const file = join(dir, 'out.json')
    writeFileSync(file, '{"stale":true}')
    new Git(dir).rawChecked(['checkout', '--detach'])
    const ctx = captureContext({ cwd: dir, env })
    expect(await main(['update', '--branch', '--report', file], ctx, fakeTools)).toBe(EXIT.usage)
    expect(ctx.io.err).toContain('this directory is not on a branch')
    expect(existsSync(file)).toBe(false)
  })
})

describe('pr-update usage errors', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-update-cli-usage-'))
  afterAll(() => rmSync(cwd, { recursive: true, force: true }))

  async function run(...argv: string[]) {
    return runIn(cwd, ...argv)
  }
  async function runIn(dir: string, ...argv: string[]) {
    const ctx = captureContext({ cwd: dir, env: isolatedEnv(cwd) })
    const code = await main(argv, ctx, fakeTools)
    return { code, out: ctx.io.out, err: ctx.io.err }
  }

  test('a non-integer --limit or --pr is refused', async () => {
    const limit = await run('survey', '--limit', 'abc')
    expect(limit.code).toBe(EXIT.usage)
    expect(limit.err).toContain("--limit must be an integer, got 'abc'")
    for (const bad of ['1.5', '0', 'o/r', 'o/r#', 'o/r#x']) {
      const pr = await run('update', '--pr', bad)
      expect(pr.code).toBe(EXIT.usage)
      expect(pr.err).toContain(`--pr must be a PR number or owner/name#N, got '${bad}'`)
    }
  })

  test('an unknown command is a usage error', async () => {
    const r = await run('frobnicate')
    expect(r.code).toBe(EXIT.usage)
    expect(r.err).toContain("unknown command 'frobnicate'")
  })

  // A trust key is the absolute path in trust-repo's form: `c:/x` on Windows.
  const KEY = String.raw`(?:/|[a-z]:/)`

  test('trust takes no arguments, and says so the second time it is run', async () => {
    const repo = makeGitFixture({ dir: mkdtempSync(join(cwd, 'repo-')) })
    repo.commit('init', { 'a.txt': 'a' })
    const extra = await runIn(repo.dir, 'trust', 'x')
    expect(extra.code).toBe(EXIT.usage)
    expect((await runIn(repo.dir, 'trust')).out).toMatch(new RegExp(`^trusted ${KEY}`))
    expect((await runIn(repo.dir, 'trust')).out).toMatch(new RegExp(`^already trusted ${KEY}`))
  })

  test('trust --show, --list and --untrust', async () => {
    const repo = makeGitFixture({ dir: mkdtempSync(join(cwd, 'repo-')) })
    repo.commit('init', { 'a.txt': 'a' })
    expect((await runIn(repo.dir, 'trust', '--show')).out).toMatch(
      new RegExp(`^not trusted ${KEY}`),
    )
    await runIn(repo.dir, 'trust')
    const shown = await runIn(repo.dir, 'trust', '--show')
    expect(shown.out).toMatch(new RegExp(`^trusted ${KEY}.* \\(by marker\\)\n$`))
    expect((await runIn(repo.dir, 'trust', '--list')).out).toContain(
      normalizeTrustPath(realpathSync.native(repo.dir)),
    )
    const untrust = await runIn(repo.dir, 'trust', '--untrust')
    expect(untrust.code).toBe(EXIT.ok)
    expect(untrust.out).toMatch(new RegExp(`^untrusted ${KEY}`))
    const again = await runIn(repo.dir, 'trust', '--untrust')
    expect(again.code).toBe(EXIT.error)
    expect(again.err).toContain('not trusted')
  })
})
