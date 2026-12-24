import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { shellJoin, spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import { REMOVAL_CODES, RISKS, type Kind } from '@osdlc/repo-cleaner'

import {
  BUILT_IN_PLUGINS,
  DEFAULT_SELECTION,
  FatalRun,
  HOOK_LIMIT_MS,
  PLUGIN_API,
  ReceiptSchema,
  cargoPlugin,
  clean,
  decide,
  gitDefinitionWith,
  gitPlugin,
  inspect,
  plan,
  pluginKit,
  summarize,
  survey,
  type Ctx,
  type DeleteResult,
  type GitPluginOptions,
  type Plugin,
} from '../src/index.ts'
import { explanationOf, shellQuote, shellWords } from '../src/explain.ts'
import { GIT_LEGEND, costOf, refusalKey } from '../src/git.ts'
import { planView } from '../src/view.ts'
import { contractSuite, fakeContext, fakeRunner } from '../src/testing.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

const sh = (cwd: string, args: string[]): string =>
  new Git(cwd, { env: { ...IDENTITY } }).rawChecked(args).stdout.trim()

const idle = { alive: () => false, holders: () => [] }

/** A repository whose `wt-branch` is merged and checked out in a clean worktree, plus one unmerged branch. */
function fixture() {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  sh(root, ['checkout', '-q', '-b', 'unmerged'])
  sh(root, ['commit', '--allow-empty', '-m', 'wip'])
  sh(root, ['checkout', '-q', 'main'])
  const worktree = join(pair.parent, 'wt-a')
  sh(root, ['worktree', 'add', '-q', '-b', 'wt-branch', worktree, 'main'])
  sh(worktree, ['commit', '--allow-empty', '-m', 'feat'])
  sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge wt-branch', 'wt-branch'])
  sh(root, ['push', '-q', 'origin', 'main'])
  const ctx: Ctx = fakeContext({ cwd: root, targets: [root] })
  const plugin = gitPlugin({
    probe: idle,
    sweep: { remotes: [''], offline: true, provider: 'none' },
  })
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree), ctx, plugin }
}

/** The git plugin of `fixture`, archiving. */
const archiving = () =>
  gitPlugin({
    probe: idle,
    archive: {},
    sweep: { remotes: [''], offline: true, provider: 'none' },
  })

/** A plugin that acts on every candidate in `prepare`, as orca does, and records which. */
function acting(act: (id: string) => void = () => {}): Plugin & { prepared: string[] } {
  const prepared: string[] = []
  return {
    name: 'acting',
    detect: () => true,
    prepare: (c) => {
      prepared.push(c.id)
      act(c.id)
    },
    prepared,
  }
}

