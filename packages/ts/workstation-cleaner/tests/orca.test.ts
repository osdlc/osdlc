/** The `orca` plugin over a fake `orca` CLI shaped like the recorded `--json` output, with the real `git` plugin beside it. */

import { afterEach, describe, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fakeRunner } from '@osdlc/command-seam/testing'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import {
  CLOSE_TERMINALS,
  HOOK_LIMIT_MS,
  clean,
  gitPlugin,
  orcaPlugin,
  plan,
  survey,
  type Ctx,
  type Survey,
} from '../src/index.ts'
import { ORCA_LEGEND, ORCA_STATUS_LIMIT_MS, parseRecords } from '../src/orca.ts'
import { contractSuite, fakeContext } from '../src/testing.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

const sh = (cwd: string, args: string[]): string =>
  new Git(cwd, { env: { ...IDENTITY } }).rawChecked(args).stdout.trim()

const idle = { alive: () => false, holders: () => [] }

interface Row {
  path: string
  terminals?: number
  unverifiable?: number
  agents?: string[]
  status?: string
  main?: boolean
}

/** An Orca that lists `rows`, as `orca worktree ps --json` does, and records every call. */
function fakeOrca(
  rows: Row[],
  over: {
    running?: boolean
    /** How `orca status` fails: a non-zero exit, output that is not JSON, or no answer within its time limit. */
    failStatus?: 'exit' | 'garbage' | 'slow'
    failPs?: boolean
    truncated?: boolean
    failRm?: boolean
    /** `orca worktree rm` answers that it has no such worktree, though Orca still lists it. */
    rmNotFound?: boolean
    /** The same, once Orca has let the record go: it no longer lists it either. */
    rmNotFoundGone?: boolean
    repos?: string[]
  } = {},
) {
  const live = [...rows]
  const closed: string[] = []
  const removed: string[] = []
  const ok = (result: unknown) => ({ stdout: JSON.stringify({ id: 'x', ok: true, result }) })
  const fake = fakeRunner((argv, opts) => {
    const [a, b] = argv
    if (a === 'status') {
      if (over.failStatus === 'slow') {
        return {
          exitCode: 1,
          neverExited: true,
          reason: 'timeout',
          error: `timed out after ${opts.timeoutMs}ms`,
        }
      }
      if (over.failStatus === 'exit') return { exitCode: 1, stderr: 'socket refused' }
      if (over.failStatus === 'garbage') return { stdout: 'Orca 1.2.0\n' }
      return ok({ runtime: { reachable: over.running !== false } })
    }
    if (a === 'repo')
      return ok({ repos: (over.repos ?? []).map((path) => ({ path, kind: 'git' })) })
    if (a === 'worktree' && b === 'ps') {
      if (over.failPs === true) return { exitCode: 1, stderr: 'runtime_unavailable' }
      return ok({
        truncated: over.truncated === true,
        worktrees: live.map((r) => ({
          workspaceKind: 'git',
          worktreeId: `repo1::${r.path}`,
          path: r.path,
          displayName: r.path.split('/').at(-1),
          isMainWorktree: r.main ?? false,
          liveTerminalCount: r.terminals ?? 0,
          unverifiableTerminalCount: r.unverifiable ?? 0,
          status: r.status ?? 'inactive',
          agents: (r.agents ?? []).map((state) => ({ state, agentType: 'claude' })),
        })),
      })
    }
    if (a === 'terminal' && b === 'close') {
      closed.push(argv[argv.indexOf('--worktree') + 1]!)
      return ok({})
    }
    if (a === 'worktree' && b === 'rm') {
      if (over.failRm === true) return { exitCode: 1, stderr: 'archive hook failed' }
      if (over.rmNotFoundGone === true) {
        const id = argv[argv.indexOf('--worktree') + 1]!
        const i = live.findIndex((r) => `id:repo1::${r.path}` === id)
        if (i >= 0) live.splice(i, 1)
      }
      if (over.rmNotFound === true || over.rmNotFoundGone === true) {
        const error = { code: 'selector_not_found', message: 'no worktree matches the selector' }
        return { exitCode: 1, stdout: JSON.stringify({ id: 'x', ok: false, error }) }
      }
      const id = argv[argv.indexOf('--worktree') + 1]!
      removed.push(id)
      const i = live.findIndex((r) => `id:repo1::${r.path}` === id)
      if (i >= 0) live.splice(i, 1)
      return ok({ removed: true })
    }
    return undefined
  })
  const calls = () => fake.calls.map((c) => c.argv.slice(0, 2).join(' '))
  return { orca: fake.runner, closed, removed, calls }
}

/** A repository whose `wt-branch` is merged and checked out in a clean worktree at `at`, under the repository's parent. */
function fixture(at = 'wt-a') {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const worktree = join(pair.parent, at)
  mkdirSync(join(worktree, '..'), { recursive: true })
  sh(root, ['worktree', 'add', '-q', '-b', 'wt-branch', worktree, 'main'])
  sh(worktree, ['commit', '--allow-empty', '-m', 'feat'])
  sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge wt-branch', 'wt-branch'])
  sh(root, ['push', '-q', 'origin', 'main'])
  // HOME is the test's, not the account's: orca asks the app outside it, so it is named to run.
  const ctx: Ctx = fakeContext({ cwd: root, targets: [root], outsideHome: ['orca'] })
  const git = gitPlugin({ probe: idle, sweep: { remotes: [''], offline: true, provider: 'none' } })
  return { root, worktree: realpathSync(worktree), ctx, git }
}

const withOrca = (rows: (wt: string) => Row[], over?: Parameters<typeof fakeOrca>[1]) => {
  const fx = fixture()
  const orca = fakeOrca(rows(fx.worktree), over)
  const plugin = orcaPlugin({ orca: orca.orca })
  return { fx, orca, plugin, plugins: [fx.git, plugin] }
}

const objections = (s: Survey, by = 'orca') =>
  s.objections.filter((o) => o.by === by).map((o) => [o.level, o.code])

describe('detection and scope', () => {
  const ctx: Ctx = fakeContext({ cwd: tmpdir(), targets: [], outsideHome: ['orca'] })

  test('an orca CLI that cannot answer `status` leaves the plugin active with a note and no warning, asking Orca nothing more', async () => {
    const none = fakeRunner(() => undefined)
    const s = await survey([orcaPlugin({ orca: none.runner })], ctx)
    expect(s.plugins.map((p) => p.name)).toEqual(['orca'])
    expect(s.warnings).toEqual([])
    expect(s.notes.orca).toMatch(/^Orca's status could not be read/)
    expect(none.calls.map((c) => c.argv.join(' '))).toEqual(['status --json'])
  })

  test('installed but not running: active with a note and no warning, and scope and discover ask Orca nothing', async () => {
    const o = fakeOrca([], { running: false, repos: [tmpdir()] })
    const s = await survey([orcaPlugin({ orca: o.orca })], ctx)
    expect(s.plugins.map((p) => p.name)).toEqual(['orca'])
    expect(s.warnings).toEqual([])
    expect(s.notes).toEqual({ orca: 'Orca is installed but not running' })
    expect(s.candidates).toEqual([])
    expect(o.calls()).toEqual(['status --json'])
  })

  test('running: active, and scope names the repositories Orca lists that exist', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-scope-')))
    const o = fakeOrca([], { repos: [dir, '/nonexistent/repo'] })
    const plugin = orcaPlugin({ orca: o.orca })
    expect(plugin.detect(ctx)).toBe(true)
    expect(plugin.scope!(ctx)).toEqual([dir])
    expect(orcaPlugin({ orca: o.orca, repos: false }).scope!(ctx)).toEqual([])
  })

  test('with no runner given, the CLI is found on the PATH in `env` and run with that env', () => {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'orca-env-')))
    cleanups.push(() => rmSync(bin, { recursive: true, force: true }))
    // Answers as a running Orca only when it sees the variable from `env`.
    const script = [
      '#!/bin/sh',
      'if [ "$ORCA_ENV_MARK" = seen ]; then',
      `  echo '${JSON.stringify({ ok: true, result: { runtime: { reachable: true } } })}'`,
      'else',
      `  echo '${JSON.stringify({ ok: false, error: { message: 'no mark' } })}'`,
      'fi',
    ].join('\n')
    writeFileSync(join(bin, 'orca'), `${script}\n`, { mode: 0o755 })
    const plugin = orcaPlugin({ env: { PATH: bin, ORCA_ENV_MARK: 'seen' } })
    expect(plugin.detect(ctx)).toBe(true)
  })
})