/** The archive branches on the remote, each with its parents after the first. */
const archives = (bare: string): string[][] =>
  sh(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/archive/'])
    .split('\n')
    .filter((ref) => ref !== '')
    .map((ref) => sh(bare, ['log', '-1', '--format=%P', ref]).split(' ').slice(1))

const branches = (root: string): string => sh(root, ['branch', '--format=%(refname:short)'])

describe('the git plugin', () => {
  test('keeps the contract', async () => {
    const fx = fixture()
    expect(await contractSuite(fx.plugin, fx.ctx)).toEqual([])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('looks no pull request up for local rows, on github.com too, unless its caller names a provider', async () => {
    const fx = fixture()
    const real = spawnRunner('git')
    const git: CommandRunner = {
      run: (argv, o) =>
        argv.includes('get-url')
          ? { exitCode: 0, stdout: 'https://github.com/acme/app.git\n', stderr: '' }
          : real.run(argv, o),
    }
    const calls: string[] = []
    const gh: CommandRunner = {
      run: (argv) => {
        calls.push(argv.join(' '))
        return { exitCode: 1, stdout: '', stderr: 'not signed in' }
      },
    }
    const found = async (sweep: NonNullable<GitPluginOptions['sweep']> = {}) =>
      (await survey([gitPlugin({ probe: idle, git, gh, sweep })], fx.ctx)).candidates.map(
        (c) => c.name,
      )
    expect(await found()).toContain('unmerged')
    expect(calls).toEqual([])
    // Remote branches keep repo-cleaner's default: an open pull request holds one.
    await found({ remotes: [''], offline: true })
    expect(calls).toContain('--version')
    calls.length = 0
    await found({ provider: 'github' })
    expect(calls).toContain('--version')
  })

  test('gitDefinitionWith builds the plugin with its options, copied when the definition is made', async () => {
    const fx = fixture()
    const sweep = { only: ['worktree' as Kind] }
    const git = gitDefinitionWith({ probe: idle, sweep })
    expect(git.name).toBe(BUILT_IN_PLUGINS[0]!.name)
    expect(git.api).toBe(PLUGIN_API)
    sweep.only = ['branch']
    const plugin = git.create({ settings: {}, env: {}, kit: pluginKit(git.name) })
    const s = await survey([plugin], fx.ctx)
    expect(s.candidates.map((c) => c.id)).toEqual([`worktree:${fx.worktree}`])
  })

  test('gitPlugin and gitDefinitionWith copy their options, lists and archive included', async () => {
    for (const build of [
      (opts: GitPluginOptions) => {
        const plugin = gitPlugin(opts)
        return () => plugin
      },
      (opts: GitPluginOptions) => {
        const def = gitDefinitionWith(opts)
        return () => def.create({ settings: {}, env: {}, kit: pluginKit(def.name) })
      },
    ]) {
      const fx = fixture()
      writeFileSync(join(fx.worktree, 'notes.txt'), 'kept in the archive')
      const only: Kind[] = ['worktree']
      const remotes: string[] = []
      const exclude: string[] = []
      const sweep = { only, remotes }
      const made = build({ probe: idle, sweep, archive: { exclude } })
      only.push('branch')
      remotes.push('no-such-remote')
      exclude.push('notes.txt')
      const plugin = made()
      const s = await survey([plugin], fx.ctx)
      expect(s.warnings).toEqual([])
      expect(s.candidates.map((c) => c.id)).toEqual([`worktree:${fx.worktree}`])
      // The archive is made in prepare, which a delete needs first.
      const allowed = { ...fx.ctx, allow: ['discard-archived'] }
      await plugin.prepare!(s.candidates[0]!, allowed)
      await plugin.delete!(s.candidates[0]!, allowed)
      expect(existsSync(fx.worktree)).toBe(false)
      const archived = sh(fx.root, ['ls-remote', 'origin', 'refs/heads/archive/*']).split(/\s+/)[0]!
      sh(fx.root, ['fetch', '-q', 'origin', archived])
      expect(sh(fx.root, ['log', '-m', '--format=', '--name-only', archived])).toMatch(/notes\.txt/)
    }
  })

  test('proposes worktrees and branches, objects with their risks, and a freed branch requires its worktree', async () => {
    const fx = fixture()
    const s = await survey([fx.plugin], fx.ctx)
    const byId = new Map(s.candidates.map((c) => [c.id, c]))
    const branchId = `branch:${realpathSync(fx.root)}:wt-branch`
    expect(byId.get(branchId)?.requires).toEqual([`worktree:${fx.worktree}`])
    // A branch is a ref in its repository, not a path.
    expect(byId.get(branchId)).toMatchObject({ ref: 'wt-branch', at: realpathSync(fx.root) })
    expect(byId.get(branchId)?.path).toBeUndefined()
    // The worktree sits beside the target, not in it: a linked checkout of it is held to it.
    expect(s.objections.filter((o) => o.code === 'outside-roots')).toEqual([])
    expect(byId.get(`worktree:${fx.worktree}`)).toMatchObject({ owner: 'git' })
    expect(byId.get(`worktree:${fx.worktree}`)?.held).toBeUndefined()
    const unmerged = [...byId.values()].find((c) => c.ref === 'unmerged')!
    expect(s.objections).toContainEqual(
      expect.objectContaining({
        by: 'git',
        candidate: unmerged.id,
        level: 'protest',
        code: 'abandon-unmerged',
      }),
    )
  })

  test('work no remote holds is lost; merged, clean and stale rows say no cost', async () => {
    const fx = fixture()
    sh(fx.root, ['branch', 'merged', 'main'])
    // Unmerged, but its tip is on a remote branch, or on another local branch.
    sh(fx.root, ['checkout', '-q', '-b', 'pushed', 'main'])
    sh(fx.root, ['commit', '--allow-empty', '-m', 'pushed'])
    sh(fx.root, ['push', '-q', 'origin', 'pushed'])
    sh(fx.root, ['checkout', '-q', '-b', 'feat', 'main'])
    sh(fx.root, ['commit', '--allow-empty', '-m', 'feat'])
    sh(fx.root, ['checkout', '-q', '-b', 'other', 'main'])
    sh(fx.root, ['merge', '-q', '--no-ff', '-m', 'Merge feat', 'feat'])
    sh(fx.root, ['checkout', '-q', 'main'])
    const base = dirname(fx.worktree)
    const dirty = join(base, 'wt-dirty')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'wt-dirty', dirty, 'main'])
    writeFileSync(join(dirty, 'wip.txt'), 'wip\n')
    const ahead = join(base, 'wt-ahead')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'wt-ahead', ahead, 'main'])
    sh(ahead, ['commit', '--allow-empty', '-m', 'ahead'])
    const gone = join(base, 'wt-gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'wt-gone', gone, 'main'])
    rmSync(gone, { recursive: true })
    const s = await survey([fx.plugin], fx.ctx)
    const root = realpathSync(fx.root)
    const cost = (id: string) => {
      const c = s.candidates.find((x) => x.id === id)
      expect(c, id).toBeDefined()
      return c!.costDescription
    }
    expect(cost(`branch:${root}:unmerged`)).toBe('lost')
    expect(cost(`worktree:${dirty}`)).toBe('lost')
    expect(cost(`worktree:${ahead}`)).toBe('lost')
    expect(cost(`branch:${root}:merged`)).toBeUndefined()
    expect(cost(`branch:${root}:pushed`)).toBeUndefined()
    expect(cost(`branch:${root}:feat`)).toBeUndefined()
    // The remote branch's tip is on the local branch.
    expect(cost(`remote:${root}:origin/pushed`)).toBeUndefined()
    // Its merge commit is on no other ref.
    expect(cost(`branch:${root}:other`)).toBe('lost')
    expect(cost(`worktree:${fx.worktree}`)).toBeUndefined()
    expect(cost(`worktree:${gone}`)).toBeUndefined()
    // Held, and protested by its own risk alone, which names the loss.
    const lost = s.candidates.filter((c) => c.costDescription === 'lost')
    expect(lost.map((c) => c.id).sort()).toEqual(
      [
        `branch:${root}:other`,
        `branch:${root}:unmerged`,
        `worktree:${ahead}`,
        `worktree:${dirty}`,
      ].sort(),
    )
    for (const c of lost) {
      expect(c.held).toBe(true)
      const own = s.objections.filter((o) => o.candidate === c.id && o.level === 'protest')
      expect(own.map((o) => [o.by, o.coversLoss])).toEqual([['git', true]])
    }
    expect(s.objections.filter((o) => o.code === 'discard-user-data')).toEqual([])
    // Not lost, and still needing abandon-unmerged by name.
    expect(s.objections).toContainEqual(
      expect.objectContaining({ candidate: `branch:${root}:pushed`, code: 'abandon-unmerged' }),
    )
  })

  test('costOf: only the risks that drop work no remote holds are lost, unless another ref holds the tip', () => {
    const wt = { kind: 'worktree' as const }
    const br = { kind: 'branch' as const }
    expect(costOf({ ...wt, risks: [] })).toBeUndefined()
    expect(costOf({ ...br, risks: ['confirm-open-pr'] })).toBeUndefined()
    expect(costOf({ ...br, risks: ['abandon-unmerged'] })).toBe('lost')
    expect(costOf({ ...wt, risks: ['discard-changes'] })).toBe('lost')
    expect(costOf({ ...br, risks: ['abandon-unmerged', 'confirm-open-pr'] })).toBe('lost')
    expect(costOf({ ...br, risks: ['abandon-unmerged'] }, true)).toBeUndefined()
    // Not known is not held.
    expect(costOf({ ...br, risks: ['abandon-unmerged'] }, null)).toBe('lost')
    // A worktree's files are not on any ref.
    expect(costOf({ ...wt, risks: ['discard-changes'] }, true)).toBe('lost')
  })

  test('cleans a worktree, then the branch it freed, through one receipt', async () => {
    const fx = fixture()
    const dir = mkdtempSync(join(tmpdir(), 'hc-receipt-'))
    const receiptPath = join(dir, 'receipt.json')
    const s = await survey([fx.plugin], fx.ctx)
    const pick = [`worktree:${fx.worktree}`, `branch:${realpathSync(fx.root)}:wt-branch`]
    const receipt = await clean(plan(s, { select: pick }), [fx.plugin], fx.ctx, { receiptPath })
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual(pick.map((id) => [id, 'ok']))
    expect(receipt.steps[0]).toMatchObject({
      delete: "removed the worktree folder and git's record of it",
      outcome: 'removed',
      freed: expect.any(Number),
    })
    expect(receipt.steps[1]).toMatchObject({
      delete: 'deleted branch wt-branch',
      outcome: 'removed',
    })
    expect(existsSync(fx.worktree)).toBe(false)
    expect(branches(fx.root)).not.toContain('wt-branch')
    expect(branches(fx.root)).toContain('unmerged')
    expect(ReceiptSchema.parse(JSON.parse(readFileSync(receiptPath, 'utf8'))).status).toBe(
      'complete',
    )
  })

  test('prunes a worktree whose folder is gone, or left without its .git, registered outside a target that is a folder of repositories', async () => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-away-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const gone = join(away, 'gone')
    const left = join(away, 'left')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone', gone, 'main'])
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'left', left, 'main'])
    rmSync(gone, { recursive: true })
    rmSync(join(left, '.git'))
    // The target holds the repository and is not one itself.
    const ctx = fakeContext({ cwd: fx.root, targets: [dirname(fx.root)] })
    const s = await survey([fx.plugin], ctx)
    // The gone one first: the prune of the one left would also drop it.
    const ids = [`worktree:${gone}`, `worktree:${left}`]
    expect(s.candidates.map((c) => c.id)).toEqual(expect.arrayContaining(ids))
    expect(s.objections.filter((o) => o.code === 'outside-roots')).toEqual([])
    expect(s.warnings).toEqual([])
    const receipt = await clean(plan(s, { select: ids }), [fx.plugin], ctx)
    expect(receipt.steps.map((x) => [x.id, x.result, x.error])).toEqual(
      ids.map((id) => [id, 'ok', null]),
    )
    expect(sh(fx.root, ['worktree', 'list', '--porcelain'])).not.toContain(away)
    // A prune leaves the folder.
    expect(existsSync(left)).toBe(true)
  })

  test('declares no root for a gone worktree of a repository a target is in, which the core counts already', async () => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-away-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const gone = join(away, 'gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone', gone, 'main'])
    rmSync(gone, { recursive: true })
    const s = await survey([fx.plugin], fx.ctx)
    expect(s.candidates.map((c) => c.id)).toContain(`worktree:${gone}`)
    expect(s.objections.filter((o) => o.code === 'outside-roots')).toEqual([])
    expect(s.warnings).toEqual([])
    expect(s.roots.git).toEqual([])
  })

  test("inspect after a survey declares no root for the survey's gone worktree", async () => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-away-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const gone = join(away, 'gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone', gone, 'main'])
    rmSync(gone, { recursive: true })
    const ctx = fakeContext({ cwd: fx.root, targets: [dirname(fx.root)] })
    expect((await survey([fx.plugin], ctx)).roots.git).toEqual([gone])
    const git = (await inspect([fx.plugin], ctx)).plugins.find((p) => p.name === 'git')!
    expect(git.roots).toEqual([])
    expect(git.selfRoots).toEqual([])
  })

  test('with no gone worktree, as before discover, roots reads no target, so git is not run for each', async () => {
    const fx = fixture()
    let read = 0
    const targets = new Proxy([fx.root], {
      get: (t, k, r) => (read++, Reflect.get(t, k, r)),
    })
    expect(await fx.plugin.roots!({ ...fx.ctx, targets })).toEqual([])
    expect(read).toBe(0)
  })

  test('an unmerged branch needs abandon-unmerged granted by name, and nothing more', async () => {
    const fx = fixture()
    const unmerged = (await survey([fx.plugin], fx.ctx)).candidates.find(
      (c) => c.ref === 'unmerged',
    )!
    const p = plan(await survey([fx.plugin], fx.ctx), { select: [unmerged.id] })
    expect((await clean(p, [fx.plugin], fx.ctx)).dropped[0]).toMatchObject({
      reason: 'not-allowed',
    })
    // Lost, but its own protest names the loss: no discard-user-data besides.
    expect(unmerged.costDescription).toBe('lost')
    const allow = ['abandon-unmerged']
    const granted = { ...fx.ctx, allow }
    const receipt = await clean({ ...p, allow }, [fx.plugin], granted)
    expect(receipt.steps[0]!.result).toBe('ok')
    expect(branches(fx.root)).not.toContain('unmerged')
  })

  test('a merged worktree whose target/ is unmeasured is kept, naming the target/ and --allow unmeasured', async () => {
    const fx = fixture()
    // Ignored, as a Rust checkout's .gitignore has it, so the worktree stays clean.
    appendFileSync(join(fx.root, '.git', 'info', 'exclude'), 'target/\n')
    const target = join(fx.worktree, 'target')
    const old = new Date(Date.now() - 48 * 3_600_000)
    for (const [file, body] of [
      ['CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55'],
      [join('debug', '.fingerprint', 'a', 'lib-a'), 'x'],
    ] as const) {
      mkdirSync(join(target, file, '..'), { recursive: true })
      writeFileSync(join(target, file), body)
      utimesSync(join(target, file), old, old)
    }
    const cargoBin = fakeRunner({
      cargo: { 'config get build.incremental': { stdout: 'build.incremental = true\n' } },
    })
    // A budget clock a minute later at every read, so the walk runs out of its budget.
    let t = 0
    const slow = cargoPlugin({ clock: () => (t += 60_000), probe: idle, ...cargoBin })
    const s = await survey([fx.plugin, slow], fx.ctx)
    const tree = `worktree:${fx.worktree}`
    const art = `artifact:${target}`
    const branch = `branch:${realpathSync(fx.root)}:wt-branch`
    expect(s.candidates.find((c) => c.id === art)?.unmeasured).toBe(true)
    expect(s.candidates.find((c) => c.id === tree)?.requires).toEqual([art])

    const d = decide(s.candidates, s.objections, DEFAULT_SELECTION, [])
    expect(d.run.map((c) => c.id)).not.toContain(tree)
    const why = `requires ${art}, which needs --allow unmeasured`
    expect(d.dropped).toMatchObject([
      { id: tree, reason: 'blocked', detail: why },
      { id: branch, reason: 'blocked', detail: `requires ${tree}, which is blocked: ${why}` },
    ])

    const allowed = { ...fx.ctx, allow: ['unmeasured'] }
    const receipt = await clean(plan(s, { allow: ['unmeasured'] }), [fx.plugin, slow], allowed)
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [art, 'ok'],
      [tree, 'ok'],
      [branch, 'ok'],
    ])
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('a failed archive push throws FatalRun, which stops the run', async () => {
    const fx = fixture()
    sh(fx.root, ['remote', 'set-url', 'origin', '/nonexistent/remote.git'])
    sh(fx.root, ['config', 'remote.origin.pushurl', '/nonexistent/remote.git'])
    const plugin = archiving()
    const s = await survey([plugin], fx.ctx)
    const target = s.candidates.find((c) => c.ref === 'unmerged')!
    const allow = { ...fx.ctx, allow: ['abandon-unmerged', 'discard-archived'] }
    expect(() => plugin.prepare!(target, allow)).toThrow(FatalRun)
    expect(() => plugin.delete!(target, allow)).toThrow('was not prepared')
    expect(branches(fx.root)).toContain('unmerged')
  })

  test('a failed archive push stops the run before another plugin acts, and deletes nothing in the repository', async () => {
    const fx = fixture()
    writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
    sh(fx.root, ['branch', 'merged', 'main'])
    sh(fx.root, ['config', 'remote.origin.pushurl', '/nonexistent/remote.git'])
    const plugin = archiving()
    const other = acting()
    const pick = [`branch:${realpathSync(fx.root)}:merged`, `worktree:${fx.worktree}`]
    const allow = ['discard-changes']
    const p = plan(await survey([plugin, other], fx.ctx), { select: pick, allow })
    const receipt = await clean(p, [plugin, other], { ...fx.ctx, allow })
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [pick[0], 'failed'],
      [pick[1], 'skipped'],
    ])
    expect(receipt.steps[0]!.error).toContain('archive failed')
    expect(other.prepared).toEqual([])
    expect(branches(fx.root)).toContain('merged')
    expect(readFileSync(join(fx.worktree, 'wip.txt'), 'utf8')).toBe('wip\n')
  })

  test('a run archives a repository once, and a commit two candidates hold once', async () => {
    const fx = fixture()
    sh(fx.worktree, ['commit', '--allow-empty', '-m', 'more'])
    sh(fx.root, ['branch', 'copy', 'unmerged'])
    const plugin = archiving()
    const of = (name: string) => `branch:${realpathSync(fx.root)}:${name}`
    const pick = [`worktree:${fx.worktree}`, of('unmerged'), of('copy')]
    const tips = ['wt-branch', 'unmerged'].map((b) => sh(fx.root, ['rev-parse', b]))
    const allow = ['abandon-unmerged']
    const p = plan(await survey([plugin], fx.ctx), { select: pick, allow })
    const receipt = await clean(p, [plugin], { ...fx.ctx, allow })
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual(pick.map((id) => [id, 'ok']))
    expect(receipt.steps.every((x) => x.delete!.includes('refs/heads/archive/'))).toBe(true)
    expect(archives(fx.bare)).toEqual([tips])
  })

  test('only what the run deletes is archived', async () => {
    const fx = fixture()
    writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
    const plugin = archiving()
    const pick = [`branch:${realpathSync(fx.root)}:unmerged`]
    const tip = sh(fx.root, ['rev-parse', 'unmerged'])
    const allow = ['abandon-unmerged', 'discard-changes']
    const p = plan(await survey([plugin], fx.ctx), { select: pick, allow })
    expect((await clean(p, [plugin], { ...fx.ctx, allow })).status).toBe('complete')
    expect(archives(fx.bare)).toEqual([[tip]])
  })

  test('a worktree changed since the archive fails before another plugin acts on it, and stays', async () => {
    const fx = fixture()
    writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
    const plugin = archiving()
    // The branch is first, so the archive of both is already pushed when this writes.
    const other = acting(() => writeFileSync(join(fx.worktree, 'late.txt'), 'late\n'))
    const pick = [`branch:${realpathSync(fx.root)}:unmerged`, `worktree:${fx.worktree}`]
    const allow = ['abandon-unmerged', 'discard-changes']
    const p = plan(await survey([plugin, other], fx.ctx), { select: pick, allow })
    const receipt = await clean(p, [plugin, other], { ...fx.ctx, allow })
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [pick[0], 'ok'],
      [pick[1], 'failed'],
    ])
    expect(receipt.steps[1]!.error).toContain('changed since it was archived')
    expect(other.prepared).toEqual([pick[0]])
    expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
  })

  test('a worktree another plugin changes in its own prepare is not deleted', async () => {
    const fx = fixture()
    writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
    const plugin = archiving()
    const other = acting(() => writeFileSync(join(fx.worktree, 'late.txt'), 'late\n'))
    const allow = ['discard-changes']
    const p = plan(await survey([plugin, other], fx.ctx), {
      select: [`worktree:${fx.worktree}`],
      allow,
    })
    const receipt = await clean(p, [plugin, other], { ...fx.ctx, allow })
    expect(receipt.steps[0]).toMatchObject({ result: 'failed' })
    expect(receipt.steps[0]!.error).toContain('changed since it was archived')
    expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
  })

  test('without ctx.run, each prepare archives what the last archive does not hold', async () => {
    const fx = fixture()
    sh(fx.root, ['branch', 'other', 'unmerged'])
    sh(fx.root, ['checkout', '-q', 'other'])
    sh(fx.root, ['commit', '--allow-empty', '-m', 'other wip'])
    sh(fx.root, ['checkout', '-q', 'main'])
    const plugin = archiving()
    const ctx = { ...fx.ctx, allow: ['abandon-unmerged'] }
    const found = (await survey([plugin], ctx)).candidates
    for (const name of ['unmerged', 'other']) {
      const c = found.find((x) => x.id === `branch:${realpathSync(fx.root)}:${name}`)!
      expect(plugin.prepare!(c, ctx)).toContain('refs/heads/archive/')
      expect((plugin.delete!(c, ctx) as DeleteResult).text).toContain('refs/heads/archive/')
    }
    expect(branches(fx.root)).not.toContain('other')
    expect(archives(fx.bare)).toHaveLength(2)
  })

  test('a push that takes longer than the default hook limit is still prepared, and named in the receipt', async () => {
    const fx = fixture()
    const real = spawnRunner('git')
    // The clock jumps past the default limit while the push runs, as a slow remote would make it.
    const git: CommandRunner = {
      binary: 'git',
      run: (argv, o) => {
        const result = real.run(argv, o)
        if (argv.includes('push')) vi.advanceTimersByTime(HOOK_LIMIT_MS + 1)
        return result
      },
    }
    const plugin = gitPlugin({
      git,
      probe: idle,
      archive: {},
      sweep: { remotes: [''], offline: true, provider: 'none' },
    })
    const id = `branch:${realpathSync(fx.root)}:unmerged`
    const allow = ['abandon-unmerged']
    const p = plan(await survey([plugin], fx.ctx), { select: [id], allow })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    cleanups.push(() => vi.useRealTimers())
    const receipt = await clean(p, [plugin], { ...fx.ctx, allow })
    expect(receipt.steps[0]).toMatchObject({ id, result: 'ok', preparedBy: ['git'] })
    expect(receipt.steps[0]!.prepared).toEqual([
      expect.stringMatching(/^git: refs\/heads\/archive\/\S+ lists [0-9a-f]+$/),
    ])
    expect(archives(fx.bare)).toHaveLength(1)
  })

  test('the receipt names the archive a prepare pushed, though the delete then fails', async () => {
    const fx = fixture()
    const plugin = archiving()
    const id = `branch:${realpathSync(fx.root)}:unmerged`
    const failing: Plugin = {
      name: 'failing',
      detect: () => true,
      prepare: (c) => {
        if (c.id === id) throw new Error('will not')
      },
    }
    const allow = ['abandon-unmerged']
    const p = plan(await survey([plugin, failing], fx.ctx), { select: [id], allow })
    const receipt = await clean(p, [plugin, failing], { ...fx.ctx, allow })
    expect(receipt.steps[0]).toMatchObject({ result: 'failed', preparedBy: ['git'] })
    expect(receipt.steps[0]!.prepared).toEqual([
      expect.stringMatching(/^git: refs\/heads\/archive\/\S+ lists [0-9a-f]+$/),
    ])
    expect(branches(fx.root)).toContain('unmerged')
  })

  test("another plugin's candidate inside a worktree is prepared only after the worktree is archived", async () => {
    const fx = fixture()
    writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
    // The plugin names the file through a link; git names the worktree resolved.
    const link = join(mkdtempSync(join(tmpdir(), 'hc-link-')), 'parent')
    symlinkSync(dirname(fx.worktree), link)
    cleanups.push(() => rmSync(dirname(link), { recursive: true, force: true }))
    const plugin = archiving()
    const inside: Plugin = {
      name: 'inside',
      detect: () => true,
      discover: () => [
        {
          id: 'inside:wip',
          kind: 'cache',
          path: join(link, basename(fx.worktree), 'wip.txt'),
          owner: 'inside',
          why: 'a file in the worktree',
          evidence: {},
        },
      ],
      delete: (c) => {
        // The archive already holds the file this deletes.
        expect(archives(fx.bare)).toHaveLength(1)
        rmSync(c.path!)
        return `removed ${c.id}`
      },
    }
    const allow = ['discard-changes']
    const s = await survey([plugin, inside], fx.ctx)
    const p = plan(s, { select: ['inside:wip', `worktree:${fx.worktree}`], allow })
    const receipt = await clean(p, [plugin, inside], { ...fx.ctx, allow })
    expect(receipt.steps[0]).toMatchObject({ id: 'inside:wip', result: 'ok' })
    expect(receipt.steps[0]!.prepared?.[0]).toMatch(/^git: refs\/heads\/archive\//)
    // The worktree no longer matches its archive, so it stays.
    expect(receipt.steps[1]).toMatchObject({
      id: `worktree:${fx.worktree}`,
      result: 'failed',
      error: expect.stringContaining('changed since it was archived'),
    })
    expect(existsSync(fx.worktree)).toBe(true)
    expect(archives(fx.bare)).toHaveLength(1)
  })

  test('with archive, a gone worktree in a repository with no remote is not refused for it', async () => {
    const fx = fixture()
    const wt = join(dirname(fx.worktree), 'wt-gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone', wt, 'main'])
    sh(wt, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', fx.bare, 'sub'])
    sh(join(wt, 'sub'), ['commit', '--allow-empty', '-m', 'only here'])
    // Its git dir keeps the submodule's commit, which no archive could hold.
    rmSync(wt, { recursive: true, force: true })
    sh(fx.root, ['remote', 'remove', 'origin'])
    const s = await survey([archiving()], fx.ctx)
    const codes = s.objections.filter((o) => o.candidate === `worktree:${wt}`).map((o) => o.code)
    expect(codes).toEqual(['abandon-unmerged'])
  })

  test('with archive, unlanded work in a repository with no remote is refused, merged work is not', async () => {
    const fx = fixture()
    sh(fx.root, ['remote', 'remove', 'origin'])
    const plugin = archiving()
    const s = await survey([plugin], fx.ctx)
    const unmerged = s.candidates.find((c) => c.ref === 'unmerged')!
    const noRemote = s.objections.filter((o) => o.code === 'no-remote')
    expect(noRemote.map((o) => [o.candidate, o.level])).toEqual([[unmerged.id, 'refuse']])
  })
})