describe('objections to the git plugin worktrees', () => {
  test('a worktree Orca lists with nothing open gets a note only', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }])
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([['note', 'orca-managed']])
  })

  test('a worktree Orca does not list gets no objection, and git removes it as before', async () => {
    const { fx, orca, plugins } = withOrca(() => [{ path: '/elsewhere/other' }])
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([])
    const receipt = await clean(plan(s, { select: [`worktree:${fx.worktree}`] }), plugins, fx.ctx)
    expect(receipt.steps[0]).toMatchObject({ result: 'ok' })
    expect(orca.closed).toEqual([])
    expect(orca.removed).toEqual([])
  })

  test('open terminals protest close-terminals; an agent at work or an uninspectable terminal refuses', async () => {
    const t = withOrca((wt) => [{ path: wt, terminals: 2 }])
    expect(objections(await survey(t.plugins, t.fx.ctx))).toContainEqual([
      'protest',
      CLOSE_TERMINALS,
    ])

    const a = withOrca((wt) => [{ path: wt, terminals: 1, agents: ['working'], status: 'working' }])
    expect(objections(await survey(a.plugins, a.fx.ctx))).toContainEqual([
      'refuse',
      'orca-agent-active',
    ])

    const q = withOrca((wt) => [{ path: wt, agents: ['done'] }])
    expect(objections(await survey(q.plugins, q.fx.ctx))).toEqual([['note', 'orca-managed']])

    const u = withOrca((wt) => [{ path: wt, unverifiable: 1 }])
    expect(objections(await survey(u.plugins, u.fx.ctx))).toContainEqual([
      'refuse',
      'orca-terminal-unverifiable',
    ])
  })

  test('an agent state Orca reports that is not known to be quiet counts as at work', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt, agents: ['waiting'] }])
    expect(objections(await survey(plugins, fx.ctx))).toContainEqual([
      'refuse',
      'orca-agent-active',
    ])
  })

  test("a truncated listing refuses, since a worktree past the cap would read as not Orca's", async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }], { truncated: true })
    expect(objections(await survey(plugins, fx.ctx))).toEqual([['refuse', 'orca-unreachable']])
  })

  test('a worktree status that is not known to be quiet counts as at work', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt, status: 'permission' }])
    expect(objections(await survey(plugins, fx.ctx))).toContainEqual([
      'refuse',
      'orca-agent-active',
    ])
  })

  test('when Orca cannot be read after detection, git worktrees are refused', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }], { failPs: true })
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([['refuse', 'orca-unreachable']])
  })
})

describe('in a HOME that is not the account’s, where orca does not run', () => {
  /** `ctx` in a throwaway home, against an account home elsewhere, with orca not named to run. */
  const fakeHome = (ctx: Ctx): Ctx => ({
    ...ctx,
    home: mkdtempSync(join(tmpdir(), 'orca-home-')),
    accountHome: mkdtempSync(join(tmpdir(), 'orca-account-')),
    outsideHome: [],
  })

  test('a merged worktree under its workspaces folder is refused orca-unreachable, Orca is not asked, and clean keeps it', async () => {
    const fx = fixture('orca/workspaces/wt1')
    const orca = fakeOrca([{ path: fx.worktree, agents: ['working'], status: 'working' }])
    const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
    const ctx = fakeHome(fx.ctx)
    const s = await survey(plugins, ctx)
    const id = `worktree:${fx.worktree}`
    expect(s.plugins.map((p) => p.name)).toEqual(['git'])
    expect(s.candidates.map((c) => c.id)).toContain(id)
    expect(objections(s)).toEqual([['refuse', 'orca-unreachable']])
    const receipt = await clean(plan(s, { select: [id] }), plugins, ctx)
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped).toEqual([expect.objectContaining({ id, reason: 'blocked' })])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(orca.calls()).toEqual([])
  })

  test('a worktree elsewhere is left to git, as when Orca cannot be asked', async () => {
    const fx = fixture()
    const orca = fakeOrca([{ path: fx.worktree }])
    const s = await survey([fx.git, orcaPlugin({ orca: orca.orca })], fakeHome(fx.ctx))
    expect(objections(s)).toEqual([])
    expect(orca.calls()).toEqual([])
  })

  test('a plan made with Orca running keeps the worktree it manages: clean refuses it, and asks Orca nothing', async () => {
    const fx = fixture()
    const orca = fakeOrca([{ path: fx.worktree }])
    const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
    const made = await survey(plugins, fx.ctx)
    expect(objections(made)).toEqual([['note', 'orca-managed']])
    const id = `worktree:${fx.worktree}`
    const p = plan(made, { select: [id] })
    const asked = orca.calls().length
    const receipt = await clean(p, plugins, fakeHome(fx.ctx))
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped).toEqual([
      {
        id,
        reason: 'blocked',
        detail:
          'orca objected to it in the plan, and orca was skipped: HOME is not your real home, and this plugin reads state outside it; it still refuses what it can tell without reading outside it',
        explain: expect.objectContaining({
          todo: expect.arrayContaining([
            expect.objectContaining({ flag: 'plugins.orca.outsideHome: true' }),
            // --plugin runs only what it names: this run's git, and orca.
            expect.objectContaining({ flag: '--plugin git,orca' }),
          ]),
        }),
      },
    ])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(orca.calls().length).toBe(asked)
    expect(orca.closed).toEqual([])
    expect(orca.removed).toEqual([])
  })
})

describe('while Orca is installed but not running', () => {
  test('a worktree under its workspaces folder is refused orca-unreachable, and git does not delete it', async () => {
    const fx = fixture('orca/workspaces/repo/wt-a')
    const orca = fakeOrca([], { running: false })
    const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
    const id = `worktree:${fx.worktree}`
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([['refuse', 'orca-unreachable']])
    expect(s.objections.find((o) => o.by === 'orca')!.reason).toMatch(/not running/)
    const receipt = await clean(plan(s, { select: [id] }), plugins, fx.ctx)
    expect(receipt.steps).toEqual([])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(orca.calls().every((c) => c.startsWith('status'))).toBe(true)
  })

  test('a worktree outside its workspaces folder gets no objection, and git removes it', async () => {
    const fx = fixture()
    const orca = fakeOrca([], { running: false })
    const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
    const id = `worktree:${fx.worktree}`
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([])
    const receipt = await clean(plan(s, { select: [id] }), plugins, fx.ctx)
    expect(receipt.steps[0]).toMatchObject({ id, result: 'ok' })
    expect(existsSync(fx.worktree)).toBe(false)
    expect(orca.calls().every((c) => c.startsWith('status'))).toBe(true)
  })
})

describe('while Orca status cannot be read', () => {
  const how = {
    exit: 'a non-zero exit',
    garbage: 'output that is not JSON',
    slow: 'no answer within a limit below that of detect',
  }
  for (const failStatus of ['exit', 'garbage', 'slow'] as const) {
    test(`with ${how[failStatus]}, a worktree under its workspaces folder is refused orca-unreachable, and git does not delete it`, async () => {
      const fx = fixture('orca/workspaces/repo/wt-a')
      const orca = fakeOrca([], { failStatus })
      const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
      const id = `worktree:${fx.worktree}`
      const s = await survey(plugins, fx.ctx)
      expect(s.warnings).toEqual([])
      expect(objections(s)).toEqual([['refuse', 'orca-unreachable']])
      expect(s.objections.find((o) => o.by === 'orca')!.reason).toMatch(
        failStatus === 'slow'
          ? `could not be read (orca status failed: timed out after ${ORCA_STATUS_LIMIT_MS}ms)`
          : /^Orca's status could not be read/,
      )
      expect(ORCA_STATUS_LIMIT_MS).toBeLessThan(HOOK_LIMIT_MS)
      const receipt = await clean(plan(s, { select: [id] }), plugins, fx.ctx)
      expect(receipt.steps).toEqual([])
      expect(existsSync(fx.worktree)).toBe(true)
      expect(orca.calls().every((c) => c.startsWith('status'))).toBe(true)
    })
  }

  test('a worktree outside its workspaces folder gets no objection, and git removes it', async () => {
    const fx = fixture()
    const orca = fakeOrca([], { failStatus: 'exit' })
    const plugins = [fx.git, orcaPlugin({ orca: orca.orca })]
    const id = `worktree:${fx.worktree}`
    const s = await survey(plugins, fx.ctx)
    expect(objections(s)).toEqual([])
    const receipt = await clean(plan(s, { select: [id] }), plugins, fx.ctx)
    expect(receipt.steps[0]).toMatchObject({ id, result: 'ok' })
    expect(existsSync(fx.worktree)).toBe(false)
  })
})