describe('explanations', () => {
  const BLOCKERS = [
    'locked-worktree',
    'live-process',
    'process-probe-failed',
    'hidden-index-flags',
    'nested-repository',
    'branch-in-other-worktree',
    'submodule-unreadable',
    'worktree-unreadable',
  ]

  test('the legend covers every blocker, risk, hold and failure the plugin raises', () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'git.ts'),
      'utf8',
    )
    const told = [...src.matchAll(/tell(?:Only)?\('([^']+)'/g)].map((m) => m[1]!)
    expect(told.length).toBeGreaterThan(5)
    // `heldBecauseOf` picks these into a variable first, so the scan above does not see them.
    const held = [
      'held:gone',
      'held:work',
      'held:open-pr',
      'held:review',
      'held:squashed-unconfirmed',
      'held:rebased-unconfirmed',
    ]
    for (const key of [...BLOCKERS, ...RISKS, 'no-remote', ...held, ...told]) {
      expect(GIT_LEGEND[key]?.title, key).toBeTruthy()
    }
    expect(gitPlugin().legend).toBe(GIT_LEGEND)
    expect(gitDefinitionWith().legend).toBe(GIT_LEGEND)
  })

  test('a held row says why and how to pick it, with each risk to allow', async () => {
    const fx = fixture()
    const dirty = join(dirname(fx.worktree), 'wt-dirty')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'wt-dirty', dirty, 'main'])
    writeFileSync(join(dirty, 'wip.txt'), 'wip\n')
    const s = await survey([fx.plugin], fx.ctx)
    const held = s.candidates.filter((c) => c.owner === 'git' && c.held === true)
    expect(held.map((c) => c.id)).toContain(`worktree:${dirty}`)
    for (const c of held) {
      expect(c.heldBecause?.title, c.id).toBeTruthy()
      const risks = s.objections
        .filter((o) => o.candidate === c.id && o.level === 'protest')
        .map((o) => ` --allow ${o.code}`)
        .join('')
      expect(c.heldBecause!.todo, c.id).toContainEqual(
        expect.objectContaining({ flag: `--pick ${c.id}${risks}` }),
      )
    }
    const wip = held.find((c) => c.id === `worktree:${dirty}`)!
    expect(wip.heldBecause).toMatchObject({
      title: GIT_LEGEND['held:work']!.title,
      why: expect.stringContaining('1 dirty file'),
    })
    // Every objection is told; a protest on a held row says to pick it and to allow it.
    const own = s.objections.filter((o) => o.by === 'git')
    for (const o of own) expect(o.explain?.title, `${o.candidate} ${o.code}`).toBeTruthy()
    const protest = own.find((o) => o.candidate === wip.id && o.code === 'discard-changes')!
    expect(protest.explain!.why).toBe('1 dirty file.')
    expect(protest.explain!.todo!.map((t) => t.flag)).toEqual(
      expect.arrayContaining([`--pick ${wip.id}`, '--allow discard-changes']),
    )
  })

  /**
   * `fixture` plus work whose patches match `origin/main` but whose content
   * merge-tree does not confirm: main inserts a line after 4 identical lines,
   * each branch inserts it after 3. `squash` does it in three commits (one
   * net change), `rebased` and the worktree `wt-rebased` in one.
   */
  function unconfirmed() {
    const fx = fixture()
    const base = 'z\n'.repeat(8)
    const at = (n: number): string => `${'z\n'.repeat(n)}NEW\n${'z\n'.repeat(8 - n)}`
    const put = (dir: string, file: string, text: string, msg: string): void => {
      writeFileSync(join(dir, file), text)
      sh(dir, ['add', file])
      sh(dir, ['commit', '-q', '-m', msg])
    }
    put(fx.root, 'main.py', base, 'base: main.py')
    for (const b of ['squash', 'rebased', 'wt-rebased']) {
      sh(fx.root, ['checkout', '-q', '-b', b, 'main'])
      put(fx.root, 'main.py', at(3), `${b}: insert NEW`)
      if (b === 'squash') {
        put(fx.root, 'junk.txt', 'throwaway\n', 'squash: junk')
        sh(fx.root, ['rm', '-q', 'junk.txt'])
        sh(fx.root, ['commit', '-q', '-m', 'squash: drop junk'])
      }
    }
    sh(fx.root, ['checkout', '-q', 'main'])
    put(fx.root, 'main.py', at(4), 'main: insert NEW')
    sh(fx.root, ['push', '-q', 'origin', 'main'])
    const wt = join(dirname(fx.worktree), 'wt-rebased')
    sh(fx.root, ['worktree', 'add', '-q', wt, 'wt-rebased'])
    return { ...fx, rebasedWorktree: realpathSync(wt) }
  }

  test('work that looks landed but is not confirmed says so; unmerged work still says it holds work', async () => {
    const fx = unconfirmed()
    const s = await survey([fx.plugin], fx.ctx)
    const by = (id: string) => s.candidates.find((c) => c.id === id)!
    const root = realpathSync(fx.root)
    const squash = by(`branch:${root}:squash`)
    const rebased = by(`branch:${root}:rebased`)
    const wt = by(`worktree:${fx.rebasedWorktree}`)
    const unmerged = by(`branch:${root}:unmerged`)
    expect(squash.heldBecause).toMatchObject({
      title: GIT_LEGEND['held:squashed-unconfirmed']!.title,
      means: GIT_LEGEND['held:squashed-unconfirmed']!.means,
      why: expect.stringContaining('(squashed); content not confirmed by merge-tree'),
    })
    expect(rebased.heldBecause?.title).toBe(GIT_LEGEND['held:rebased-unconfirmed']!.title)
    expect(wt.heldBecause?.title).toBe(GIT_LEGEND['held:rebased-unconfirmed']!.title)
    expect(unmerged.heldBecause?.title).toBe(GIT_LEGEND['held:work']!.title)
    // No claim that it is safe: it still says to check it, then pick it and allow the risk.
    expect(squash.heldBecause!.means).not.toMatch(/safe|nothing is lost/i)
    const sha = sh(fx.root, ['rev-parse', 'squash'])
    expect(squash.heldBecause!.todo).toEqual([
      {
        text: 'Check that origin/main has the changes it shows',
        flag: shellJoin(['git', '-C', root, 'diff', `origin/main...${sha}`]),
      },
      {
        text: 'Pick it and allow what it risks, if you are sure',
        flag: `--pick ${shellQuote(squash.id)} --allow abandon-unmerged`,
      },
    ])
  })

  test('the new explanation changes nothing the plan decides', async () => {
    const fx = unconfirmed()
    const s = await survey([fx.plugin], fx.ctx)
    const root = realpathSync(fx.root)
    const ids = [
      `branch:${root}:squash`,
      `branch:${root}:rebased`,
      `worktree:${fx.rebasedWorktree}`,
      `branch:${root}:unmerged`,
    ]
    // Each is held, lost and protested abandon-unmerged alone, as unmerged work is.
    for (const id of ids) {
      const c = s.candidates.find((x) => x.id === id)!
      expect([c.held, c.costDescription], id).toEqual([true, 'lost'])
      expect(
        s.objections.filter((o) => o.candidate === id).map((o) => [o.by, o.level, o.code]),
        id,
      ).toEqual([['git', 'protest', 'abandon-unmerged']])
    }
    const runs = (pick: string[], allow: string[]): string[] =>
      decide(s.candidates, s.objections, { ...DEFAULT_SELECTION, pick }, allow)
        .run.map((c) => c.id)
        .filter((id) => ids.includes(id))
    expect(runs([], [])).toEqual([])
    expect(runs(ids, [])).toEqual([])
    expect(runs(ids, ['abandon-unmerged']).sort()).toEqual([...ids].sort())
  })

  test('a branch name that is shell code is quoted in every step, so pasting it runs nothing', async () => {
    const fx = fixture()
    const name = 'topic$(id>PWNED)'
    const dir = join(dirname(fx.worktree), 'wt-topic')
    sh(fx.root, ['worktree', 'add', '-q', '-b', name, dir, 'main'])
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'not landed'])
    sh(fx.root, ['worktree', 'remove', dir])
    const s = await survey([fx.plugin], fx.ctx)
    const row = s.candidates.find((c) => c.kind === 'branch' && c.ref === name)!
    expect(row).toBeDefined()
    const view = planView(plan(s))
    const shown = view.groups.flatMap((g) => g.candidates).find((c) => c.id === row.id)!
    const flags = [
      ...(row.heldBecause?.todo ?? []),
      ...s.objections.flatMap((o) => (o.candidate === row.id ? (o.explain?.todo ?? []) : [])),
      ...(shown.explain?.todo ?? []),
    ].flatMap((t) => (t.flag === undefined ? [] : [t.flag]))
    const picks = flags.filter((f) => f.includes('--pick'))
    expect(picks.length).toBeGreaterThan(0)
    // Pasted into a POSIX shell, each step is the words it shows and runs nothing.
    const paste = mkdtempSync(join(tmpdir(), 'wc-paste-'))
    cleanups.push(() => rmSync(paste, { recursive: true, force: true }))
    for (const f of picks) {
      expect(shellWords(f), f).toContain(row.id)
      const out = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${f}`], {
        cwd: paste,
        encoding: 'utf8',
      })
      expect(out.split('\n'), f).toContain(row.id)
    }
    expect(readdirSync(paste)).toEqual([])
  })

  test('a locked worktree is refused with its own note and the unlock command for its path', async () => {
    const fx = fixture()
    sh(fx.root, ['worktree', 'lock', '--reason', 'in use by a test', fx.worktree])
    const s = await survey([fx.plugin], fx.ctx)
    const id = `worktree:${fx.worktree}`
    const lock = s.objections.find((o) => o.candidate === id && o.code === 'locked-worktree')!
    // The terminal line stays as it was; the explanation carries repo-cleaner's note.
    expect(lock.reason).toBe('blocked: locked-worktree (locked-worktree)')
    expect(lock.explain).toMatchObject({
      title: GIT_LEGEND['locked-worktree']!.title,
      why: expect.stringMatching(/^Locked \(in use by a test\)/),
    })
    expect(lock.explain!.todo).toContainEqual(
      expect.objectContaining({
        flag: shellJoin(['git', '-C', realpathSync(fx.root), 'worktree', 'unlock', fx.worktree]),
      }),
    )
    const row = s.candidates.find((c) => c.id === id)!
    expect(row.heldBecause?.title).toBe(GIT_LEGEND['held:blocked']!.title)
    expect((row.heldBecause!.todo ?? []).some((t) => t.flag?.startsWith('--pick'))).toBe(false)
  })

  test("each of repo-cleaner's refusal codes has its own legend entry, saying what it means and what to do", () => {
    const keys = REMOVAL_CODES.map((code) =>
      refusalKey({ code } as Parameters<typeof refusalKey>[0]),
    )
    expect(new Set(keys).size).toBe(REMOVAL_CODES.length)
    for (const key of keys) {
      expect(GIT_LEGEND[key]?.title, key).toBeTruthy()
      expect(GIT_LEGEND[key]?.means, key).toBeTruthy()
      expect(GIT_LEGEND[key]?.todo?.length, key).toBeGreaterThan(0)
    }
    expect(refusalKey(null)).toBe('fail:git-failed')
  })

  test('a prune that would drop other broken worktrees names them all and the exact command', async () => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-prune-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const [a, b] = [join(away, 'gone-a'), join(away, 'gone-b')]
    // Each folder stays, without its .git: only git worktree prune drops its record.
    for (const at of [a, b]) {
      sh(fx.root, ['worktree', 'add', '-q', '-b', basename(at), at, 'main'])
      rmSync(join(at, '.git'))
    }
    const ctx = fakeContext({ cwd: fx.root, targets: [fx.root, away] })
    const s = await survey([fx.plugin], ctx)
    const receipt = await clean(plan(s, { select: [`worktree:${a}`] }), [fx.plugin], ctx)
    const step = receipt.steps[0]!
    expect(step).toMatchObject({ result: 'failed', error: `refused: pruning would also drop ${b}` })
    expect(step.explain).toEqual({
      title: GIT_LEGEND['fail:prune-drops-others']!.title,
      means: GIT_LEGEND['fail:prune-drops-others']!.means,
      why:
        `This repo (${basename(fx.root)}) has 2 registered worktrees whose folders are missing or broken (git calls them prunable): gone-a and gone-b. ` +
        'Removing one prunes them all, so it stopped. Not in this clean: gone-b.',
      todo: [
        { text: 'To finish: tick all 2 together and clean again' },
        {
          text: 'Or prune them all yourself, then sweep again',
          flag: shellJoin(['git', '-C', realpathSync(fx.root), 'worktree', 'prune']),
        },
      ],
    })
    // Nothing was pruned.
    expect(sh(fx.root, ['worktree', 'list', '--porcelain'])).toContain(b)
  })

  /** The fixture's repository with broken worktrees: `left` ones without their .git, `gone` ones with no folder. */
  const broken = (left: string[], gone: string[] = []) => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-prune-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const at = (name: string): string => join(away, name)
    for (const name of [...left, ...gone]) {
      sh(fx.root, ['worktree', 'add', '-q', '-b', name, at(name), 'main'])
    }
    for (const name of left) rmSync(join(at(name), '.git'))
    for (const name of gone) rmSync(at(name), { recursive: true })
    const ctx = fakeContext({ cwd: fx.root, targets: [fx.root, away] })
    const listed = (): string => sh(fx.root, ['worktree', 'list', '--porcelain'])
    return { fx, at, ctx, listed, id: (name: string) => `worktree:${at(name)}` }
  }

  test('broken worktrees ticked together: each prune drops only its own record', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b'], ['gone-c'])
    const ids = ['left-a', 'left-b', 'gone-c'].map(id)
    const receipt = await clean(
      plan(await survey([fx.plugin], ctx), { select: ids }),
      [fx.plugin],
      ctx,
    )
    expect(receipt.steps.map((x) => [x.id, x.result, x.outcome])).toEqual(
      ids.map((i) => [i, 'ok', 'freed-nothing']),
    )
    for (const name of ['left-a', 'left-b', 'gone-c']) expect(listed()).not.toContain(at(name))
    expect(listed()).not.toMatch(/^locked/m)
  })

  test('a row whose prepare failed keeps its record through the prune of another', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b'])
    const failing = acting((cid) => {
      if (cid === id('left-b')) throw new Error('prepare failed')
    })
    const plugins = [fx.plugin, failing]
    const ids = ['left-a', 'left-b'].map(id)
    const receipt = await clean(plan(await survey(plugins, ctx), { select: ids }), plugins, ctx)
    const by = new Map(receipt.steps.map((x) => [x.id, x]))
    expect(by.get(id('left-a'))).toMatchObject({ result: 'ok', outcome: 'freed-nothing' })
    expect(by.get(id('left-b'))).toMatchObject({ result: 'failed', delete: null })
    expect(listed()).not.toContain(at('left-a'))
    // Still registered, and not left locked.
    expect(listed()).toContain(at('left-b'))
    expect(listed()).not.toMatch(/^locked/m)
  })

  test('rows after the pruning row that fail, or are skipped when the run stops, keep their records', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b', 'left-c'])
    // left-b's prepare stops the run, as Ctrl-C does: left-c is then skipped.
    const stopping = acting((cid) => {
      if (cid === id('left-b')) throw new FatalRun('stopped')
    })
    const plugins = [fx.plugin, stopping]
    const ids = ['left-a', 'left-b', 'left-c'].map(id)
    const receipt = await clean(plan(await survey(plugins, ctx), { select: ids }), plugins, ctx)
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [id('left-a'), 'ok'],
      [id('left-b'), 'failed'],
      [id('left-c'), 'skipped'],
    ])
    expect(listed()).not.toContain(at('left-a'))
    for (const name of ['left-b', 'left-c']) expect(listed()).toContain(at(name))
    expect(listed()).not.toMatch(/^locked/m)
  })

  test("an earlier row whose prepare failed keeps its record through a later row's prune", async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b'])
    const failing = acting((cid) => {
      if (cid === id('left-a')) throw new Error('prepare failed')
    })
    const plugins = [fx.plugin, failing]
    const ids = ['left-a', 'left-b'].map(id)
    const receipt = await clean(plan(await survey(plugins, ctx), { select: ids }), plugins, ctx)
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [id('left-a'), 'failed'],
      [id('left-b'), 'ok'],
    ])
    expect(listed()).toContain(at('left-a'))
    expect(listed()).not.toContain(at('left-b'))
    expect(listed()).not.toMatch(/^locked/m)
  })

  test('stopped (Ctrl-C) after the pruning row, the skipped row keeps its record', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b'])
    const stop = new AbortController()
    const stopping = acting((cid) => {
      if (cid === id('left-a')) stop.abort()
    })
    const plugins = [fx.plugin, stopping]
    const ids = ['left-a', 'left-b'].map(id)
    const receipt = await clean(plan(await survey(plugins, ctx), { select: ids }), plugins, ctx, {
      signal: stop.signal,
    })
    expect(receipt.steps.map((x) => [x.id, x.result])).toEqual([
      [id('left-a'), 'ok'],
      [id('left-b'), 'skipped'],
    ])
    expect(listed()).not.toContain(at('left-a'))
    expect(listed()).toContain(at('left-b'))
    expect(listed()).not.toMatch(/^locked/m)
  })

  test('in a German locale, a later row that fails keeps its record, and one outside the run is not pruned', async (t) => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b', 'left-c'])
    const bin = ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find((b) =>
      /^Entferne /m.test(
        (({ stdout, stderr }) => stdout + stderr)(
          spawnRunner(b).run(['worktree', 'prune', '--dry-run', '--verbose'], {
            cwd: fx.root,
            env: { LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' },
          }),
        ),
      ),
    )
    if (bin === undefined) return t.skip()
    const keys = ['LC_ALL', 'LANG', 'LANGUAGE'] as const
    const was = keys.map((k) => process.env[k])
    Object.assign(process.env, { LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' })
    try {
      const git = gitPlugin({
        probe: idle,
        git: spawnRunner(bin),
        sweep: { remotes: [''], offline: true, provider: 'none' },
      })
      const failing = acting((cid) => {
        if (cid === id('left-b')) throw new Error('prepare failed')
      })
      const plugins = [git, failing]
      // left-c is not ticked: no prune may drop it.
      const ids = ['left-a', 'left-b'].map(id)
      const receipt = await clean(plan(await survey(plugins, ctx), { select: ids }), plugins, ctx)
      expect(receipt.steps.map((x) => x.result)).not.toContain('ok')
      for (const name of ['left-a', 'left-b', 'left-c']) expect(listed()).toContain(at(name))
      // Ticked with left-c, left-a goes and left-b, whose prepare fails, stays.
      const all = ['left-a', 'left-b', 'left-c'].map(id)
      const again = await clean(plan(await survey(plugins, ctx), { select: all }), plugins, ctx)
      expect(again.steps.map((x) => [x.id, x.result])).toEqual([
        [id('left-a'), 'ok'],
        [id('left-b'), 'failed'],
        [id('left-c'), 'ok'],
      ])
      expect(listed()).toContain(at('left-b'))
      expect(listed()).not.toMatch(/^locked/m)
    } finally {
      keys.forEach((k, i) => {
        if (was[i] === undefined) delete process.env[k]
        else process.env[k] = was[i]
      })
    }
  })

  test('a record git lists no folder for is never pruned, and the advice does not say to prune', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a'])
    // No background gc: it would prune the record itself.
    sh(fx.root, ['config', 'gc.auto', '0'])
    const intact = at('intact')
    sh(fx.root, ['worktree', 'add', '-q', '--detach', intact, 'main'])
    const admin = join(realpathSync(fx.root), '.git', 'worktrees', 'intact')
    rmSync(join(admin, 'gitdir'))
    const s = await survey([fx.plugin], ctx)
    const receipt = await clean(plan(s, { select: [id('left-a')] }), [fx.plugin], ctx)
    expect(receipt.steps[0]).toMatchObject({
      result: 'failed',
      error: `refused: pruning would also drop ${admin}`,
    })
    const x = receipt.steps[0]!.explain!
    expect(x.why).toContain('git knows no folder for intact')
    expect(x.todo).toEqual([
      {
        text: 'First find the checkout of intact and run git worktree repair in it, or remove that record by hand if nothing uses it; then sweep again',
      },
    ])
    expect(existsSync(admin)).toBe(true)
    expect(listed()).toContain(at('left-a'))
  })

  test('a row the re-check drops is not in the run, so a prune that would drop it is refused', async () => {
    const { fx, ctx, listed, id, at } = broken(['left-a', 'left-b'])
    // Another plugin refuses left-b once the plan is made, so the re-check drops it.
    let refusing = false
    const blocker: Plugin = {
      name: 'blocker',
      detect: () => true,
      object: () =>
        refusing
          ? [
              {
                by: 'blocker',
                candidate: id('left-b'),
                level: 'refuse',
                code: 'busy',
                reason: 'busy',
              },
            ]
          : [],
    }
    const plugins = [fx.plugin, blocker]
    const p = plan(await survey(plugins, ctx), { select: ['left-a', 'left-b'].map(id) })
    refusing = true
    const receipt = await clean(p, plugins, ctx)
    expect(receipt.dropped.map((d) => [d.id, d.reason])).toEqual([[id('left-b'), 'blocked']])
    expect(receipt.steps.map((x) => x.id)).toEqual([id('left-a')])
    expect(receipt.steps[0]).toMatchObject({
      result: 'failed',
      error: `refused: pruning would also drop ${at('left-b')}`,
    })
    for (const name of ['left-a', 'left-b']) expect(listed()).toContain(at(name))
  })

  test('broken worktrees of one repository refused together share one explanation, so one card', async () => {
    const fx = fixture()
    const away = realpathSync(mkdtempSync(join(tmpdir(), 'hc-prune-')))
    cleanups.push(() => rmSync(away, { recursive: true, force: true }))
    const [a, b, c] = [join(away, 'left-a'), join(away, 'left-b'), join(away, 'gone-c')]
    for (const at of [a, b, c]) {
      sh(fx.root, ['worktree', 'add', '-q', '-b', basename(at), at, 'main'])
    }
    rmSync(join(a, '.git'))
    rmSync(join(b, '.git'))
    rmSync(c, { recursive: true })
    const ctx = fakeContext({ cwd: fx.root, targets: [fx.root, away] })
    const s = await survey([fx.plugin], ctx)
    const ids = [a, b].map((at) => `worktree:${at}`)
    const receipt = await clean(plan(s, { select: ids }), [fx.plugin], ctx)
    expect(receipt.steps.map((x) => x.result)).toEqual(['failed', 'failed'])
    const [first, second] = receipt.steps.map((x) => x.explain!)
    expect(first).toEqual(second)
    expect(first!.why).toContain('3 registered worktrees')
    expect(first!.why).toContain('Not in this clean: gone-c.')
    const refused = summarize(receipt).sections.find((x) => x.key === 'refused')!
    expect(refused.cards.map((card) => card.rows.length)).toEqual([2])
  })

  test('a branch deleted since the survey is recorded as already gone', async () => {
    const fx = fixture()
    const s = await survey([fx.plugin], fx.ctx)
    const id = `branch:${realpathSync(fx.root)}:wt-branch`
    const p = plan(s, { select: [`worktree:${fx.worktree}`, id] })
    const steps = (await clean(p, [fx.plugin], fx.ctx)).steps
    expect(steps.map((x) => [x.id, x.result, x.outcome])).toEqual([
      [`worktree:${fx.worktree}`, 'ok', 'removed'],
      [id, 'ok', 'removed'],
    ])
    const again = fixture()
    const s2 = await survey([again.plugin], again.ctx)
    const id2 = `branch:${realpathSync(again.root)}:unmerged`
    sh(again.root, ['branch', '-q', '-D', 'unmerged'])
    const c = s2.candidates.find((x) => x.id === id2)!
    expect(again.plugin.delete!(c, again.ctx)).toEqual({
      text: 'branch unmerged was already gone',
      outcome: 'already-gone',
    })
  })

  test('a delete it cannot do says why, with the message unchanged', () => {
    const fx = fixture()
    let thrown: unknown
    try {
      void fx.plugin.delete!(
        {
          id: 'worktree:/nowhere',
          kind: 'worktree',
          owner: 'git',
          why: '',
          evidence: {},
          path: '/nowhere',
        },
        fx.ctx,
      )
    } catch (err) {
      thrown = err
    }
    expect((thrown as Error).message).toBe('git: worktree:/nowhere was not discovered in this run')
    expect(explanationOf(thrown)?.title).toBe(GIT_LEGEND['fail:not-discovered']!.title)
  })
})