describe('cleaning', () => {
  test('closes the terminals, lets git remove the worktree, then has Orca forget the record', async () => {
    const { fx, orca, plugins } = withOrca((wt) => [{ path: wt, terminals: 2 }])
    const id = `worktree:${fx.worktree}`
    const p = plan(await survey(plugins, fx.ctx), { select: [id], allow: [CLOSE_TERMINALS] })
    const receipt = await clean(p, plugins, { ...fx.ctx, allow: [CLOSE_TERMINALS] })
    expect(receipt.steps[0]).toMatchObject({
      id,
      result: 'ok',
      preparedBy: expect.arrayContaining(['orca']),
    })
    expect(receipt.steps[0]!.notified).toContainEqual({ plugin: 'orca', error: null })
    expect(existsSync(fx.worktree)).toBe(false)
    expect(orca.calls().filter((c) => c.startsWith('terminal') || c.includes('rm'))).toEqual([
      'terminal close',
      'worktree rm',
    ])
    expect(orca.closed).toEqual([`id:repo1::${fx.worktree}`])
    expect(orca.removed).toEqual([`id:repo1::${fx.worktree}`])
  })

  test('open terminals are not closed unless close-terminals is granted', async () => {
    const { fx, orca, plugins } = withOrca((wt) => [{ path: wt, terminals: 1 }])
    const id = `worktree:${fx.worktree}`
    const receipt = await clean(
      plan(await survey(plugins, fx.ctx), { select: [id] }),
      plugins,
      fx.ctx,
    )
    expect(receipt.dropped[0]).toMatchObject({ reason: 'not-allowed' })
    expect(existsSync(fx.worktree)).toBe(true)
    expect(orca.closed).toEqual([])
  })

  test('an agent that starts after the plan stops the worktree before git touches it', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }])
    const id = `worktree:${fx.worktree}`
    const p = plan(await survey(plugins, fx.ctx), { select: [id] })
    const busy = fakeOrca([{ path: fx.worktree, agents: ['working'] }])
    const receipt = await clean(p, [fx.git, orcaPlugin({ orca: busy.orca })], fx.ctx)
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped[0]).toMatchObject({ id, reason: 'blocked' })
    expect(existsSync(fx.worktree)).toBe(true)
    expect(busy.removed).toEqual([])
  })

  test('a failed forget is recorded in the receipt and does not undo the removal', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }], { failRm: true })
    const id = `worktree:${fx.worktree}`
    const receipt = await clean(
      plan(await survey(plugins, fx.ctx), { select: [id] }),
      plugins,
      fx.ctx,
    )
    expect(receipt.steps[0]).toMatchObject({ result: 'ok' })
    expect(receipt.steps[0]!.notified[0]!.error).toMatch(/archive hook failed/)
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('a record Orca had already let go is recorded as not tracked, not as an error', async () => {
    const { fx, plugins } = withOrca((wt) => [{ path: wt }], { rmNotFound: true })
    const id = `worktree:${fx.worktree}`
    const receipt = await clean(
      plan(await survey(plugins, fx.ctx), { select: [id] }),
      plugins,
      fx.ctx,
    )
    expect(receipt.steps[0]).toMatchObject({ result: 'ok' })
    expect(receipt.steps[0]!.notified).toEqual([
      {
        plugin: 'orca',
        error: null,
        outcome: 'not-tracked',
        text: 'Orca no longer had a record of it',
      },
    ])
  })

  test('never asks Orca to remove a record whose directory still exists', async () => {
    const fx = fixture()
    const orca = fakeOrca([{ path: fx.worktree }])
    const plugin = orcaPlugin({ orca: orca.orca })
    const c = (await survey([fx.git], fx.ctx)).candidates.find(
      (x) => x.id === `worktree:${fx.worktree}`,
    )!
    plugin.prepare!(c, fx.ctx)
    expect(() => plugin.deleted!(c, fx.ctx)).toThrow(/still exists/)
    expect(orca.removed).toEqual([])
  })
})

describe('records whose directory is gone', () => {
  test('the plugin keeps the contract over them', async () => {
    const gone = join(tmpdir(), 'orca-gone-worktree')
    const o = fakeOrca([{ path: gone }, { path: tmpdir(), main: true }])
    expect(
      await contractSuite(orcaPlugin({ orca: o.orca }), { cwd: tmpdir(), outsideHome: ['orca'] }),
    ).toEqual([])
    expect(o.removed).toEqual([])
  })

  test('are their own ref candidates, held for a pick, and deleted through orca worktree rm', async () => {
    const gone = join(tmpdir(), 'orca-gone-worktree')
    const o = fakeOrca([{ path: gone }, { path: tmpdir(), main: true }])
    const plugin = orcaPlugin({ orca: o.orca })
    const ctx: Ctx = fakeContext({ cwd: tmpdir(), targets: [], outsideHome: ['orca'] })
    const s = await survey([plugin], ctx)
    expect(s.candidates.map((c) => [c.id, c.kind, c.held, c.ref, c.at, c.path])).toEqual([
      [`orca-record:${gone}`, 'orca-record', true, `repo1::${gone}`, gone, undefined],
    ])
    // A ref has no folder for the core to check, so no target holds it and none needs to.
    expect(s.objections).toEqual([])
    const receipt = await clean(plan(s, { pick: [`orca-record:${gone}`] }), [plugin], ctx)
    expect(receipt.steps[0]).toMatchObject({ result: 'ok' })
    expect(o.removed).toEqual([`id:repo1::${gone}`])
  })
})

describe('what a delete of a record came to', () => {
  const gone = join(tmpdir(), 'orca-gone-worktree')
  const ctx: Ctx = fakeContext({ cwd: tmpdir(), targets: [], outsideHome: ['orca'] })
  const deleteOne = async (over: Parameters<typeof fakeOrca>[1]) => {
    const o = fakeOrca([{ path: gone }, { path: tmpdir(), main: true }], over)
    const plugin = orcaPlugin({ orca: o.orca })
    const s = await survey([plugin], ctx)
    return (await clean(plan(s, { pick: [`orca-record:${gone}`] }), [plugin], ctx)).steps[0]!
  }

  test('a forgotten record is removed', async () => {
    expect(await deleteOne({})).toMatchObject({ result: 'ok', outcome: 'removed' })
  })

  test('one Orca says it has no record of, and no longer lists, is already gone', async () => {
    expect(await deleteOne({ rmNotFoundGone: true })).toMatchObject({
      result: 'ok',
      outcome: 'already-gone',
      delete: `Orca no longer lists ${gone}`,
    })
  })

  test('one Orca says it has no record of but still lists fails, with what Orca said', async () => {
    expect(await deleteOne({ rmNotFound: true })).toMatchObject({
      result: 'failed',
      error: expect.stringContaining('no worktree matches the selector'),
    })
  })
})

describe('explanations', () => {
  const ctx: Ctx = fakeContext({ cwd: tmpdir(), targets: [], outsideHome: ['orca'] })

  test('the legend covers every code it raises, and each objection carries an explanation', async () => {
    const surveys = [
      withOrca((wt) => [{ path: wt, terminals: 2, unverifiable: 1, agents: ['working'] }]),
      withOrca((wt) => [{ path: wt }], { failPs: true }),
    ]
    const all = []
    for (const t of surveys) all.push(...(await survey(t.plugins, t.fx.ctx)).objections)
    const offline = fixture('orca/workspaces/wt1')
    const home = {
      ...offline.ctx,
      home: mkdtempSync(join(tmpdir(), 'orca-home-')),
      accountHome: mkdtempSync(join(tmpdir(), 'orca-account-')),
      outsideHome: [],
    }
    const o = fakeOrca([{ path: offline.worktree }])
    all.push(...(await survey([offline.git, orcaPlugin({ orca: o.orca })], home)).objections)
    const mine = all.filter((x) => x.by === 'orca')
    expect(new Set(mine.map((x) => x.code))).toEqual(
      new Set([
        'orca-managed',
        'orca-agent-active',
        'orca-terminal-unverifiable',
        CLOSE_TERMINALS,
        'orca-unreachable',
      ]),
    )
    for (const x of mine) {
      expect(ORCA_LEGEND[x.code], x.code).toBeDefined()
      expect(x.explain, x.code).toBeDefined()
    }
    // Each cause of orca-unreachable says what to do about that cause.
    const unreachable = mine.filter((x) => x.code === 'orca-unreachable').map((x) => x.explain!)
    expect(unreachable.map((x) => x.title)).toEqual([
      ORCA_LEGEND['orca-unreachable:list']!.title,
      ORCA_LEGEND['orca-unreachable:offline']!.title,
    ])
    expect(unreachable[1]!.todo?.map((t) => t.flag)).toEqual([
      'plugins.orca.outsideHome: true',
      '--plugin git,orca',
    ])
    expect(
      mine.find((x) => x.code === CLOSE_TERMINALS)!.explain!.todo?.map((t) => t.flag),
    ).toContain(`--allow ${CLOSE_TERMINALS}`)
  })

  test('a gone record is held with why and the pick that runs it', async () => {
    const gone = join(tmpdir(), 'orca-gone-worktree')
    const o = fakeOrca([{ path: gone }])
    const [c] = (await survey([orcaPlugin({ orca: o.orca })], ctx)).candidates
    expect(c!.heldBecause).toMatchObject({
      title: ORCA_LEGEND['held:record']!.title,
      why: expect.stringContaining(gone),
      todo: [expect.objectContaining({ flag: `--pick orca-record:${gone}` })],
    })
  })

  test('a note says what it means and what to do', async () => {
    const down = fakeOrca([], { running: false })
    const s = await survey([orcaPlugin({ orca: down.orca })], ctx)
    expect(s.noteExplain.orca).toMatchObject({
      title: ORCA_LEGEND['note:down']!.title,
      why: 'Orca is installed but not running',
    })
    const odd = fakeOrca([], { failStatus: 'garbage' })
    const t = await survey([orcaPlugin({ orca: odd.orca })], ctx)
    expect(t.noteExplain.orca?.title).toBe(ORCA_LEGEND['note:status']!.title)
  })

  test('a refusal at prepare time carries its explanation', async () => {
    const { fx } = withOrca((wt) => [{ path: wt, agents: ['working'] }])
    const busy = fakeOrca([{ path: fx.worktree, agents: ['working'] }])
    const c = (await survey([fx.git], fx.ctx)).candidates.find(
      (x) => x.id === `worktree:${fx.worktree}`,
    )!
    let thrown: unknown
    try {
      orcaPlugin({ orca: busy.orca }).prepare!(c, fx.ctx)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toMatchObject({
      message: `an agent is now at work in ${fx.worktree} in Orca`,
      explain: { title: ORCA_LEGEND['fail:agent-now']!.title },
    })
  })
})

describe('parseRecords', () => {
  test('keeps git workspaces with a path and an id, and reads counts and agent states', () => {
    const rows = parseRecords({
      worktrees: [
        { workspaceKind: 'folder', worktreeId: 'f', path: '/f' },
        { worktreeId: 'r::/a', path: '/a', liveTerminalCount: 3, agents: [{ state: 'idle' }, {}] },
        { path: '/no-id' },
        'junk',
      ],
    })
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'r::/a',
        path: '/a',
        terminals: 3,
        agents: ['idle', 'unknown'],
      }),
    ])
    expect(parseRecords(null)).toEqual([])
  })
})
