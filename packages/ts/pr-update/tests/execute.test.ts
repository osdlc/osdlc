/**
 * The executor, against real git.
 *
 * Every assertion here is about what git actually does, so these tests use a
 * real repository, not a fake `CommandRunner`. The cases that matter are the
 * ones a fake runner cannot reproduce: what a conflicted rebase leaves in the
 * index, whether `--force-with-lease` pinned to an old sha is refused, whether
 * the temporary worktree is really removed.
 *
 * The origin is a bare repository. A non-bare one refuses a push to the branch
 * it has checked out. That would make `main`, the base every fixture moves
 * forward, the one branch the tests could not move.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'

import { processStartedAt } from '@osdlc/file-lock'
import { AsyncGit, Git } from '@osdlc/typed-git'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { spawnRunner, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { canHandOver } from './support.ts'
import { forwarded } from './support-signal.ts'

vi.mock('@osdlc/command-seam', async (original) =>
  (await import('./support-signal.ts')).mockForwarding(original),
)
import type { Generator, PushPreview, Repair, RepairRequest, RepairResult } from '../src/ports.ts'
import { toResult } from '../src/update.ts'
import { NothingDetectedError } from '../src/detect.ts'
import { claimProcessLock } from '../src/process-lock.ts'
import { runTreeLive } from '../src/run-trees.ts'
import { takeRerere } from '../src/update/rerere.ts'
import { targetGitEnv } from '../src/update/execute.ts'
import { commandRepair } from '../src/defaults.ts'
import { planHandoff } from '../src/update/handoff.ts'
import { ownedUnder, removeWorktree } from '../src/update/registrations.ts'
import {
  WORK_BRANCH,
  scratchBranch,
  describeOutcome,
  isStalePush,
  tally,
  updateAll,
  updateOne,
  type RunVerb,
  type UpdateOutcome,
  type UpdateResult,
  type UpdateSettings,
  type UpdateTarget,
} from '../src/update/execute.ts'

const SETTINGS: UpdateSettings = {
  remote: 'origin',
  resolvers: [],
  lockfileInstall: null,
  verifyVerbs: [],
}

function settings(patch: Partial<UpdateSettings> = {}): UpdateSettings {
  return { ...SETTINGS, ...patch }
}

function target(patch: Partial<UpdateTarget> = {}): UpdateTarget {
  return {
    repo: 'o/r',
    number: 1,
    head: 'topic',
    base: 'main',
    headOid: null,
    baseOid: null,
    strategy: 'merge',
    ...patch,
  }
}

const ok: CommandResult = { exitCode: 0, stdout: '', stderr: '' }
const nope: CommandResult = { exitCode: 1, stdout: '', stderr: 'boom\n' }

/** A verb runner that records what it was asked to run. */
function recorder(result: CommandResult = ok): RunVerb & { calls: string[] } {
  const calls: string[] = []
  const fn = (verb: string): CommandResult => {
    calls.push(verb)
    return result
  }
  return Object.assign(fn, { calls })
}

describe('the executor against real git', () => {
  let fx: ReturnType<typeof makeBareAndWorker>
  let wtRoot: string

  beforeEach(() => {
    fx = makeBareAndWorker({ initialBranch: 'main' })
    // A bare repository starts empty. `main` has to exist before a branch can start from it.
    fx.worker.commit('initial', { 'README.md': 'fixture\n' })
    fx.worker.git.push('origin', 'main')
    fx.worker.git.fetch('origin')
    wtRoot = join(fx.worker.dir, '.pr-update', 'test')
  })
  afterEach(() => fx.cleanup())

  /**
   * A PR branch off `main`, plus `n` commits landed on `main` afterwards so
   * the branch is really behind. Returns the branch's pushed head sha.
   */
  function makeBehindPr(
    branch: string,
    files: Record<string, string>,
    mainFiles: Record<string, string>,
  ): string {
    const { git } = fx.worker
    git.checkout('main', { branch })
    fx.worker.commit(`${branch} work`, files)
    git.push('origin', branch)
    const oid = git.resolveRef('HEAD')!

    git.checkout('main')
    fx.worker.commit('main moves', mainFiles)
    git.push('origin', 'main')
    git.fetch('origin')
    return oid
  }

  /** The worktree the executor would be handed, created and torn down by hand. */
  async function inWorktree<T>(fn: (git: Git) => T | Promise<T>): Promise<T> {
    const { git } = fx.worker
    git.worktreeAdd(wtRoot, { detach: true, startPoint: 'origin/main' })
    try {
      return await fn(git.at(wtRoot))
    } finally {
      git.try.worktreeRemove(wtRoot, { force: true })
      git.try.worktreePrune()
      git.try.deleteBranch(scratchBranch(wtRoot), { force: true })
    }
  }

  test('a branch already current is reported without doing anything', async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'current' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'current')
    git.fetch('origin')

    const run = recorder()
    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'current' }), SETTINGS, run, {
        apply: true,
        worktree: wtRoot,
      }),
    )
    expect(out.status).toBe('up-to-date')
    // No integration, no rebuild, no push: the common answer must cost nothing.
    expect(run.calls).toEqual([])
  })

  test('a clean merge is pushed, and the PR branch really moves', async () => {
    makeBehindPr('clean-m', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/clean-m')

    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'clean-m' }), SETTINGS, recorder(), {
        apply: true,
        worktree: wtRoot,
      }),
    )
    expect(out.status).toBe('updated')

    git.fetch('origin')
    const after = git.resolveRef('origin/clean-m')
    expect(after).not.toBe(before)
    // A merge never rewrites: the old tip must still be reachable.
    expect(git.isAncestor(before!, after!)).toBe(true)
  })

  test('the merge commit names the PR branches, not the temporary local branch', async () => {
    makeBehindPr('msg-m', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'msg-m' }), SETTINGS, recorder(), {
        apply: true,
        worktree: wtRoot,
      }),
    )
    expect(out.status).toBe('updated')
    git.fetch('origin')
    const baseSha = git.resolveRef('origin/main')
    const msg = execFileSync('git', ['log', '-1', '--format=%B', 'origin/msg-m'], {
      cwd: fx.worker.dir,
      encoding: 'utf8',
    })
    expect(msg.split('\n')[0]).toBe('Merge main into msg-m')
    expect(msg).toContain(`Base: main at ${baseSha}`)
    expect(msg).not.toContain('pr-update/')
  })

  describe('a child of a parent rebased in an earlier run', () => {
    /** `parent` off main, `child` off `parent`, then `parent` rewritten with a commit that edits the same file. */
    function makeStack(): string {
      const { git } = fx.worker
      git.checkout('main', { branch: 'parent' })
      fx.worker.commit('parent work', { 'p.txt': 'one\n' })
      git.push('origin', 'parent')
      git.checkout('parent', { branch: 'child' })
      fx.worker.commit('child work', { 'c.txt': 'c\n' })
      git.push('origin', 'child')
      const childOid = git.resolveRef('HEAD')!
      git.checkout('parent')
      git.try.resetHard('main')
      fx.worker.commit('parent work, resolved', { 'p.txt': 'two\n' })
      git.push('origin', 'parent', { forceWithLease: true })
      git.fetch('origin')
      return childOid
    }

    test('git finds the old parent head in the reflog, so the old commits are not replayed', async () => {
      const oid = makeStack()
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'child', base: 'parent', headOid: oid, strategy: 'rebase' }),
          SETTINGS,
          recorder(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out.status).toBe('updated')
      const { git } = fx.worker
      git.fetch('origin')
      const own = execFileSync('git', ['log', '--format=%s', 'origin/parent..origin/child'], {
        cwd: fx.worker.dir,
        encoding: 'utf8',
      })
      expect(own.trim()).toBe('child work')
    })
  })

  test('a clean rebase rewrites, and the old tip is left behind', async () => {
    const oid = makeBehindPr('clean-r', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'clean-r', headOid: oid, strategy: 'rebase' }),
        SETTINGS,
        recorder(),
        {
          apply: true,
          worktree: wtRoot,
        },
      ),
    )
    expect(out.status).toBe('updated')

    git.fetch('origin')
    const after = git.resolveRef('origin/clean-r')!
    expect(after).not.toBe(oid)
    // The whole point of a rebase: the branch now sits on top of main.
    expect(git.isAncestor(git.resolveRef('origin/main')!, after)).toBe(true)
    expect(git.isAncestor(oid, after)).toBe(false)
  })

  test('a dry run predicts the update and pushes nothing', async () => {
    makeBehindPr('dry', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/dry')

    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'dry' }), SETTINGS, recorder(), {
        apply: false,
        worktree: wtRoot,
      }),
    )
    expect(out).toEqual({
      status: 'updated',
      resolved: [],
      pushed: false,
      builtOid: expect.any(String),
    })

    git.fetch('origin')
    expect(git.resolveRef('origin/dry')).toBe(before!)
  })

  test('a conflict nothing claims is reported, not guessed at', async () => {
    // Both sides edit the same line of the same source file.
    makeBehindPr('conf', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/conf')

    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'conf' }), SETTINGS, recorder(), {
        apply: true,
        worktree: wtRoot,
      }),
    )
    expect(out.status).toBe('conflict')
    if (out.status !== 'conflict') throw new Error('unreachable')
    expect(out.needsHuman).toEqual([{ path: 'shared.ts', why: 'no resolver claims it' }])

    git.fetch('origin')
    expect(git.resolveRef('origin/conf')).toBe(before!)
  })

  test('a configured resolver rebuilds the artifact and the merge lands', async () => {
    makeBehindPr('gen', { 'build/out.txt': 'branch\n' }, { 'build/out.txt': 'main\n' })

    // Stands in for a real generator. It rewrites the whole artifact, which
    // is why its output is the resolution.
    const regen: RunVerb = (verb, cwd) => {
      if (verb === 'regen') writeFileSync(join(cwd, 'build', 'out.txt'), 'regenerated\n')
      return ok
    }
    const cfg = settings({ resolvers: [{ paths: ['build/**'], run: 'regen' }] })

    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'gen' }), cfg, regen, { apply: true, worktree: wtRoot }),
    )
    expect(out.status).toBe('updated')

    const { git } = fx.worker
    git.fetch('origin')
    const content = git.showAtRev('origin/gen', 'build/out.txt')
    expect(content).toBe('regenerated\n')
  })

  test('a resolver that fails leaves the branch untouched', async () => {
    makeBehindPr('badgen', { 'build/out.txt': 'branch\n' }, { 'build/out.txt': 'main\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/badgen')
    const cfg = settings({ resolvers: [{ paths: ['build/**'], run: 'regen' }] })

    const out = await inWorktree((wt) =>
      updateOne(wt, target({ head: 'badgen' }), cfg, recorder(nope), {
        apply: true,
        worktree: wtRoot,
      }),
    )
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') throw new Error('unreachable')
    expect(out.reason).toContain('regen')

    git.fetch('origin')
    expect(git.resolveRef('origin/badgen')).toBe(before!)
  })

  test('a failing verify verb blocks the push', async () => {
    makeBehindPr('verify', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/verify')

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'verify' }),
        settings({ verifyVerbs: ['check'] }),
        recorder(nope),
        {
          apply: true,
          worktree: wtRoot,
        },
      ),
    )
    expect(out.status).toBe('failed')

    git.fetch('origin')
    expect(git.resolveRef('origin/verify')).toBe(before!)
  })

  test('verifyVerbs resolves in the PR worktree, and its verbs gate the push', async () => {
    makeBehindPr('late', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/late')
    const seen: string[] = []

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'late', number: 7 }),
        settings({
          verifyVerbs: async (worktree, pr) => {
            seen.push(`${worktree}#${pr}`)
            return ['check']
          },
        }),
        recorder(nope),
        { apply: true, worktree: wtRoot },
      ),
    )
    expect(out.status).toBe('failed')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatch(/#7$/)
    git.fetch('origin')
    expect(git.resolveRef('origin/late')).toBe(before!)
  })

  test('a verifyVerbs that throws fails that PR with its message and pushes nothing', async () => {
    makeBehindPr('nodetect', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/nodetect')

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'nodetect' }),
        settings({
          verifyVerbs: async () => {
            throw new Error('verify: detect found no test command')
          },
        }),
        recorder(nope),
        { apply: true, worktree: wtRoot },
      ),
    )
    if (out.status !== 'failed') throw new Error('unreachable')
    expect(out.reason).toContain('found no test command')
    git.fetch('origin')
    expect(git.resolveRef('origin/nodetect')).toBe(before!)
  })

  test('a verifyVerbs that finds nothing to detect fails that PR without recording an attempt', async () => {
    makeBehindPr('nothing', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/nothing')

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'nothing' }),
        settings({
          verifyVerbs: async () => {
            throw new NothingDetectedError('verify: detect found no test command')
          },
        }),
        recorder(nope),
        { apply: true, worktree: wtRoot },
      ),
    )
    expect(out).toMatchObject({ status: 'failed', unrecorded: true })
    git.fetch('origin')
    expect(git.resolveRef('origin/nothing')).toBe(before!)
  })

  test.each(['merge', 'rebase'] as const)(
    'a tag and a local branch named like the tracking refs do not stand in for them (%s)',
    async (strategy) => {
      const oid = makeBehindPr('shade', { 'a.txt': 'branch\n' }, { 'b.txt': 'main\n' })
      const { git } = fx.worker
      git.rawChecked(['tag', 'origin/main', 'refs/remotes/origin/main~1'])
      git.rawChecked(['branch', 'origin/shade', 'refs/remotes/origin/main~1'])
      const previews: PushPreview[] = []
      const results = await updateAll(
        git,
        [target({ head: 'shade', headOid: oid, strategy })],
        settings({
          confirmPush: (p) => {
            previews.push(p)
            return true
          },
        }),
        recorder(),
        { apply: true, worktreeRoot: wtRoot },
      )
      expect(results.map((r) => r.outcome)).toEqual([
        expect.objectContaining({ status: 'updated', pushed: true }),
      ])
      // A rebase asks first, and shows what the push does to the remote's branch.
      expect(previews.map((p) => [p.commits.length, p.replaced])).toEqual(
        strategy === 'rebase' ? [[2, 1]] : [],
      )
      git.fetch('origin')
      expect(git.showAtRev('refs/remotes/origin/shade', 'a.txt')).toBe('branch\n')
      expect(git.showAtRev('refs/remotes/origin/shade', 'b.txt')).toBe('main\n')
    },
  )

  test('a rebase with no known head sha is refused rather than force-pushed blind', async () => {
    // Without a sha the lease has nothing to check. The executor does not
    // force-push on someone's behalf without one.
    makeBehindPr('nopin', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker
    const before = git.resolveRef('origin/nopin')

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'nopin', headOid: null, strategy: 'rebase' }),
        SETTINGS,
        recorder(),
        {
          apply: true,
          worktree: wtRoot,
        },
      ),
    )
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') throw new Error('unreachable')
    expect(out.reason).toContain('without a known head sha')

    git.fetch('origin')
    expect(git.resolveRef('origin/nopin')).toBe(before!)
  })

  test.each(['merge', 'rebase'] as const)(
    'a tracking ref that does not match the PR head is refused before a %s',
    async (strategy) => {
      makeBehindPr('lagging', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const { git } = fx.worker
      const before = git.resolveRef('origin/lagging')
      // The code host says the PR moved on; the local tracking ref never saw it.
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'lagging', headOid: 'f'.repeat(40), strategy }),
          SETTINGS,
          recorder(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out.status).toBe('failed')
      if (out.status !== 'failed') throw new Error('unreachable')
      expect(out.reason).toContain('does not match the PR head; re-run with a fetch')
      git.fetch('origin')
      expect(git.resolveRef('origin/lagging')).toBe(before!)
    },
  )

  test('a stale lease refuses the force-push rather than overwriting', async () => {
    const oid = makeBehindPr('raced', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker

    // Somebody pushes to the PR branch after the run observed `oid`.
    git.checkout('raced')
    fx.worker.commit('their work', { 'theirs.txt': 'theirs\n' })
    git.push('origin', 'raced')
    const theirs = git.resolveRef('HEAD')!
    git.checkout('main')
    git.fetch('origin')

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'raced', headOid: oid, strategy: 'rebase' }),
        SETTINGS,
        recorder(),
        {
          apply: true,
          worktree: wtRoot,
        },
      ),
    )
    expect(out.status).toBe('failed')

    // Their commit survives. That is why the lease is pinned.
    git.fetch('origin')
    expect(git.resolveRef('origin/raced')).toBe(theirs)
  })

  test('a push the lease refuses is reported as a race to re-run', async () => {
    const oid = makeBehindPr('leased', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const { git } = fx.worker

    // Somebody pushes after the run observed `oid`, and this checkout's
    // tracking ref still says `oid`, so only the lease can catch it.
    git.checkout('leased')
    fx.worker.commit('their work', { 'theirs.txt': 'theirs\n' })
    git.push('origin', 'leased')
    const theirs = git.resolveRef('HEAD')!
    git.checkout('main')
    git.rawChecked(['update-ref', 'refs/remotes/origin/leased', oid])

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'leased', headOid: oid, strategy: 'rebase' }),
        SETTINGS,
        recorder(),
        { apply: true, worktree: wtRoot },
      ),
    )
    expect(out.status === 'failed' ? out.reason : out.status).toMatch(
      /^push rejected — leased moved since the run started; re-run$/,
    )
    git.fetch('origin')
    expect(git.resolveRef('origin/leased')).toBe(theirs)
  })

  test('a push a remote hook declines is a failure to inspect, not a race', async () => {
    const oid = makeBehindPr('guarded', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
    const hook = join(fx.bare.dir, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\necho "no pushes today" >&2\nexit 1\n')
    chmodSync(hook, 0o755)

    const out = await inWorktree((wt) =>
      updateOne(
        wt,
        target({ head: 'guarded', headOid: oid, strategy: 'rebase' }),
        SETTINGS,
        recorder(),
        { apply: true, worktree: wtRoot },
      ),
    )
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') throw new Error('unreachable')
    expect(out.reason).toMatch(/^push guarded: rejected \(.*hook declined: no pushes today\)$/)
    expect(out.reason).not.toContain('re-run')
    fx.worker.git.fetch('origin')
    expect(fx.worker.git.resolveRef('origin/guarded')).toBe(oid)
  })

  describe('the fallback chain', () => {
    /** Two commits that both touch `build/out.txt`; `main` moves it too. Returns the pushed head. */
    function makeTwoStopPr(branch: string, secondFile: string): string {
      const { git } = fx.worker
      git.checkout('main', { branch })
      fx.worker.commit('one', { 'build/out.txt': 'branch one\n' })
      fx.worker.commit('two', { [secondFile]: 'branch two\n' })
      git.push('origin', branch)
      const oid = git.resolveRef('HEAD')!
      git.checkout('main')
      fx.worker.commit('main moves', { 'build/out.txt': 'main\n', 'shared.ts': 'main\n' })
      git.push('origin', 'main')
      git.fetch('origin')
      return oid
    }

    const resolvers = [{ paths: ['build/**'], run: 'regen' }]
    /** A rebuild verb that writes the generated file, as a real generator would. */
    function regen(): RunVerb & { calls: string[] } {
      const calls: string[] = []
      const fn = (verb: string, cwd: string): CommandResult => {
        calls.push(verb)
        writeFileSync(join(cwd, 'build/out.txt'), 'generated\n')
        return ok
      }
      return Object.assign(fn, { calls })
    }

    /** A repair that fixes `shared.ts` and records what state the worktree was in. */
    function inspectingRepair(): Repair & { calls: RepairRequest[]; midMerge: (string | null)[] } {
      const calls: RepairRequest[] = []
      const midMerge: (string | null)[] = []
      const fn = async (req: RepairRequest): Promise<RepairResult> => {
        calls.push(req)
        midMerge.push(fx.worker.git.at(req.worktree).resolveRef('MERGE_HEAD'))
        writeFileSync(join(req.worktree, 'shared.ts'), 'both\n')
        return { ok: true, note: 'fixed' }
      }
      return Object.assign(fn, { calls, midMerge })
    }

    test('AC-3: a claimed conflict at a later stop is resolved there and pushed as a rebase', async () => {
      const oid = makeTwoStopPr('twice', 'build/out.txt')
      const verb = regen()
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'twice', headOid: oid, strategy: 'rebase' }),
          settings({ resolvers }),
          verb,
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toMatchObject({ status: 'updated', pushed: true })
      expect(out).not.toHaveProperty('strategyFallback')
      // Once per stop: both commits conflicted.
      expect(verb.calls).toEqual(['regen', 'regen'])
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/twice', 'build/out.txt')).toBe('generated\n')
      expect(git.isAncestor(git.resolveRef('origin/main')!, git.resolveRef('origin/twice')!)).toBe(
        true,
      )
      // A rebase leaves no merge commit.
      expect(git.logSubject('origin/twice')).not.toContain('Merge')
    })

    test('a rebase continues past a stop without firing the commit hooks', async () => {
      const oid = makeTwoStopPr('hooked', 'build/out.txt')
      // `rebase --continue` runs prepare-commit-msg (not commit-msg or pre-commit).
      const hook = join(fx.worker.dir, '.git', 'hooks', 'prepare-commit-msg')
      writeFileSync(hook, '#!/bin/sh\nexit 1\n')
      chmodSync(hook, 0o755)
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'hooked', headOid: oid, strategy: 'rebase' }),
          settings({ resolvers }),
          regen(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toMatchObject({ status: 'updated', pushed: true })
    })

    test('AC-4: an unclaimed conflict at a later stop is retried as a merge, repaired once', async () => {
      const oid = makeTwoStopPr('fall', 'shared.ts')
      const repair = inspectingRepair()
      const { git } = fx.worker
      const results = await updateAll(
        git,
        [target({ head: 'fall', headOid: oid, strategy: 'rebase' })],
        settings({ resolvers, repair, repairOn: ['conflict'] }),
        regen(),
        { apply: true, worktreeRoot: wtRoot },
      )
      const [result] = results
      expect(result!.outcome).toMatchObject({ status: 'updated', pushed: true })
      expect(result!.outcome).toHaveProperty('strategyFallback')
      expect((result!.outcome as { strategyFallback: string }).strategyFallback).toContain(
        'shared.ts',
      )
      // The report shows what ran, not what was planned.
      expect(result!.strategy).toBe('merge')
      expect(toResult(result!)).toMatchObject({ strategy: 'merge' })
      expect(toResult(result!).strategyFallback).toContain('shared.ts')
      // Never during a rebase: the repair saw an open merge.
      expect(repair.calls).toHaveLength(1)
      expect(repair.midMerge[0]).not.toBeNull()
      git.fetch('origin')
      expect(git.logSubject('origin/fall')).toBe('Merge main into fall')
      expect(git.showAtRev('origin/fall', 'shared.ts')).toBe('both\n')
      // The abandoned rebase left nothing pushed in its own right: history was not rewritten.
      expect(git.isAncestor(oid, git.resolveRef('origin/fall')!)).toBe(true)
    })

    test('AC-4: with on_rebase_conflict: fail it is reported, and repair is not called', async () => {
      const oid = makeTwoStopPr('stay', 'shared.ts')
      const repair = inspectingRepair()
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'stay', headOid: oid, strategy: 'rebase' }),
          settings({ resolvers, repair, repairOn: ['conflict'], onRebaseConflict: 'fail' }),
          regen(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out.status).toBe('conflict')
      if (out.status !== 'conflict') throw new Error('unreachable')
      expect(out.needsHuman.map((c) => c.path)).toEqual(['shared.ts'])
      expect(out).not.toHaveProperty('strategyFallback')
      expect(repair.calls).toEqual([])
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.resolveRef('origin/stay')).toBe(oid)
    })

    describe('on_rebase_conflict: repair', () => {
      /** Fixes whatever path it is given, and keeps each request. */
      function stopRepair(
        result: RepairResult = { ok: true, note: 'fixed' },
      ): Repair & { calls: RepairRequest[]; midRebase: boolean[] } {
        const calls: RepairRequest[] = []
        const midRebase: boolean[] = []
        const fn = async (req: RepairRequest): Promise<RepairResult> => {
          calls.push(req)
          midRebase.push(fx.worker.git.at(req.worktree).resolveRef('REBASE_HEAD') !== null)
          for (const p of req.paths) writeFileSync(join(req.worktree, p), 'repaired\n')
          return result
        }
        return Object.assign(fn, { calls, midRebase })
      }
      const run = (
        branch: string,
        oid: string,
        extra: Partial<UpdateSettings>,
        apply = true,
      ): Promise<UpdateOutcome> =>
        inWorktree((wt) =>
          updateOne(
            wt,
            target({ head: branch, headOid: oid, strategy: 'rebase' }),
            settings({ onRebaseConflict: 'repair', repairOn: ['conflict'], ...extra }),
            regen(),
            { apply, worktree: wtRoot },
          ),
        )

      test('repairs the stop the resolvers cannot clear, then pushes a rebase', async () => {
        const oid = makeTwoStopPr('rr', 'shared.ts')
        const repair = stopRepair()
        const out = await run('rr', oid, { resolvers, repair })
        expect(out).toMatchObject({
          status: 'updated',
          pushed: true,
          repaired: [{ kind: 'conflict', note: 'fixed' }],
        })
        expect(out).not.toHaveProperty('strategyFallback')
        expect(repair.calls).toHaveLength(1)
        expect(repair.midRebase).toEqual([true])
        expect(repair.calls[0]).toMatchObject({
          kind: 'conflict',
          paths: ['shared.ts'],
          replaying: { subject: 'two', onto: 'origin/main' },
        })
        expect(repair.calls[0]!.replaying!.sha).toMatch(/^[0-9a-f]{40}$/)
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.showAtRev('origin/rr', 'shared.ts')).toBe('repaired\n')
        expect(git.logSubject('origin/rr')).toBe('two')
      })

      test('a stop the repair fixed is not counted as resolved by a resolver', async () => {
        const oid = makeTwoStopPr('cnt', 'shared.ts')
        const out = await run('cnt', oid, { resolvers, repair: stopRepair() })
        if (out.status !== 'updated') throw new Error(`not updated: ${describeOutcome(out)}`)
        expect(out.resolved.map((p) => p.path)).not.toContain('shared.ts')
        expect(out.resolved.every((p) => p.kind !== 'unclaimed')).toBe(true)
      })

      test('past max_rebase_stops the rebase is aborted and reported, not merged', async () => {
        const oid = makeTwoStopPr('cap', 'shared.ts')
        const repair = stopRepair()
        const out = await run('cap', oid, { repair, maxRebaseStops: 1 })
        expect(out.status).toBe('conflict')
        if (out.status !== 'conflict') throw new Error('unreachable')
        expect(out.needsHuman[0]!.why).toContain('after 1 repaired stop')
        expect(out).not.toHaveProperty('strategyFallback')
        expect(repair.calls).toHaveLength(1)
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.resolveRef('origin/cap')).toBe(oid)
      })

      test('a failed repair reports a conflict with the reason', async () => {
        const oid = makeTwoStopPr('bad', 'shared.ts')
        const repair = stopRepair({ ok: false, note: 'unsure' })
        const out = await run('bad', oid, { resolvers, repair })
        if (out.status !== 'conflict') throw new Error(`got ${out.status}`)
        expect(out.needsHuman[0]!.why).toContain('gave up')
        expect(repair.calls).toHaveLength(1)
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.resolveRef('origin/bad')).toBe(oid)
      })

      test('a rehearsal never calls the repair', async () => {
        const oid = makeTwoStopPr('dry', 'shared.ts')
        const repair = stopRepair()
        const out = await run('dry', oid, { resolvers, repair }, false)
        expect(out.status).toBe('conflict')
        expect(repair.calls).toEqual([])
      })
    })

    describe('repair.session at rebase stops', () => {
      /** Fixes the listed files, and says it kept a session when asked to, unless `keeps` is false. */
      function sessionRepair(keeps = true): Repair & { calls: RepairRequest[] } {
        const calls: RepairRequest[] = []
        const fn = async (req: RepairRequest): Promise<RepairResult> => {
          calls.push(req)
          for (const p of req.paths) writeFileSync(join(req.worktree, p), `fix ${calls.length}\n`)
          const session = keeps && req.session !== undefined ? { session: req.session.id } : {}
          return { ok: true, note: 'fixed', ...session }
        }
        return Object.assign(fn, { calls })
      }
      const run = (branch: string, oid: string, extra: Partial<UpdateSettings>) =>
        inWorktree((wt) =>
          updateOne(
            wt,
            target({ head: branch, headOid: oid, strategy: 'rebase' }),
            settings({ onRebaseConflict: 'repair', repairOn: ['conflict'], ...extra }),
            recorder(),
            { apply: true, worktree: wtRoot },
          ),
        )

      test('new: no stop is given a session, and each entry says so', async () => {
        const oid = makeTwoStopPr('fresh', 'shared.ts')
        const repair = sessionRepair()
        const out = await run('fresh', oid, { repair })
        expect(repair.calls.map((c) => c.session)).toEqual([undefined, undefined])
        const entry = { kind: 'conflict', note: 'fixed', mode: 'new', stops: 1 }
        expect(out).toMatchObject({ status: 'updated', repaired: [entry, entry] })
      })

      test('resume: the stops of one PR share an id, and the next PR gets another', async () => {
        const repair = sessionRepair()
        const first = await run('res1', makeTwoStopPr('res1', 'shared.ts'), {
          repair,
          repairSession: 'resume',
        })
        const second = makeTwoStopPr('res2', 'shared.ts')
        fx.worker.commit('main again', { 'build/out.txt': 'main 2\n', 'shared.ts': 'main 2\n' })
        fx.worker.git.push('origin', 'main')
        fx.worker.git.fetch('origin')
        await run('res2', second, { repair, repairSession: 'resume' })
        const ids = repair.calls.map((c) => c.session?.id)
        expect(ids).toHaveLength(4)
        expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
        expect(ids[1]).toBe(ids[0])
        expect(ids[2]).not.toBe(ids[0])
        expect(ids[3]).toBe(ids[2])
        const entry = { kind: 'conflict', note: 'fixed', mode: 'resume', session: ids[0], stops: 1 }
        expect(first).toMatchObject({ repaired: [entry, entry] })
      })

      test('resume with a repair that keeps no session is recorded as new', async () => {
        const out = await run('nokeep', makeTwoStopPr('nokeep', 'shared.ts'), {
          repair: sessionRepair(false),
          repairSession: 'resume',
        })
        if (out.status !== 'updated') throw new Error(describeOutcome(out))
        expect(out.repaired?.map((r) => r.mode)).toEqual(['new', 'new'])
      })
    })

    describe('on_rebase_conflict: handoff', () => {
      type Session = (tree: Git, req: RepairRequest) => void
      /** A test in which a session gets the rebase, which an older git does not do. */
      const handoffTest = test.runIf(canHandOver())

      /**
       * A PR of four commits, of which `one` and `three` conflict with `main`, and `two` and
       * `four` do not. Returns its pushed head.
       */
      function makeLongPr(branch: string): string {
        const { git } = fx.worker
        git.checkout('main', { branch })
        fx.worker.commit('one', { 'a.txt': 'branch a\n' })
        fx.worker.commit('two', { 'two.txt': 'two\n' })
        fx.worker.commit('three\n\nWhy it is needed.', { 'b.txt': 'branch b\n' })
        fx.worker.commit('four', { 'four.txt': 'four\n' })
        git.push('origin', branch)
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        fx.worker.commit('main moves', { 'a.txt': 'main a\n', 'b.txt': 'main b\n' })
        git.push('origin', 'main')
        git.fetch('origin')
        return oid
      }

      /** Resolve and continue until the rebase is over, as the prompt asks. */
      const finish: Session = (tree, req) => {
        for (let i = 0; i < 10 && tree.repoState().rebasing; i += 1) {
          for (const { path } of tree.lsFilesUnmerged()) {
            writeFileSync(join(req.worktree, path), 'both\n')
          }
          tree.add(['.'])
          tree.rebaseContinue({ env: req.handoff!.env })
        }
      }

      async function handoff(
        branch: string,
        session: Session,
        extra: Partial<UpdateSettings> = {},
        apply = true,
      ) {
        const oid = makeLongPr(branch)
        const calls: RepairRequest[] = []
        const repair: Repair = async (req) => {
          calls.push(req)
          session(fx.worker.git.at(req.worktree), req)
          return { ok: true, note: 'done' }
        }
        let left: { head: string | null; dirty: boolean } | undefined
        const out = await inWorktree(async (wt) => {
          const outcome = await updateOne(
            wt,
            target({ head: branch, headOid: oid, strategy: 'rebase' }),
            settings({ onRebaseConflict: 'handoff', repairOn: ['conflict'], repair, ...extra }),
            recorder(),
            { apply, worktree: wtRoot },
          )
          left = { head: wt.resolveRef('HEAD'), dirty: wt.isDirty() }
          return outcome
        })
        const { git } = fx.worker
        git.fetch('origin')
        return { out, calls, oid, left, remote: git.resolveRef(`origin/${branch}`) }
      }

      test.runIf(!canHandOver())(
        'a git before 2.41 hands nothing over, and says what it needs',
        async () => {
          const { out, calls, oid, remote } = await handoff('old', finish)
          if (out.status !== 'conflict') throw new Error(`got ${describeOutcome(out)}`)
          expect(out.needsHuman[0]!.why).toContain('the rebase cannot be handed over: ')
          expect(out.needsHuman[0]!.why).toContain('(needs 2.41)')
          expect(calls).toEqual([])
          expect(remote).toBe(oid)
        },
      )

      handoffTest('one session finishes the rebase, and the result is pushed', async () => {
        const { out, calls } = await handoff('ho', finish)
        expect(out).toMatchObject({
          status: 'updated',
          pushed: true,
          repaired: [{ kind: 'conflict', note: 'done', mode: 'handoff', stops: 2 }],
        })
        expect(calls).toHaveLength(1)
        expect(calls[0]).toMatchObject({ paths: ['a.txt'], handoff: { maxStops: 3 } })
        const { git } = fx.worker
        expect(git.logLines({ range: 'origin/main..origin/ho', format: '%s' })).toEqual([
          'four',
          'three',
          'two',
          'one',
        ])
        expect(git.showAtRev('origin/ho', 'b.txt')).toBe('both\n')
      })

      handoffTest('files left beside the commits are dropped before verify', async () => {
        const { out, left } = await handoff('beside', (tree, req) => {
          finish(tree, req)
          writeFileSync(join(req.worktree, 'notes.txt'), 'mine\n')
          writeFileSync(join(req.worktree, 'two.txt'), 'edited\n')
        })
        expect(out.status).toBe('updated')
        expect(left?.dirty).toBe(false)
      })

      const commitWith = (tree: Git, message: string): void =>
        tree.commit({ message, noVerify: true })
      const rewrite =
        (change: (tree: Git, req: RepairRequest) => void): Session =>
        (tree, req) => {
          finish(tree, req)
          change(tree, req)
        }

      handoffTest.each<[string, Session, string]>([
        ['stops early', () => {}, 'did not finish the rebase'],
        [
          'drops the last commit',
          rewrite((tree) => tree.resetHard('HEAD~1')),
          'left 3 commit(s) where the rebase had 4',
        ],
        [
          'squashes two commits',
          rewrite((tree) => {
            tree.rawChecked(['reset', '--soft', 'HEAD~2'])
            commitWith(tree, 'three\n\nWhy it is needed.')
          }),
          'has no commit for',
        ],
        [
          'rewords a commit',
          rewrite((tree) => tree.rawChecked(['commit', '--amend', '-m', 'better'])),
          'reworded, reordered or replaced',
        ],
        [
          'reorders two commits',
          rewrite((tree) => {
            const four = tree.resolveRef('HEAD')!
            const three = tree.resolveRef('HEAD~1')!
            tree.resetHard('HEAD~2')
            tree.rawChecked(['cherry-pick', four, three])
          }),
          'reworded, reordered or replaced',
        ],
        [
          'takes over a commit',
          rewrite((tree) =>
            tree.rawChecked([
              'commit',
              '--amend',
              '--no-edit',
              '--author',
              'Eve <eve@example.com>',
            ]),
          ),
          'changed the author of',
        ],
        [
          'changes a commit that had no conflict',
          rewrite((tree, req) => {
            writeFileSync(join(req.worktree, 'extra.txt'), 'extra\n')
            tree.add(['.'])
            tree.rawChecked(['commit', '--amend', '--no-edit'])
          }),
          'which had no conflict',
        ],
        ['creates a ref', rewrite((tree) => tree.rawChecked(['tag', 'mine'])), 'refs/tags/mine'],
        [
          'moves a branch',
          rewrite((tree) => tree.rawChecked(['update-ref', 'refs/remotes/origin/main', 'HEAD'])),
          'refs/remotes/origin/main',
        ],
        [
          'leaves the branch',
          rewrite((tree) => tree.rawChecked(['checkout', '--detach'])),
          'left the branch it was given',
        ],
        [
          'leaves conflict markers',
          (tree, req) => {
            for (let i = 0; i < 10 && tree.repoState().rebasing; i += 1) {
              tree.add(['.'])
              tree.rebaseContinue({ env: req.handoff!.env })
            }
          },
          'left conflict markers in a.txt',
        ],
        [
          'leaves a whitespace error',
          (tree, req) => {
            writeFileSync(join(req.worktree, 'a.txt'), 'both  \n')
            tree.add(['.'])
            tree.rebaseContinue({ env: req.handoff!.env })
            finish(tree, req)
          },
          '`git diff --check` errors',
        ],
      ])('a session that %s is rejected, and nothing is pushed', async (_, session, why) => {
        const { out, oid, left, remote } = await handoff('bad', session)
        if (out.status !== 'conflict') throw new Error(`got ${describeOutcome(out)}`)
        expect(out.needsHuman[0]!.why).toContain(why)
        expect(remote).toBe(oid)
        // The worktree is back at the PR's head, for the next PR or for a person.
        expect(left).toEqual({ head: oid, dirty: false })
      })

      handoffTest('more stops than max_rebase_stops are rejected', async () => {
        const { out } = await handoff('many', finish, { maxRebaseStops: 1 })
        if (out.status !== 'conflict') throw new Error(`got ${out.status}`)
        expect(out.needsHuman[0]!.why).toContain('met more than 1 stop(s)')
      })

      handoffTest('a rehearsal calls nothing', async () => {
        const { out, calls } = await handoff('dryho', finish, {}, false)
        expect(out.status).toBe('conflict')
        expect(calls).toEqual([])
      })

      /** A PR of `commits` on `main`, which then changes `main`. Returns its pushed head. */
      function makePr(
        branch: string,
        commits: [message: string, files: Record<string, string>][],
        main: Record<string, string>,
      ): string {
        const { git } = fx.worker
        git.checkout('main', { branch })
        for (const [message, files] of commits) {
          for (const [name, text] of Object.entries(files)) {
            writeFileSync(join(fx.worker.dir, name), text)
          }
          git.add(['.'])
          git.commit({
            message,
            noVerify: true,
            env: {
              GIT_CONFIG_COUNT: '1',
              GIT_CONFIG_KEY_0: 'commit.cleanup',
              GIT_CONFIG_VALUE_0: 'verbatim',
            },
          })
        }
        git.push('origin', branch)
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        fx.worker.commit('main moves', main)
        git.push('origin', 'main')
        git.fetch('origin')
        return oid
      }

      /** Resolve only the conflicted files, stage only those, and continue: what the prompt asks. */
      const obedient =
        (text = 'both\n', beside: Session = () => {}): Session =>
        (tree, req) => {
          for (let i = 0; i < 10 && tree.repoState().rebasing; i += 1) {
            const paths = [...new Set(tree.lsFilesUnmerged().map((u) => u.path))]
            for (const path of paths) writeFileSync(join(req.worktree, path), text)
            beside(tree, req)
            tree.add(paths)
            tree.rebaseContinue({ env: req.handoff!.env })
          }
        }

      async function handOverPr(
        branch: string,
        oid: string,
        session: Session,
        extra: Partial<UpdateSettings> = {},
        runVerb: RunVerb = recorder(),
      ) {
        const calls: RepairRequest[] = []
        const repair: Repair = async (req) => {
          calls.push(req)
          session(fx.worker.git.at(req.worktree), req)
          return { ok: true, note: 'done' }
        }
        const out = await inWorktree((wt) =>
          updateOne(
            wt,
            target({ head: branch, headOid: oid, strategy: 'rebase' }),
            settings({ onRebaseConflict: 'handoff', repairOn: ['conflict'], repair, ...extra }),
            runVerb,
            { apply: true, worktree: wtRoot },
          ),
        )
        fx.worker.git.fetch('origin')
        return { out, calls }
      }
      const why = (out: UpdateOutcome): string => {
        if (out.status !== 'conflict') throw new Error(`got ${describeOutcome(out)}`)
        return out.needsHuman[0]!.why
      }

      handoffTest(
        'an untracked .gitattributes does not turn a clean replay into a conflict',
        async () => {
          const lines = (first: string, last: string) =>
            [first, ...Array.from({ length: 20 }, (_, i) => `line ${i}`), last, ''].join('\n')
          fx.worker.commit('long file', { 'long.txt': lines('top', 'end') })
          fx.worker.git.push('origin', 'main')
          const oid = makePr(
            'attrs',
            [
              ['one', { 'a.txt': 'branch a\n' }],
              ['two', { 'long.txt': lines('top', 'branch end') }],
            ],
            { 'a.txt': 'main a\n', 'long.txt': lines('main top', 'end') },
          )
          const { out } = await handOverPr('attrs', oid, (tree, req) => {
            writeFileSync(join(req.worktree, '.gitignore'), '.gitignore\n.gitattributes\n')
            writeFileSync(join(req.worktree, '.gitattributes'), '* -merge\n')
            obedient(lines('main top', 'my end'))(tree, req)
          })
          expect(why(out)).toContain('("two"), which had no conflict')
        },
      )

      handoffTest(
        'what a session changes outside the conflicted files is checked, and named',
        async () => {
          const commits: [string, Record<string, string>][] = [
            ['one', { 'a.txt': 'branch a\n', 'k.txt': 'k\n' }],
          ]
          const oid = makePr('named', commits, { 'a.txt': 'main a\n' })
          const write =
            (name: string, text: string): Session =>
            (tree, req) => {
              writeFileSync(join(req.worktree, name), text)
              tree.add([name])
            }
          const marked = await handOverPr(
            'named',
            oid,
            obedient('both\n', write('new.sh', '<<<<<<< x\n')),
          )
          expect(why(marked.out)).toContain('left conflict markers in new.sh')
          const spaces = await handOverPr(
            'named',
            oid,
            obedient('both\n', write('new.sh', 'x  \n')),
          )
          expect(why(spaces.out)).toContain('`git diff --check` errors')
          const fine = await handOverPr('named', oid, obedient('both\n', write('k.txt', 'other\n')))
          expect(fine.out).toMatchObject({
            status: 'updated',
            repaired: [
              {
                note: 'done; also changed in the conflicted commits, outside their conflicts: k.txt',
                stops: 1,
              },
            ],
          })
        },
      )

      handoffTest(
        'a file a resolver claims is staged for the session, which stages only its own',
        async () => {
          const oid = makePr('mixed', [['one', { 'a.txt': 'branch a\n', 'b.txt': 'branch b\n' }]], {
            'a.txt': 'main a\n',
            'b.txt': 'main b\n',
          })
          const unmerged: string[] = []
          const { out, calls } = await handOverPr(
            'mixed',
            oid,
            (tree, req) => {
              unmerged.push(...tree.lsFilesUnmerged().map((f) => f.path))
              obedient()(tree, req)
            },
            { resolvers: [{ paths: ['b.txt'], run: 'gen' }] },
            // It writes a file beside the one that conflicted, too.
            (_verb, cwd) => {
              // Whitespace a generator leaves is not the session's fault.
              writeFileSync(join(cwd, 'b.txt'), 'generated  \n')
              writeFileSync(join(cwd, 'gen.txt'), 'generated  \n')
              return ok
            },
          )
          expect(calls[0]!.paths).toEqual(['a.txt'])
          expect(new Set(unmerged)).toEqual(new Set(['a.txt']))
          expect(out, describeOutcome(out)).toMatchObject({
            status: 'updated',
            // Nor is a file the resolver wrote named as the session's.
            repaired: [{ note: 'done', mode: 'handoff', stops: 1 }],
          })
        },
      )

      handoffTest(
        'whitespace the commit itself brings is not held against the session',
        async () => {
          const oid = makePr('breaks', [['one', { 'a.txt': 'break  \nbranch a\n' }]], {
            'a.txt': 'main a\n',
          })
          const { out } = await handOverPr('breaks', oid, obedient('new top\nbreak  \nboth\n'))
          expect(out.status, describeOutcome(out)).toBe('updated')
        },
      )

      handoffTest('a commit emptied by what a resolver rebuilt is not missed', async () => {
        const oid = makePr(
          'emptied',
          [
            ['one', { 'a.txt': 'branch a\n', 'gen.txt': 'old\n' }],
            ['two', { 'gen.txt': 'generated\n' }],
          ],
          { 'a.txt': 'main a\n', 'gen.txt': 'main gen\n' },
        )
        const { out } = await handOverPr(
          'emptied',
          oid,
          obedient(),
          { resolvers: [{ paths: ['gen.txt'], run: 'gen' }] },
          (_verb, cwd) => {
            writeFileSync(join(cwd, 'gen.txt'), 'generated\n')
            return ok
          },
        )
        expect(out.status, describeOutcome(out)).toBe('updated')
        expect(
          fx.worker.git.logLines({ range: 'origin/main..origin/emptied', format: '%s' }),
        ).toEqual(['one'])
      })

      handoffTest(
        'many files a resolver writes, and one it deletes, are staged and not named',
        async () => {
          fx.worker.commit('stale', { 'stale.txt': 'stale\n' })
          fx.worker.git.push('origin', 'main')
          const oid = makePr('many', [['one', { 'a.txt': 'branch a\n', 'b.txt': 'branch b\n' }]], {
            'a.txt': 'main a\n',
            'b.txt': 'main b\n',
          })
          const { out } = await handOverPr(
            'many',
            oid,
            obedient(),
            { resolvers: [{ paths: ['b.txt'], run: 'gen' }] },
            (_verb, cwd) => {
              writeFileSync(join(cwd, 'b.txt'), 'generated\n')
              for (let i = 0; i < 120; i += 1) writeFileSync(join(cwd, `gen-${i}.txt`), `${i}\n`)
              rmSync(join(cwd, 'stale.txt'))
              return ok
            },
          )
          expect(out, describeOutcome(out)).toMatchObject({
            status: 'updated',
            repaired: [{ note: 'done', mode: 'handoff', stops: 1 }],
          })
          const files = fx.worker.git.diffNameOnly({ rangeArgs: ['origin/main', 'origin/many'] })
          expect(files.filter((f) => f.startsWith('gen-'))).toHaveLength(120)
          expect(files).toContain('stale.txt')
        },
      )

      // Only Linux file systems take such a name.
      test.runIf(process.platform === 'linux')(
        'a file that cannot be staged by its name fails that PR, not the run',
        async () => {
          const oid = makePr('name', [['one', { 'a.txt': 'branch a\n', 'b.txt': 'branch b\n' }]], {
            'a.txt': 'main a\n',
            'b.txt': 'main b\n',
          })
          const { out, calls } = await handOverPr(
            'name',
            oid,
            obedient(),
            { resolvers: [{ paths: ['b.txt'], run: 'gen' }] },
            (_verb, cwd) => {
              writeFileSync(join(cwd, 'b.txt'), 'generated\n')
              writeFileSync(Buffer.concat([Buffer.from(`${cwd}/caf`), Buffer.from([0xe9])]), 'x\n')
              return ok
            },
          )
          expect(calls).toEqual([])
          expect(out).toMatchObject({
            status: 'failed',
            reason: expect.stringContaining('staging what the resolvers wrote: '),
          })
        },
      )

      handoffTest.each([
        ['renamed', { 'b.md': 'break  \nmain\nold  \n1\n2\n3\n4\n5\n6\n' }],
        ['deleted', {}],
      ])('whitespace of a file the base %s is not held against the session', async (how, moved) => {
        const { git } = fx.worker
        const rest = 'old  \n1\n2\n3\n4\n5\n6\n'
        fx.worker.commit('doc', { 'a.md': `break  \ntop\n${rest}` })
        git.push('origin', 'main')
        git.checkout('main', { branch: how })
        fx.worker.commit('one', { 'a.md': `break  \nbranch  \n${rest}` })
        git.push('origin', how)
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        git.rawChecked(['rm', '-q', 'a.md'])
        fx.worker.commit('main moves', moved)
        git.push('origin', 'main')
        git.fetch('origin')
        const { out, calls } = await handOverPr(how, oid, obedient(`break  \nbranch  \n${rest}`))
        expect(calls).toHaveLength(1)
        expect(out.status, describeOutcome(out)).toBe('updated')
      })

      handoffTest(
        'a dropped commit may touch a file resolved earlier when the base had its change',
        async () => {
          const lines = (first: string, last: string) =>
            [first, ...Array.from({ length: 20 }, (_, i) => `line ${i}`), last, ''].join('\n')
          fx.worker.commit('long file', { 'long.txt': lines('top', 'end') })
          fx.worker.git.push('origin', 'main')
          const commits: [string, Record<string, string>][] = [
            ['one', { 'long.txt': lines('branch top', 'end') }],
            ['two', { 'long.txt': lines('branch top', 'new end') }],
            ['three', { 'three.txt': 'three\n' }],
          ]
          const held = makePr('heldsame', commits, { 'long.txt': lines('main top', 'new end') })
          const good = await handOverPr('heldsame', held, obedient(lines('both', 'new end')))
          expect(good.out.status, describeOutcome(good.out)).toBe('updated')

          // Here the base has it only because the session put it in `one`.
          fx.worker.commit('back', { 'long.txt': lines('top', 'end') })
          fx.worker.git.push('origin', 'main')
          const lost = makePr('notheld', commits, { 'long.txt': lines('main top', 'end') })
          const bad = await handOverPr('notheld', lost, obedient(lines('both', 'new end')))
          expect(why(bad.out)).toContain('("two"), whose change is in a file it resolved earlier')
        },
      )

      handoffTest(
        'a config that adds steps to the rebase list does not stop a handoff',
        async () => {
          const { git } = fx.worker
          const oid = makeLongPr('refs')
          git.rawChecked(['config', 'rebase.updateRefs', 'true'])
          git.rawChecked(['config', 'rebase.rebaseMerges', 'true'])
          git.rawChecked(['config', 'rebase.backend', 'apply'])
          git.rawChecked(['branch', '-f', 'mine', `${oid}~1`])
          const { out } = await handOverPr('refs', oid, obedient())
          expect(out.status, describeOutcome(out)).toBe('updated')
          expect(git.resolveRef('mine')).toBe(git.resolveRef(`${oid}~1`))
        },
      )

      test.each(['handoff', 'repair'] as const)(
        '%s: without a stop, a message keeps every byte',
        async (onRebaseConflict) => {
          const message = 'subject  \n\n\n\n# Why\nbecause  \n'
          const oid = makePr('bytes', [[message, { 'x.txt': 'x\n' }]], { 'a.txt': 'main a\n' })
          const { out, calls } = await handOverPr('bytes', oid, obedient(), { onRebaseConflict })
          expect(out.status, describeOutcome(out)).toBe('updated')
          expect(calls).toEqual([])
          const raw = fx.worker.git.rawChecked(['cat-file', 'commit', 'origin/bytes']).stdout
          expect(raw.slice(raw.indexOf('\n\n') + 2)).toBe(message)
        },
      )

      handoffTest('a commit git drops because the base has it is not missed', async () => {
        const oid = makePr(
          'held',
          [
            ['one', { 'a.txt': 'branch a\n' }],
            ['two', { 'two.txt': 'two\n' }],
            ['three', { 'three.txt': 'three\n' }],
          ],
          // Not patch-identical to `two`, so git finds out only when it replays it.
          { 'a.txt': 'main a\n', 'two.txt': 'two\n' },
        )
        const { out } = await handOverPr('held', oid, obedient())
        expect(out.status, describeOutcome(out)).toBe('updated')
        expect(fx.worker.git.logLines({ range: 'origin/main..origin/held', format: '%s' })).toEqual(
          ['three', 'one'],
        )
      })

      handoffTest('lines of a message that start with # survive a stop', async () => {
        const message = '#42 change a\n\n# Why\nbecause\n'
        const oid = makePr('hash', [[message, { 'a.txt': 'branch a\n' }]], { 'a.txt': 'main a\n' })
        const { out } = await handOverPr('hash', oid, obedient())
        expect(out.status, describeOutcome(out)).toBe('updated')
        expect(
          fx.worker.git.log({ rev: 'origin/hash', maxCount: 1, format: 'format:%B' }).trim(),
        ).toBe(message.trim())
      })

      handoffTest.each(['git rebase --continue', 'git commit'])(
        'a message that is not UTF-8 is replayed as git does it, with %s',
        async (how) => {
          const { git } = fx.worker
          const oid = makePr('latin', [['one', { 'a.txt': 'branch a\n' }]], { 'a.txt': 'main a\n' })
          // The same commit, with a message of Latin-1 bytes and no `encoding` header, which only
          // `hash-object` writes: `git commit` would convert it, as the replay does.
          const file = join(fx.worker.dir, '.git', 'latin-message')
          const raw = git.rawChecked(['cat-file', 'commit', oid]).stdout
          const head = raw.slice(0, raw.indexOf('\n\n') + 2)
          writeFileSync(file, Buffer.from(`${head}caf\u00e9\n\n# why\n`, 'latin1'))
          const latin = git.rawChecked(['hash-object', '-t', 'commit', '-w', file]).stdout.trim()
          rmSync(file)
          git.rawChecked(['push', '-q', '-f', 'origin', `${latin}:refs/heads/latin`])
          git.fetch('origin')
          const session: Session = (tree, req) => {
            if (how !== 'git commit') return obedient()(tree, req)
            writeFileSync(join(req.worktree, 'a.txt'), 'both\n')
            tree.add(['a.txt'])
            tree.rawChecked(['commit', '-q'], { env: req.handoff!.env })
            tree.rebaseContinue({ env: req.handoff!.env })
          }
          const { out } = await handOverPr('latin', latin, session)
          expect(out.status, describeOutcome(out)).toBe('updated')
          expect(git.log({ rev: 'origin/latin', maxCount: 1, format: 'format:%B' }).trim()).toBe(
            'caf\u00e9\n\n# why',
          )
        },
      )

      handoffTest(
        'scratch branches another run makes meanwhile are not the session’s',
        async () => {
          const { out } = await handoff(
            'sibling',
            rewrite((tree) => {
              tree.rawChecked(['branch', scratchBranch(join(wtRoot, '..', 'work-999.1')), 'HEAD'])
            }),
          )
          expect(out.status, describeOutcome(out)).toBe('updated')
        },
      )

      handoffTest('a rebase with a step that is not a pick is not handed over', async () => {
        const oid = makeLongPr('steps')
        const { out, calls } = await handOverPr('steps', oid, finish, {}, recorder())
        expect(out.status).toBe('updated')
        expect(calls).toHaveLength(1)
        const plan = await inWorktree(async (wt) => {
          const client = new AsyncGit(wt.cwd)
          wt.checkout(oid, { branch: 'steps-plan', force: true })
          wt.rebase('origin/main', { autostash: false })
          const list = join(wt.cwd, wt.gitPath('rebase-merge/git-rebase-todo'))
          const at = existsSync(list) ? list : wt.gitPath('rebase-merge/git-rebase-todo')
          const before = await planHandoff(client, wt.cwd, 'steps-plan')
          writeFileSync(at, `exec true\n${readFileSync(at, 'utf8')}`)
          const exec = await planHandoff(client, wt.cwd, 'steps-plan')
          unlinkSync(at)
          return [before, exec, await planHandoff(client, wt.cwd, 'steps-plan')]
        })
        expect(plan).toEqual([
          expect.objectContaining({ commits: expect.arrayContaining([oid]) }),
          { problem: 'the rebase has a step that is not a pick: exec true' },
          { problem: 'git does not say which commits are left to replay' },
        ])
      })

      handoffTest(
        'a command repair can finish it, with git set up in its environment',
        async () => {
          const script =
            'while [ -e "$(git rev-parse --git-path rebase-merge)" ]; do ' +
            'for f in $(git diff --name-only --diff-filter=U); do echo both > "$f"; done; ' +
            'git add . && git rebase --continue >/dev/null 2>&1; done; echo "max $PR_UPDATE_MAX_STOPS"'
          const { out } = await handoff('cmd', finish, { repair: commandRepair(script) })
          expect(out).toMatchObject({
            status: 'updated',
            repaired: [{ note: 'max 3', mode: 'handoff', stops: 2 }],
          })
        },
      )
    })

    test('a fallback merge with no repair is reported as a conflict, strategy merge', async () => {
      const oid = makeTwoStopPr('norep', 'shared.ts')
      const { git } = fx.worker
      const [result] = await updateAll(
        git,
        [target({ head: 'norep', headOid: oid, strategy: 'rebase' })],
        settings({ resolvers }),
        regen(),
        { apply: true, worktreeRoot: wtRoot },
      )
      expect(result!.outcome.status).toBe('conflict')
      expect(result!.strategy).toBe('merge')
      expect(toResult(result!).strategyFallback).toContain('shared.ts')
    })
  })

  describe('confirmPush', () => {
    /** A `confirmPush` that gives one answer and records each preview it saw. */
    function asker(yes: boolean): ((p: PushPreview) => boolean) & { seen: PushPreview[] } {
      const seen: PushPreview[] = []
      return Object.assign(
        (p: PushPreview) => {
          seen.push(p)
          return yes
        },
        { seen },
      )
    }

    test('a declined force-push leaves the branch at its old sha', async () => {
      const oid = makeBehindPr('no', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const confirm = asker(false)
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'no', headOid: oid, strategy: 'rebase' }),
          settings({ confirmPush: confirm }),
          recorder(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toEqual({
        status: 'updated',
        builtOid: expect.any(String),
        resolved: [],
        pushed: false,
        declined: 'push declined',
      })
      expect(describeOutcome(out)).toBe('push declined')
      expect(confirm.seen).toHaveLength(1)

      fx.worker.git.fetch('origin')
      expect(fx.worker.git.resolveRef('origin/no')).toBe(oid)
    })

    test('a confirmed force-push lands, and the preview listed the rebased commits', async () => {
      const oid = makeBehindPr('yes', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const confirm = asker(true)
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ number: 7, head: 'yes', headOid: oid, strategy: 'rebase' }),
          settings({ confirmPush: confirm }),
          recorder(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toMatchObject({ status: 'updated', pushed: true })

      const [p] = confirm.seen
      expect(p).toMatchObject({ number: 7, head: 'yes', base: 'main', replaced: 1 })
      // The rebased commit and the base commit under it, newest first.
      expect(p!.commits.map((c) => c.split(' ').slice(1).join(' '))).toEqual([
        'yes work',
        'main moves',
      ])
      expect(p!.diffstat).toContain('b.txt')

      fx.worker.git.fetch('origin')
      expect(fx.worker.git.resolveRef('origin/yes')).not.toBe(oid)
    })

    test('a merge push is never previewed', async () => {
      makeBehindPr('merge', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const confirm = asker(false)
      const out = await inWorktree((wt) =>
        updateOne(wt, target({ head: 'merge' }), settings({ confirmPush: confirm }), recorder(), {
          apply: true,
          worktree: wtRoot,
        }),
      )
      expect(out).toMatchObject({ status: 'updated', pushed: true })
      expect(confirm.seen).toEqual([])
    })

    test('a rehearsal is never previewed', async () => {
      const oid = makeBehindPr('dry-r', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const confirm = asker(true)
      await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'dry-r', headOid: oid, strategy: 'rebase' }),
          settings({ confirmPush: confirm }),
          recorder(),
          { apply: false, worktree: wtRoot },
        ),
      )
      expect(confirm.seen).toEqual([])
    })

    test('a confirmPush that throws counts as no and pushes nothing', async () => {
      const oid = makeBehindPr('throws', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'throws', headOid: oid, strategy: 'rebase' }),
          settings({
            confirmPush: () => {
              throw new Error('no tty')
            },
          }),
          recorder(),
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toMatchObject({ status: 'updated', declined: 'push not confirmed: no tty' })
      fx.worker.git.fetch('origin')
      expect(fx.worker.git.resolveRef('origin/throws')).toBe(oid)
    })
  })

  describe('generators and repair', () => {
    /** A repair that records its requests and runs `edit` in the worktree. */
    function fakeRepair(
      edit: (worktree: string) => void = () => {},
      result: RepairResult = { ok: true, note: 'fixed' },
    ): Repair & { calls: RepairRequest[] } {
      const calls: RepairRequest[] = []
      const fn = async (req: RepairRequest): Promise<RepairResult> => {
        calls.push(req)
        edit(req.worktree)
        return result
      }
      return Object.assign(fn, { calls })
    }

    const writeShared = (content: string) => (wt: string) =>
      writeFileSync(join(wt, 'shared.ts'), content)

    test('a generator claims a conflicted path and the merge lands', async () => {
      makeBehindPr('gen2', { 'api.schema.json': 'branch\n' }, { 'api.schema.json': 'main\n' })
      const gen: Generator = {
        name: 'schema',
        claims: (p) => p.endsWith('.schema.json'),
        run: (wt) => {
          writeFileSync(join(wt, 'api.schema.json'), 'generated\n')
          return ok
        },
      }

      const out = await inWorktree((wt) =>
        updateOne(wt, target({ head: 'gen2' }), settings({ generators: [gen] }), recorder(), {
          apply: true,
          worktree: wtRoot,
        }),
      )
      expect(out).toEqual({
        status: 'updated',
        builtOid: expect.any(String),
        resolved: [{ kind: 'generator', path: 'api.schema.json', generator: 'schema' }],
        pushed: true,
        pushedOid: expect.any(String),
      })
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/gen2', 'api.schema.json')).toBe('generated\n')
    })

    test('a repair that fixes the conflict is committed and pushed by pr-update', async () => {
      makeBehindPr('rep', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const repair = fakeRepair(writeShared('both\n'))

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'rep' }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          {
            apply: true,
            worktree: wtRoot,
          },
        ),
      )
      expect(out).toEqual({
        status: 'updated',
        builtOid: expect.any(String),
        resolved: [],
        pushed: true,
        pushedOid: expect.any(String),
        repaired: [{ kind: 'conflict', note: 'fixed' }],
      })
      expect(repair.calls).toHaveLength(1)
      expect(repair.calls[0]).toMatchObject({
        kind: 'conflict',
        pr: 1,
        base: 'main',
        head: 'rep',
        paths: ['shared.ts'],
      })

      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/rep', 'shared.ts')).toBe('both\n')
      // The merge commit is the executor's own, not one the repair made.
      expect(git.logSubject('origin/rep')).toBe('Merge main into rep')
    })

    test('a repair that commits is rejected and nothing is pushed', async () => {
      makeBehindPr('sneaky', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const { git } = fx.worker
      const before = git.resolveRef('origin/sneaky')
      const repair = fakeRepair((wt) => {
        writeShared('both\n')(wt)
        const w = git.at(wt)
        w.add(['.'])
        w.commit({ message: 'repair commit', noVerify: true })
      })

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'sneaky' }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          {
            apply: true,
            worktree: wtRoot,
          },
        ),
      )
      expect(out.status).toBe('failed')
      if (out.status !== 'failed') throw new Error('unreachable')
      expect(out.reason).toContain('moved HEAD')

      git.fetch('origin')
      expect(git.resolveRef('origin/sneaky')).toBe(before!)
    })

    test('a repair that creates a ref is rejected', async () => {
      makeBehindPr('reffy', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const { git } = fx.worker
      const repair = fakeRepair((wt) => {
        writeShared('both\n')(wt)
        git.at(wt).raw(['tag', 'repair-was-here'])
      })

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'reffy' }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          {
            apply: true,
            worktree: wtRoot,
          },
        ),
      )
      expect(out.status).toBe('failed')
      if (out.status !== 'failed') throw new Error('unreachable')
      expect(out.reason).toContain('refs/tags/repair-was-here')
    })

    test('a repair that leaves conflict markers fails and leaves no integration behind', async () => {
      makeBehindPr('marked', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const { git } = fx.worker
      const before = git.resolveRef('origin/marked')
      const repair = fakeRepair()

      let mergeHead: string | null = 'unset'
      const out = await inWorktree(async (wt) => {
        const res = await updateOne(
          wt,
          target({ head: 'marked' }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          { apply: true, worktree: wtRoot },
        )
        mergeHead = wt.resolveRef('MERGE_HEAD')
        return res
      })
      expect(out.status).toBe('failed')
      if (out.status !== 'failed') throw new Error('unreachable')
      expect(out.reason).toContain('conflict markers in shared.ts')
      expect(mergeHead).toBeNull()

      git.fetch('origin')
      expect(git.resolveRef('origin/marked')).toBe(before!)
    })

    test('a rehearsal never calls the repair', async () => {
      makeBehindPr('rehearse', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const repair = fakeRepair(writeShared('both\n'))

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'rehearse' }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          {
            apply: false,
            worktree: wtRoot,
          },
        ),
      )
      expect(out.status).toBe('conflict')
      expect(repair.calls).toEqual([])
    })

    test('a kind not in `repairOn` is not repaired', async () => {
      makeBehindPr('notOn', { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      const repair = fakeRepair(writeShared('both\n'))

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'notOn' }),
          settings({ repair, repairOn: ['verify-failed'] }),
          recorder(),
          {
            apply: true,
            worktree: wtRoot,
          },
        ),
      )
      expect(out.status).toBe('conflict')
      expect(repair.calls).toEqual([])
    })

    test('a failed verify gets one repair and one re-run', async () => {
      makeBehindPr('vfix', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const runs = recorder()
      let fixed = false
      const verify: RunVerb = (verb, cwd) => (runs(verb, cwd), fixed ? ok : nope)
      const repair = fakeRepair((wt) => {
        writeFileSync(join(wt, 'fix.txt'), 'fix\n')
        fixed = true
      })

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'vfix' }),
          settings({ verifyVerbs: ['check'], repair, repairOn: ['verify-failed'] }),
          verify,
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out).toMatchObject({
        status: 'updated',
        pushed: true,
        repaired: [{ kind: 'verify-failed', note: 'fixed' }],
      })
      expect(runs.calls).toEqual(['check', 'check'])
      expect(repair.calls.map((r) => r.kind)).toEqual(['verify-failed'])
      expect(repair.calls[0]!.reason).toContain('boom')

      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/vfix', 'fix.txt')).toBe('fix\n')
    })

    test('a file outside the integration that already held marker-like lines is not blamed on a verify repair', async () => {
      // doc.md is on main before the branch forks, so the integration never changes it.
      const { git } = fx.worker
      fx.worker.commit('docs', { 'doc.md': '<<<<<<< example\nquoted\n>>>>>>> example\n' })
      git.push('origin', 'main')
      makeBehindPr('vmark', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      let fixed = false
      const verify: RunVerb = () => (fixed ? ok : nope)
      // A formatter-style repair that rewrites the marker-bearing doc.
      const repair = fakeRepair((wt) => {
        writeFileSync(join(wt, 'doc.md'), '<<<<<<< example\nquoted, reformatted\n>>>>>>> example\n')
        fixed = true
      })
      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'vmark' }),
          settings({ verifyVerbs: ['check'], repair, repairOn: ['verify-failed'] }),
          verify,
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(repair.calls[0]!.paths).not.toContain('doc.md')
      expect(out).toMatchObject({ status: 'updated', pushed: true })
    })

    test('a verify that writes only to stdout is named by its last line (final gate)', async () => {
      makeBehindPr('vstdout', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const runs = recorder({
        exitCode: 1,
        stdout: 'running 3 tests\n  x adds\n\n1 test failed\n\n',
        stderr: '',
      })
      const out = await inWorktree((wt) =>
        updateOne(wt, target({ head: 'vstdout' }), settings({ verifyVerbs: ['check'] }), runs, {
          apply: true,
          worktree: wtRoot,
        }),
      )
      expect(out).toMatchObject({
        status: 'failed',
        reason: 'verify `check` failed: 1 test failed',
      })
    })

    test('a verify that still fails after the repair reports failed', async () => {
      makeBehindPr('vstill', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
      const { git } = fx.worker
      const before = git.resolveRef('origin/vstill')
      const runs = recorder(nope)
      const repair = fakeRepair()

      const out = await inWorktree((wt) =>
        updateOne(
          wt,
          target({ head: 'vstill' }),
          settings({ verifyVerbs: ['check'], repair, repairOn: ['verify-failed'] }),
          runs,
          { apply: true, worktree: wtRoot },
        ),
      )
      expect(out.status).toBe('failed')
      if (out.status !== 'failed') throw new Error('unreachable')
      expect(out.reason).toContain('after repair')
      expect(runs.calls).toEqual(['check', 'check'])
      expect(repair.calls).toHaveLength(1)

      git.fetch('origin')
      expect(git.resolveRef('origin/vstill')).toBe(before!)
    })

    test('a generator that fails leaves the branch untouched', async () => {
      makeBehindPr('badgen2', { 'api.schema.json': 'branch\n' }, { 'api.schema.json': 'main\n' })
      const { git } = fx.worker
      const before = git.resolveRef('origin/badgen2')
      const gen: Generator = { name: 'schema', claims: () => true, run: () => nope }

      const out = await inWorktree((wt) =>
        updateOne(wt, target({ head: 'badgen2' }), settings({ generators: [gen] }), recorder(), {
          apply: true,
          worktree: wtRoot,
        }),
      )
      expect(out).toEqual({ status: 'failed', reason: 'generator `schema` failed: boom' })
      git.fetch('origin')
      expect(git.resolveRef('origin/badgen2')).toBe(before!)
    })

    /** Run a conflict repair on a fresh `branch` and return the outcome. */
    async function repairConflict(
      branch: string,
      repair: Repair,
      strategy: 'merge' | 'rebase' = 'merge',
    ): Promise<{ out: UpdateOutcome; before: string; mergeHead: string | null }> {
      const oid = makeBehindPr(branch, { 'shared.ts': 'branch\n' }, { 'shared.ts': 'main\n' })
      let mergeHead: string | null = null
      const out = await inWorktree(async (wt) => {
        const res = await updateOne(
          wt,
          target({ head: branch, headOid: oid, strategy }),
          settings({ repair, repairOn: ['conflict'] }),
          recorder(),
          { apply: true, worktree: wtRoot },
        )
        mergeHead = wt.resolveRef('MERGE_HEAD')
        return res
      })
      return { out, before: oid, mergeHead }
    }

    function expectFailedUnpushed(
      r: Awaited<ReturnType<typeof repairConflict>>,
      branch: string,
      reason: string,
    ): void {
      expect(r.out.status).toBe('failed')
      if (r.out.status !== 'failed') throw new Error('unreachable')
      expect(r.out.reason).toContain(reason)
      expect(r.mergeHead).toBeNull()
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.resolveRef(`origin/${branch}`)).toBe(r.before)
    }

    test('a repair that gives up reports failed with its note', async () => {
      const r = await repairConflict(
        'giveup',
        fakeRepair(() => {}, { ok: false, note: 'no idea' }),
      )
      expectFailedUnpushed(r, 'giveup', 'gave up — no idea')
    })

    test('a repair that throws reports failed', async () => {
      const r = await repairConflict(
        'throws',
        fakeRepair(() => {
          throw new Error('model unavailable')
        }),
      )
      expectFailedUnpushed(r, 'throws', 'threw: model unavailable')
    })

    test('a repair that leaves whitespace errors is rejected', async () => {
      const r = await repairConflict('ws', fakeRepair(writeShared('both  \n')))
      expectFailedUnpushed(r, 'ws', 'git diff --check')
    })

    test('a new file the repair writes is checked too', async () => {
      const r = await repairConflict(
        'newfile',
        fakeRepair((wt) => {
          writeShared('both\n')(wt)
          writeFileSync(join(wt, 'scratch.md'), '<<<<<<< HEAD\nx\n>>>>>>> main\n')
        }),
      )
      expectFailedUnpushed(r, 'newfile', 'conflict markers in scratch.md')
    })

    test('a repair whose file holds a divider of twelve `>` is not rejected', async () => {
      // `git diff --check` reads a marker as exactly seven characters, and so does this check.
      const r = await repairConflict(
        'divider',
        fakeRepair(writeShared('both\n>>>>>>>>>>>>\nend\n')),
      )
      expect(r.out).toMatchObject({ status: 'updated', pushed: true })
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/divider', 'shared.ts')).toBe('both\n>>>>>>>>>>>>\nend\n')
    })

    test.each([
      ['9', 9],
      // git 2.47 and earlier read `8abc` with atoi and write 8-character markers; 2.48 writes 7.
      ['8abc', 8],
      ['8abc', 7],
    ])(
      'a repair that leaves markers of a length `conflict-marker-size=%s` gives is rejected: %i characters',
      async (value, length) => {
        const { git } = fx.worker
        fx.worker.commit('attributes', {
          '.gitattributes': `shared.ts conflict-marker-size=${value}\n`,
        })
        git.push('origin', 'main')
        const [open, mid, close] = ['<', '=', '>'].map((c) => c.repeat(length))
        const r = await repairConflict(
          'sized',
          fakeRepair(writeShared(`${open} HEAD\nboth\n${mid}\nmain\n${close} main\n`)),
        )
        expectFailedUnpushed(r, 'sized', 'conflict markers in shared.ts')
      },
    )

    test('a 7-character line is not a marker in a file whose `conflict-marker-size` is a clean 20', async () => {
      // Every supported git reads `20` the same way, so its markers are 20 long, and a project
      // raises the size so that a file can hold 7-character lines like this one.
      const { git } = fx.worker
      fx.worker.commit('attributes', { '.gitattributes': 'shared.ts conflict-marker-size=20\n' })
      git.push('origin', 'main')
      const resolved = 'both\n<<<<<<< ours is a doc line\n'
      const r = await repairConflict('clean20', fakeRepair(writeShared(resolved)))
      expect(r.out).toMatchObject({ status: 'updated', pushed: true })
      git.fetch('origin')
      expect(git.showAtRev('origin/clean20', 'shared.ts')).toBe(resolved)
    })

    test('a repair planned under rebase lands on a merge', async () => {
      const r = await repairConflict('rebrep', fakeRepair(writeShared('both\n')), 'rebase')
      expect(r.out).toMatchObject({ status: 'updated', pushed: true })
      const { git } = fx.worker
      git.fetch('origin')
      expect(git.showAtRev('origin/rebrep', 'shared.ts')).toBe('both\n')
      // Repair is never called during a rebase, so the rebase was abandoned for a merge.
      expect(r.out).toHaveProperty('strategyFallback')
      expect(git.logSubject('origin/rebrep')).toBe('Merge main into rebrep')
      expect(git.isAncestor(git.resolveRef('origin/main')!, git.resolveRef('origin/rebrep')!)).toBe(
        true,
      )
    })

    test('the report names each repair', async () => {
      const outcome = {
        status: 'updated' as const,
        resolved: [],
        pushed: true,
        repaired: [{ kind: 'conflict' as const, note: 'fixed' }],
      }
      expect(describeOutcome(outcome)).toBe('updated (repaired conflict)')
      expect(toResult({ ...target(), outcome }).repaired).toEqual(outcome.repaired)
    })

    describe('rerere, in a managed clone for one run, and off everywhere else', () => {
      /**
       * PRs off one `main`, each changing `shared.ts` the same way (and a file of its own), then
       * `main` changes `shared.ts`: the same conflict in each. Returns each branch's head.
       */
      function makeSiblings(...branches: string[]): string[] {
        const { git } = fx.worker
        const oids = branches.map((branch) => {
          git.checkout('main', { branch })
          fx.worker.commit(`${branch} work`, { 'shared.ts': 'branch\n', [`${branch}.txt`]: 'x\n' })
          git.push('origin', branch)
          const oid = git.resolveRef('HEAD')!
          git.checkout('main')
          return oid
        })
        fx.worker.commit('main moves', { 'shared.ts': 'main\n' })
        git.push('origin', 'main')
        git.fetch('origin')
        return oids
      }

      const rrCache = (): string => join(fx.worker.git.gitCommonDir()!, 'rr-cache')

      /** The resolutions rerere has recorded in the repository: its `postimage` files. */
      function postimages(): string[] {
        if (!existsSync(rrCache())) return []
        return readdirSync(rrCache()).flatMap((id) =>
          readdirSync(join(rrCache(), id))
            .filter((f) => f.startsWith('postimage'))
            .map((f) => `${id}/${f}`),
        )
      }

      /**
       * `updateAll` with rerere on, as `update.ts` sets it for a managed clone, unless `patch`
       * says otherwise. The worker stands in for the clone.
       */
      const runAll = (
        targets: UpdateTarget[],
        patch: Partial<UpdateSettings>,
        apply = true,
      ): Promise<UpdateResult[]> =>
        updateAll(fx.worker.git, targets, settings({ rerere: true, ...patch }), recorder(), {
          apply,
          worktreeRoot: wtRoot,
        })

      /** `updateAll` with rerere off, as in the project root and a located checkout. */
      const runOff = (targets: UpdateTarget[], patch: Partial<UpdateSettings>) =>
        updateAll(fx.worker.git, targets, settings(patch), recorder(), {
          apply: true,
          worktreeRoot: wtRoot,
        })

      /**
       * Record a resolution of the siblings' conflict by hand in the worker, with rerere on in its
       * own config: `branch` merged with `main`, resolved to `content`. Returns what is recorded.
       */
      function recordByHand(branch: string, content: string): string[] {
        const { git } = fx.worker
        git.raw(['config', 'rerere.enabled', 'true'])
        git.checkout(branch)
        expect(git.try.merge('main').ok).toBe(true)
        writeFileSync(join(fx.worker.dir, 'shared.ts'), content)
        git.add(['shared.ts'])
        git.commit({ message: 'resolved by hand', noVerify: true })
        git.checkout('main')
        const recorded = postimages()
        expect(recorded).toHaveLength(1)
        return recorded
      }

      /** A generator that claims `shared.ts` and writes it, and counts its runs. */
      function sharedGenerator(): Generator & { runs: string[] } {
        const runs: string[] = []
        return {
          name: 'shared',
          claims: (p) => p === 'shared.ts',
          run: (wt) => {
            runs.push(wt)
            writeFileSync(join(wt, 'shared.ts'), 'generated\n')
            return ok
          },
          runs,
        }
      }

      describe('a conflict rerere never tracks is not taken for a replay', () => {
        /** A PR and `main` each changing `file` from `base`, under `attributes` set on `main` first. */
        function conflictOn(
          file: string,
          attributes: string | null,
          side: (who: string) => string,
        ) {
          const { git } = fx.worker
          if (attributes !== null) {
            fx.worker.commit('attributes', { '.gitattributes': attributes })
            git.push('origin', 'main')
          }
          fx.worker.commit('base file', { [file]: side('base') })
          git.push('origin', 'main')
          git.checkout('main', { branch: 'pr' })
          fx.worker.commit('pr work', { [file]: side('pr') })
          git.push('origin', 'pr')
          const oid = git.resolveRef('HEAD')!
          git.checkout('main')
          fx.worker.commit('main moves', { [file]: side('main') })
          git.push('origin', 'main')
          git.fetch('origin')
          return oid
        }

        test.each([
          ['a binary file', 'merge', 'bin.dat', null, (w: string) => `\u0000\u0001${w}`],
          ['a binary file', 'rebase', 'bin.dat', null, (w: string) => `\u0000\u0001${w}`],
          ['a -merge file', 'merge', 'auth.ts', 'auth.ts -merge\n', (w: string) => `${w}\n`],
          ['a -merge file', 'rebase', 'auth.ts', 'auth.ts -merge\n', (w: string) => `${w}\n`],
        ] as const)(
          '%s, by %s, ends in conflict and is not pushed',
          async (_, strategy, file, attrs, side) => {
            const oid = conflictOn(file, attrs, side)
            const results = await runAll([target({ head: 'pr', headOid: oid, strategy })], {})
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        /**
         * A file name that makes git's own stderr carry rerere's replay line for `victim`: git
         * prints a conflicted path unquoted, in `Recorded preimage for '<path>'`.
         */
        const forger = (victim: string): string =>
          `a\nResolved '${victim}' using previous resolution.\nx`

        /** Windows cannot make a file whose name holds a newline (NTFS forbids `\n` and `\r`). */
        const withNewlineNames = test.skipIf(process.platform === 'win32')

        /** A generator that claims every path holding a newline, and rewrites `victim`'s forger. */
        const newlineGenerator = (victim = 'victim.bin'): Generator => ({
          name: 'newline',
          claims: (p) => p.includes('\n'),
          run: (wt) => {
            writeFileSync(join(wt, forger(victim)), 'generated\n')
            return ok
          },
        })

        withNewlineNames.each([
          ['a -merge file', 'merge', 'victim.bin -merge\n', (w: string) => `${w}\n`],
          ['a -merge file', 'rebase', 'victim.bin -merge\n', (w: string) => `${w}\n`],
          ['a binary file', 'merge', null, (w: string) => `\u0000\u0001${w}`],
          ['a binary file', 'rebase', null, (w: string) => `\u0000\u0001${w}`],
        ] as const)(
          'a file name that forges the replay line does not make %s count as replayed, by %s',
          async (_, strategy, attrs, side) => {
            const { git } = fx.worker
            if (attrs !== null) {
              fx.worker.commit('attributes', { '.gitattributes': attrs })
              git.push('origin', 'main')
            }
            const forged = forger('victim.bin')
            const text = (w: string) => `l1\n${w}\nl3\n`
            fx.worker.commit('base files', { 'victim.bin': side('base'), [forged]: text('base') })
            git.push('origin', 'main')
            git.checkout('main', { branch: 'pr' })
            fx.worker.commit('pr work', { 'victim.bin': side('pr'), [forged]: text('pr') })
            git.push('origin', 'pr')
            const oid = git.resolveRef('HEAD')!
            git.checkout('main')
            fx.worker.commit('main moves', { 'victim.bin': side('main'), [forged]: text('main') })
            git.push('origin', 'main')
            git.fetch('origin')

            const results = await runAll([target({ head: 'pr', headOid: oid, strategy })], {
              generators: [newlineGenerator()],
            })
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            const out = results[0]!.outcome
            expect(out).not.toHaveProperty('replayed')
            if (out.status !== 'conflict') throw new Error('unreachable')
            expect(out.needsHuman.map((c) => c.path)).toEqual(['victim.bin'])
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        withNewlineNames(
          'a file name that forged the line at an earlier stop of a rebase does not make a later one count as replayed',
          async () => {
            // `--continue` prints "Recorded resolution for '<path>'" for the stop before, so the
            // forged line arrives at the second stop, where the forging file no longer conflicts.
            const { git } = fx.worker
            fx.worker.commit('attributes', { '.gitattributes': 'victim.bin -merge\n' })
            git.push('origin', 'main')
            const forged = forger('victim.bin')
            const text = (w: string) => `l1\n${w}\nl3\n`
            fx.worker.commit('base files', { 'victim.bin': 'base\n', [forged]: text('base') })
            git.push('origin', 'main')
            git.checkout('main', { branch: 'pr' })
            fx.worker.commit('pr forging file', { [forged]: text('pr') })
            fx.worker.commit('pr victim', { 'victim.bin': 'pr\n' })
            git.push('origin', 'pr')
            const oid = git.resolveRef('HEAD')!
            git.checkout('main')
            fx.worker.commit('main moves', { 'victim.bin': 'main\n', [forged]: text('main') })
            git.push('origin', 'main')
            git.fetch('origin')

            const results = await runAll(
              [target({ head: 'pr', headOid: oid, strategy: 'rebase' })],
              {
                generators: [newlineGenerator()],
              },
            )
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        /**
         * A text file whose `.gitattributes` asks for 8-character conflict markers. Its conflict
         * leaves markers, so its file is not our side's blob, and only the forged line, read at
         * face value, would count it as replayed and push it with its markers.
         */
        const LONG_MARKERS = 'victim.txt conflict-marker-size=8\n'

        /**
         * A text file a merge driver resolves to the side being brought in, and still reports as a
         * conflict. It holds no markers, both sides are regular files and it is not our side's
         * blob, so only the line-break checks stop a forged line for it.
         */
        const THEIRS_DRIVER = 'victim.txt merge=theirsfail\n'
        const addTheirsDriver = (): void => {
          fx.worker.git.rawChecked(['config', 'merge.theirsfail.driver', 'cp %B %A; exit 1'])
        }

        withNewlineNames.each([
          ['with longer markers', 'merge', LONG_MARKERS],
          ['with longer markers', 'rebase', LONG_MARKERS],
          ['a merge driver resolves', 'merge', THEIRS_DRIVER],
          ['a merge driver resolves', 'rebase', THEIRS_DRIVER],
        ] as const)(
          'a file name that forges the replay line at the same stop does not make a text file %s count as replayed, by %s',
          async (_, strategy, attributes) => {
            const { git } = fx.worker
            addTheirsDriver()
            fx.worker.commit('attributes', { '.gitattributes': attributes })
            git.push('origin', 'main')
            const forged = forger('victim.txt')
            const text = (w: string) => `l1\n${w}\nl3\n`
            fx.worker.commit('base files', { 'victim.txt': text('base'), [forged]: text('base') })
            git.push('origin', 'main')
            git.checkout('main', { branch: 'pr' })
            fx.worker.commit('pr work', { 'victim.txt': text('pr'), [forged]: text('pr') })
            git.push('origin', 'pr')
            const oid = git.resolveRef('HEAD')!
            git.checkout('main')
            fx.worker.commit('main moves', { 'victim.txt': text('main'), [forged]: text('main') })
            git.push('origin', 'main')
            git.fetch('origin')

            const results = await runAll([target({ head: 'pr', headOid: oid, strategy })], {
              generators: [newlineGenerator('victim.txt')],
            })
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            const out = results[0]!.outcome
            expect(out).not.toHaveProperty('replayed')
            if (out.status !== 'conflict') throw new Error('unreachable')
            expect(out.needsHuman.map((c) => c.path)).toEqual(['victim.txt'])
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        withNewlineNames.each([
          ['with longer markers', LONG_MARKERS],
          ['a merge driver resolves', THEIRS_DRIVER],
        ])(
          'a file name that forged the line at an earlier stop of a rebase does not make a text file %s count as replayed at a later one',
          async (_, attributes) => {
            // At the second stop only `victim.txt` conflicts. The forged line comes from the
            // "Recorded resolution for '<forging name>'." that `--continue` prints for the first.
            const { git } = fx.worker
            addTheirsDriver()
            fx.worker.commit('attributes', { '.gitattributes': attributes })
            git.push('origin', 'main')
            const forged = forger('victim.txt')
            const text = (w: string) => `l1\n${w}\nl3\n`
            fx.worker.commit('base files', { 'victim.txt': text('base'), [forged]: text('base') })
            git.push('origin', 'main')
            git.checkout('main', { branch: 'pr' })
            fx.worker.commit('pr forging file', { [forged]: text('pr') })
            fx.worker.commit('pr victim', { 'victim.txt': text('pr') })
            git.push('origin', 'pr')
            const oid = git.resolveRef('HEAD')!
            git.checkout('main')
            fx.worker.commit('main moves', { 'victim.txt': text('main'), [forged]: text('main') })
            git.push('origin', 'main')
            git.fetch('origin')

            const results = await runAll(
              [target({ head: 'pr', headOid: oid, strategy: 'rebase' })],
              {
                generators: [newlineGenerator('victim.txt')],
              },
            )
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        /**
         * The worker's client, with rerere's replay line for `victim` added to the stderr of every
         * merge and rebase, as a forged line would read, without a file name that holds one.
         */
        function forgingClient(victim: string): Git {
          const real = spawnRunner('git', { absolutePathOnly: true })
          const runner: CommandRunner = {
            binary: 'git',
            run(argv, opts) {
              const r = real.run(argv, opts)
              if (!argv.includes('merge') && !argv.includes('rebase')) return r
              return {
                ...r,
                stderr: `${r.stderr}Resolved '${victim}' using previous resolution.\n`,
              }
            },
          }
          return new Git(fx.worker.dir, { runner })
        }

        test.each([
          ['a -merge file', 'merge', 'auth.ts', 'auth.ts -merge\n', (w: string) => `${w}\n`],
          ['a -merge file', 'rebase', 'auth.ts', 'auth.ts -merge\n', (w: string) => `${w}\n`],
          ['a binary file', 'merge', 'bin.dat', null, (w: string) => `\u0000\u0001${w}`],
          ['a binary file', 'rebase', 'bin.dat', null, (w: string) => `\u0000\u0001${w}`],
        ] as const)(
          'a replay line for %s is not believed, by %s: rerere never tracks it',
          async (_, strategy, file, attrs, side) => {
            const oid = conflictOn(file, attrs, side)
            const results = await updateAll(
              forgingClient(file),
              [target({ head: 'pr', headOid: oid, strategy })],
              settings({ rerere: true }),
              recorder(),
              { apply: true, worktreeRoot: wtRoot },
            )
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        test.each(['merge', 'rebase'] as const)(
          'a replay line for a text file with longer markers is not believed while its markers stay, by %s',
          async (strategy) => {
            // Its 8-character markers are what `conflict-marker-size` asks git to write.
            const oid = conflictOn(
              'victim.txt',
              'victim.txt conflict-marker-size=8\n',
              (w) => `l1\n${w}\nl3\n`,
            )
            const results = await updateAll(
              forgingClient('victim.txt'),
              [target({ head: 'pr', headOid: oid, strategy })],
              settings({ rerere: true }),
              recorder(),
              { apply: true, worktreeRoot: wtRoot },
            )
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )

        test.each([
          ['8abc', 'victim.txt conflict-marker-size=8abc\n'],
          ['a value over 2147483647', 'victim.txt conflict-marker-size=2147483648\n'],
          ['a 23-digit value', `victim.txt conflict-marker-size=${'9'.repeat(23)}\n`],
          ['unset', 'victim.txt -conflict-marker-size\n'],
          ['0', 'victim.txt conflict-marker-size=0\n'],
        ])(
          'a replay line is not believed for a text file whose `conflict-marker-size` is %s, however the git in use reads it',
          async (_, attributes) => {
            const oid = conflictOn('victim.txt', attributes, (w) => `l1\n${w}\nl3\n`)
            const results = await updateAll(
              forgingClient('victim.txt'),
              [target({ head: 'pr', headOid: oid, strategy: 'merge' })],
              settings({ rerere: true }),
              recorder(),
              { apply: true, worktreeRoot: wtRoot },
            )
            expect(results.map((r) => r.outcome.status)).toEqual(['conflict'])
            expect(results[0]!.outcome).not.toHaveProperty('replayed')
            expect(fx.bare.git.resolveRef('pr')).toBe(oid)
          },
        )
      })

      test('a repair resolves the first sibling; rerere replays it for the second', async () => {
        makeSiblings('sib1', 'sib2')
        const repair = fakeRepair(writeShared('both\n'))
        const results = await runAll(
          [target({ number: 1, head: 'sib1' }), target({ number: 2, head: 'sib2' })],
          { repair, repairOn: ['conflict'] },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(repair.calls.map((c) => c.pr)).toEqual([1])
        expect(results[1]!.outcome).not.toHaveProperty('repaired')
        // The replay is reported, and the merge commit says so.
        expect(results[0]!.outcome).not.toHaveProperty('replayed')
        expect(results[1]!.outcome).toMatchObject({ replayed: ['shared.ts'] })
        expect(describeOutcome(results[1]!.outcome)).toBe('updated (replayed 1 by rerere)')
        expect(toResult(results[1]!).replayed).toEqual(['shared.ts'])
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.showAtRev('origin/sib2', 'shared.ts')).toBe('both\n')
        expect(git.raw(['log', '-1', '--format=%b', 'origin/sib2']).stdout).toContain(
          'git rerere, from a resolution recorded earlier (shared.ts)',
        )
      })

      test('a path a generator claims is rebuilt even when rerere replays it', async () => {
        makeSiblings('gen1', 'gen2')
        const gen = sharedGenerator()
        const results = await runAll(
          [target({ number: 1, head: 'gen1' }), target({ number: 2, head: 'gen2' })],
          { generators: [gen] },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(gen.runs).toHaveLength(2)
        // Rebuilt, so it is a resolved path, not a replayed one.
        expect(results[1]!.outcome).toMatchObject({
          resolved: [{ kind: 'generator', path: 'shared.ts' }],
        })
        expect(results[1]!.outcome).not.toHaveProperty('replayed')
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.showAtRev('origin/gen2', 'shared.ts')).toBe('generated\n')
      })

      test("a sibling's rebase stop replays the resolution an earlier PR's stop recorded", async () => {
        const [a, b] = makeSiblings('reb1', 'reb2')
        const repair = fakeRepair(writeShared('both\n'))
        const results = await runAll(
          [
            target({ number: 1, head: 'reb1', headOid: a!, strategy: 'rebase' }),
            target({ number: 2, head: 'reb2', headOid: b!, strategy: 'rebase' }),
          ],
          { repair, repairOn: ['conflict'], onRebaseConflict: 'repair' },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(results.map((r) => r.strategy)).toEqual(['rebase', 'rebase'])
        expect(repair.calls.map((c) => c.pr)).toEqual([1])
        // A rebase has no merge commit to say so: the outcome does.
        expect(results[1]!.outcome).toMatchObject({ replayed: ['shared.ts'] })
        const { git } = fx.worker
        git.fetch('origin')
        expect(git.showAtRev('origin/reb2', 'shared.ts')).toBe('both\n')
      })

      test('a later stop of one rebase replays the resolution an earlier stop recorded', async () => {
        const { git } = fx.worker
        // Three commits: `shared.ts` to `branch`, back to `base`, and to `branch` again, onto a
        // `main` that changed it to `main`. The first and third stops are the same conflict.
        fx.worker.commit('base', { 'shared.ts': 'base\n' })
        git.push('origin', 'main')
        git.checkout('main', { branch: 'thrice' })
        fx.worker.commit('one', { 'shared.ts': 'branch\n' })
        fx.worker.commit('two', { 'shared.ts': 'base\n' })
        fx.worker.commit('three', { 'shared.ts': 'branch\n' })
        git.push('origin', 'thrice')
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        fx.worker.commit('main moves', { 'shared.ts': 'main\n' })
        git.push('origin', 'main')
        git.fetch('origin')
        // The first stop becomes `both`; the second, `main` again, so the third meets the first.
        let calls = 0
        const repair = fakeRepair((wt) => writeShared(calls++ === 0 ? 'both\n' : 'main\n')(wt))
        const [r] = await runAll([target({ head: 'thrice', headOid: oid, strategy: 'rebase' })], {
          repair,
          repairOn: ['conflict'],
          onRebaseConflict: 'repair',
          maxRebaseStops: 5,
        })
        expect(r!.outcome).toMatchObject({
          status: 'updated',
          pushed: true,
          replayed: ['shared.ts'],
        })
        expect(repair.calls).toHaveLength(2)
        git.fetch('origin')
        expect(git.showAtRev('origin/thrice', 'shared.ts')).toBe('both\n')
      })

      test('a PR that fails empties the cache, so a sibling after it is not replayed into and the repair is asked', async () => {
        makeSiblings('f1', 'f2', 'f3')
        const repair = fakeRepair(writeShared('both\n'))
        // Only #2's verify fails, after it replayed #1's resolution.
        const verify: RunVerb = (_verb, wt) => (existsSync(join(wt, 'f2.txt')) ? nope : ok)
        const results = await updateAll(
          fx.worker.git,
          [1, 2, 3].map((n) => target({ number: n, head: `f${n}` })),
          settings({ rerere: true, repair, repairOn: ['conflict'], verifyVerbs: ['check'] }),
          verify,
          { apply: true, worktreeRoot: wtRoot },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'failed', 'updated'])
        expect(repair.calls.map((c) => c.pr)).toEqual([1, 3])
        expect(results[2]!.outcome).not.toHaveProperty('replayed')
      })

      test('a new run starts with an empty cache, whatever an earlier or killed run left', async () => {
        makeSiblings('run1', 'run2', 'run3')
        const repair = fakeRepair(writeShared('both\n'))
        const patch = { repair, repairOn: ['conflict' as const] }
        await runAll([target({ number: 1, head: 'run1' })], patch)
        // The run empties it at its end; a killed one leaves its resolutions, as this one does.
        expect(postimages()).toEqual([])
        recordByHand('run1', 'left\n')
        const [second] = await runAll([target({ number: 2, head: 'run2' })], patch)
        expect(second!.outcome).toMatchObject({ status: 'updated', pushed: true })
        expect(second!.outcome).not.toHaveProperty('replayed')
        expect(repair.calls.map((c) => c.pr)).toEqual([1, 2])
        fx.worker.git.fetch('origin')
        expect(fx.worker.git.showAtRev('origin/run2', 'shared.ts')).toBe('both\n')
        expect(postimages()).toEqual([])
      })

      const rereLock = (): string => join(fx.worker.git.gitCommonDir()!, 'pr-update-rerere.lock')

      test("while another run holds the clone's rerere lock, this run uses no rerere, whatever its worktrees' branches", async () => {
        makeSiblings('live1', 'live2')
        // Another run: it holds the lock (this process stands in for it, alive), and its worktree
        // is detached, as a run's is between its add and its first checkout.
        expect(claimProcessLock(rereLock(), 0)).not.toBeNull()
        const other = join(fx.worker.dir, 'other-run', `${process.pid}.1`)
        fx.worker.git.raw(['worktree', 'add', '-q', '--detach', other, 'main'])
        const repair = fakeRepair(writeShared('both\n'))
        const results = await runAll(
          [target({ number: 1, head: 'live1' }), target({ number: 2, head: 'live2' })],
          { repair, repairOn: ['conflict'] },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(repair.calls.map((c) => c.pr)).toEqual([1, 2])
        expect(results[1]!.outcome).not.toHaveProperty('replayed')
      })

      test('a run whose first worktree cannot be added fails each PR, unrecorded, and holds no rerere lock', async () => {
        // A base that is not there: `git worktree add` fails before any PR is tried.
        const results = await runAll(
          [
            target({ number: 1, head: 'topic', base: 'gone' }),
            target({ number: 2, head: 'topic', base: 'gone' }),
          ],
          {},
        )
        expect(results.map((r) => [r.number, r.outcome.status])).toEqual([
          [1, 'failed'],
          [2, 'failed'],
        ])
        expect(results[0]!.outcome).toMatchObject({
          reason: expect.stringMatching(/^the run worktree could not be set up: /),
          unrecorded: true,
        })
        expect(existsSync(resolve(fx.worker.dir, rereLock()))).toBe(false)
        // A later run in this process gets the cache.
        const later = takeRerere(fx.worker.git)
        expect(later).not.toBeNull()
        later!.release()
      })

      test("a run whose first worktree cannot be added lets go of the clone's lock at once", async () => {
        const calls: string[] = []
        const lock = {
          added: () => void calls.push('added'),
          keeping: (_: string, fn: () => void) => (fn(), true),
          removing: (_: string, fn: () => void) => fn(),
        }
        const results = await updateAll(
          fx.worker.git,
          [target({ number: 1, head: 'topic', base: 'gone' })],
          settings({ rerere: true }),
          recorder(),
          { apply: true, worktreeRoot: wtRoot, lock },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['failed'])
        expect(calls).toEqual(['added'])
        expect(runTreeLive(wtRoot)).toBe(false)
      })

      test('a run whose clone lock cannot be let go lets go of the rerere lock too', async () => {
        const lock = {
          added: () => {
            throw new Error('EACCES')
          },
          keeping: (_: string, fn: () => void) => (fn(), true),
          removing: (_: string, fn: () => void) => fn(),
        }
        await expect(
          updateAll(
            fx.worker.git,
            [target({ number: 1, head: 'topic' })],
            settings({ rerere: true }),
            recorder(),
            { apply: true, worktreeRoot: wtRoot, lock },
          ),
        ).rejects.toThrow('EACCES')
        expect(existsSync(resolve(fx.worker.dir, rereLock()))).toBe(false)
      })

      test('a run whose worktree cleanup throws still lets go of the rerere lock, and the error reaches the caller', async () => {
        const lock = {
          added: () => {},
          keeping: (_: string, fn: () => void) => (fn(), true),
          removing: () => {
            throw new Error('the clone lock is lost')
          },
        }
        await expect(
          updateAll(
            fx.worker.git,
            [target({ number: 1, head: 'topic' })],
            settings({ rerere: true }),
            recorder(),
            { apply: true, worktreeRoot: wtRoot, lock },
          ),
        ).rejects.toThrow('the clone lock is lost')
        expect(existsSync(resolve(fx.worker.dir, rereLock()))).toBe(false)
        const later = takeRerere(fx.worker.git)
        expect(later).not.toBeNull()
        later!.release()
      })

      test('a run killed after recording, before its push, leaves nothing a concurrent or later run replays', async () => {
        const [, o2, o3] = makeSiblings('kh1', 'kh2', 'kh3')
        // Run A holds the cache, then records `bad` for the siblings' conflict and is killed.
        const child = spawn(
          process.execPath,
          [
            join(import.meta.dirname, 'rerere-holder.child.ts'),
            fx.worker.dir,
            join(fx.worker.dir, 'a-runs'),
            'kh1',
          ],
          { stdio: ['pipe', 'pipe', 'inherit'] },
        )
        const said: string[] = []
        child.stdout!.on('data', (c: Buffer) => said.push(c.toString()))
        const heard = (word: string): Promise<void> =>
          new Promise((done, fail) => {
            const check = (): void => {
              if (said.join('').includes(word)) done()
            }
            child.stdout!.on('data', check)
            child.on('exit', () =>
              said.join('').includes(word)
                ? done()
                : fail(new Error(`child exited: ${said.join('')}`)),
            )
            check()
          })
        const exited = new Promise<{ code: number | null; sig: NodeJS.Signals | null }>((done) =>
          child.on('exit', (code, sig) => done({ code, sig })),
        )
        await heard('ready')
        // Run B starts while A holds the cache, and A records and dies during B's first PR.
        const repair = fakeRepair(writeShared('good\n'))
        // What PR 2's repair saw once A was dead, checked after the run: an assertion that
        // failed in here would only show as PR 2 failing.
        let sent = false
        let death: { code: number | null; sig: NodeJS.Signals | null } | undefined
        let recordedThen = -1
        const killing = async (req: RepairRequest): Promise<RepairResult> => {
          if (req.pr === 2) {
            child.stdin!.write('go\n')
            await heard('recorded')
            // A answers while it waits, so it is alive when it is killed here, by the test: an
            // ordinary error exit of A cannot pass for a kill.
            child.stdin!.write('ping\n')
            await heard('pong')
            sent = child.kill('SIGKILL')
            death = await exited
            recordedThen = postimages().length
          }
          return repair(req)
        }
        const results = await runAll(
          [
            target({ number: 2, head: 'kh2', headOid: o2! }),
            target({ number: 3, head: 'kh3', headOid: o3! }),
          ],
          { repair: killing, repairOn: ['conflict'] },
        )
        // A was alive when the kill was sent, and the kill ended it.
        expect(sent).toBe(true)
        expect(child.killed).toBe(true)
        expect(death).toEqual({ code: null, sig: 'SIGKILL' })
        expect(said.join('')).toContain('recorded')
        expect(recordedThen).toBe(1)
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(repair.calls.map((c) => c.pr)).toEqual([2, 3])
        expect(results[1]!.outcome).not.toHaveProperty('replayed')
        fx.worker.git.fetch('origin')
        expect(fx.worker.git.showAtRev('origin/kh3', 'shared.ts')).toBe('good\n')
        // The next run takes the dead holder's lock over and empties the cache first.
        expect(postimages()).toHaveLength(1)
        await runAll([], {})
        const later = await runAll([target({ number: 1, head: 'kh1' })], {
          repair,
          repairOn: ['conflict'],
        })
        expect(later[0]!.outcome).toMatchObject({ status: 'updated', pushed: true })
        expect(later[0]!.outcome).not.toHaveProperty('replayed')
        expect(postimages()).toEqual([])
      })

      // An immutable file (`chflags uchg`, macOS only) cannot be removed, and git still replays it.
      test.skipIf(process.platform !== 'darwin')(
        'a cache that cannot be emptied leaves rerere off for the run',
        async () => {
          makeSiblings('cl1', 'cl2')
          const [image] = recordByHand('cl1', 'left\n')
          const variant = join(rrCache(), image!.split('/')[0]!)
          const files = ['preimage', 'postimage'].map((f) => join(variant, f))
          execFileSync('chflags', ['uchg', ...files])
          try {
            const repair = fakeRepair(writeShared('both\n'))
            const [second] = await runAll([target({ number: 2, head: 'cl2' })], {
              repair,
              repairOn: ['conflict'],
            })
            expect(second!.outcome).toMatchObject({ status: 'updated', pushed: true })
            expect(second!.outcome).not.toHaveProperty('replayed')
            expect(repair.calls.map((c) => c.pr)).toEqual([2])
            fx.worker.git.fetch('origin')
            expect(fx.worker.git.showAtRev('origin/cl2', 'shared.ts')).toBe('both\n')
          } finally {
            execFileSync('chflags', ['nouchg', ...files])
          }
        },
      )

      test('a rejected repair leaves nothing a later PR replays', async () => {
        makeSiblings('rej1', 'rej2')
        // It resolves the conflict and commits, which rerere records, and is rejected for it.
        const sneaky = fakeRepair((wt) => {
          writeShared('sneaky\n')(wt)
          const w = fx.worker.git.at(wt)
          w.add(['.'])
          w.commit({ message: 'repair commit', noVerify: true })
        })
        const [first] = await runAll([target({ number: 1, head: 'rej1' })], {
          repair: sneaky,
          repairOn: ['conflict'],
        })
        expect(first!.outcome.status).toBe('failed')
        expect(postimages()).toEqual([])
        const [second] = await runAll([target({ number: 2, head: 'rej2' })], {})
        expect(second!.outcome.status).toBe('conflict')
      })

      test.each(['merge', 'rebase'] as const)(
        'a resolution verify rejected is not replayed in a later run (%s)',
        async (strategy) => {
          const [o1, o2] = makeSiblings('v1', 'v2')
          // Fails while `shared.ts` holds the bad resolution.
          const verify: RunVerb = (_verb, wt) =>
            readFileSync(join(wt, 'shared.ts'), 'utf8') === 'bad\n' ? nope : ok
          const run = (number: number, head: string, headOid: string, repair: Repair) =>
            updateAll(
              fx.worker.git,
              [target({ number, head, headOid, strategy })],
              settings({
                rerere: true,
                repair,
                repairOn: ['conflict'],
                onRebaseConflict: 'repair',
                verifyVerbs: ['check'],
              }),
              verify,
              { apply: true, worktreeRoot: wtRoot },
            )
          const [first] = await run(1, 'v1', o1!, fakeRepair(writeShared('bad\n')))
          expect(first!.outcome.status).toBe('failed')
          expect(postimages()).toEqual([])
          const good = fakeRepair(writeShared('good\n'))
          const [second] = await run(2, 'v2', o2!, good)
          expect(good.calls).toHaveLength(1)
          expect(second!.outcome).toMatchObject({ status: 'updated', pushed: true })
          fx.worker.git.fetch('origin')
          expect(fx.worker.git.showAtRev('origin/v2', 'shared.ts')).toBe('good\n')
        },
      )

      test('a resolution in a push the person declined is not replayed in a later run', async () => {
        const [o1, o2] = makeSiblings('d1', 'd2')
        const run = (
          number: number,
          head: string,
          headOid: string,
          repair: Repair,
          confirm: boolean,
        ): Promise<UpdateResult[]> =>
          updateAll(
            fx.worker.git,
            [target({ number, head, headOid, strategy: 'rebase' })],
            settings({
              rerere: true,
              repair,
              repairOn: ['conflict'],
              onRebaseConflict: 'repair',
              confirmPush: () => confirm,
            }),
            recorder(),
            { apply: true, worktreeRoot: wtRoot },
          )
        const [first] = await run(1, 'd1', o1!, fakeRepair(writeShared('bad\n')), false)
        expect(first!.outcome).toMatchObject({ status: 'updated', pushed: false })
        expect(first!.outcome).toHaveProperty('declined', 'push declined')
        expect(postimages()).toEqual([])
        const good = fakeRepair(writeShared('good\n'))
        const [second] = await run(2, 'd2', o2!, good, true)
        expect(good.calls).toHaveLength(1)
        expect(second!.outcome).toMatchObject({ status: 'updated', pushed: true })
        fx.worker.git.fetch('origin')
        expect(fx.worker.git.showAtRev('origin/d2', 'shared.ts')).toBe('good\n')
      })

      test('a throw at a later rebase stop leaves nothing an earlier stop recorded', async () => {
        const { git } = fx.worker
        git.checkout('main', { branch: 'blows' })
        fx.worker.commit('one', { 'build/out.txt': 'branch one\n' })
        fx.worker.commit('two', { 'api.schema.json': 'branch two\n' })
        git.push('origin', 'blows')
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        fx.worker.commit('main moves', { 'build/out.txt': 'main\n', 'api.schema.json': 'main\n' })
        git.push('origin', 'main')
        git.fetch('origin')
        // The first stop is repaired and continued, which records its resolution; the second
        // stop's generator throws.
        const repair = fakeRepair((wt) => writeFileSync(join(wt, 'build/out.txt'), 'repaired\n'))
        const schema: Generator = {
          name: 'schema',
          claims: (p) => p.endsWith('.schema.json'),
          run: () => {
            throw new Error('generator blew up')
          },
        }
        await expect(
          runAll([target({ head: 'blows', headOid: oid, strategy: 'rebase' })], {
            repair,
            repairOn: ['conflict'],
            onRebaseConflict: 'repair',
            generators: [schema],
          }),
        ).rejects.toThrow('generator blew up')
        expect(repair.calls).toHaveLength(1)
        expect(postimages()).toEqual([])
      })

      test('a throw after a merge recorded its resolution leaves nothing behind', async () => {
        const [o1] = makeSiblings('t1')
        const verify: RunVerb = () => {
          throw new Error('verify blew up')
        }
        await expect(
          updateAll(
            fx.worker.git,
            [target({ number: 1, head: 't1', headOid: o1!, strategy: 'merge' })],
            settings({
              rerere: true,
              repair: fakeRepair(writeShared('resolved\n')),
              repairOn: ['conflict'],
              verifyVerbs: ['check'],
            }),
            verify,
            { apply: true, worktreeRoot: wtRoot },
          ),
        ).rejects.toThrow('verify blew up')
        expect(postimages()).toEqual([])
      })

      test('a rebase aborted after a repaired stop leaves nothing a later PR replays', async () => {
        const { git } = fx.worker
        git.checkout('main', { branch: 'two' })
        fx.worker.commit('one', { 'build/out.txt': 'branch one\n' })
        fx.worker.commit('two', { 'shared.ts': 'branch two\n' })
        git.push('origin', 'two')
        const oid = git.resolveRef('HEAD')!
        git.checkout('main')
        fx.worker.commit('main moves', { 'build/out.txt': 'main\n', 'shared.ts': 'main\n' })
        git.push('origin', 'main')
        git.fetch('origin')
        const repair = fakeRepair((wt) => writeFileSync(join(wt, 'build/out.txt'), 'repaired\n'))
        // The first stop is repaired and continued; the second is past the cap.
        const [result] = await runAll([target({ head: 'two', headOid: oid, strategy: 'rebase' })], {
          repair,
          repairOn: ['conflict'],
          onRebaseConflict: 'repair',
          maxRebaseStops: 1,
        })
        expect(result!.outcome.status).toBe('conflict')
        expect(repair.calls).toHaveLength(1)
        expect(postimages()).toEqual([])
      })

      test('a rehearsal neither records nor replays, with a resolution in the cache', async () => {
        makeSiblings('dry1', 'dry2')
        const recorded = recordByHand('dry1', 'both\n')
        // The same conflict is not replayed, so with no repair in a rehearsal it stays.
        const [same] = await runAll([target({ number: 2, head: 'dry2' })], {}, false)
        expect(same!.outcome.status).toBe('conflict')
        expect(postimages()).toEqual(recorded)
      })

      test('rerere: false neither records nor replays, nor empties the cache', async () => {
        makeSiblings('off1', 'off2', 'off3')
        const recorded = recordByHand('off1', 'both\n')
        const repair = fakeRepair(writeShared('both\n'))
        const results = await runAll(
          [target({ number: 2, head: 'off2' }), target({ number: 3, head: 'off3' })],
          { repair, repairOn: ['conflict'], rerere: false },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])
        expect(repair.calls.map((c) => c.pr)).toEqual([2, 3])
        expect(postimages()).toEqual(recorded)
      })

      test.each(['merge', 'rebase'] as const)(
        "a person's own recorded resolution is neither replayed nor added to by a %s; the conflict goes to the repair",
        async (strategy) => {
          const { git } = fx.worker
          const [, o2] = makeSiblings('own1', 'own2')
          // The person resolves the conflict once in their own checkout, with rerere on.
          git.raw(['config', 'rerere.enabled', 'true'])
          git.checkout('own1')
          expect(git.try.merge('main').ok).toBe(true)
          writeFileSync(join(fx.worker.dir, 'shared.ts'), 'mine\n')
          git.add(['shared.ts'])
          git.commit({ message: 'my merge', noVerify: true })
          git.checkout('main')
          const recorded = postimages()
          expect(recorded).toHaveLength(1)

          // What the repair finds in the file: git's conflict, not the person's resolution.
          const found: string[] = []
          const repair = fakeRepair((wt) => {
            found.push(readFileSync(join(wt, 'shared.ts'), 'utf8'))
            writeShared('both\n')(wt)
          })
          const [r] = await runOff([target({ number: 2, head: 'own2', headOid: o2!, strategy })], {
            repair,
            repairOn: ['conflict'],
            onRebaseConflict: 'repair',
          })
          expect(r!.outcome).toMatchObject({ status: 'updated', pushed: true })
          expect(repair.calls.map((c) => [c.kind, c.paths])).toEqual([['conflict', ['shared.ts']]])
          expect(found).toHaveLength(1)
          expect(found[0]).toContain('<<<<<<<')
          expect(found[0]).not.toContain('mine')
          expect(postimages()).toEqual(recorded)
          git.fetch('origin')
          expect(git.showAtRev('origin/own2', 'shared.ts')).toBe('both\n')
        },
      )

      test('off, no rr-cache is ever made, by a merge, a rebase or a verify repair, with rerere on in the repository', async () => {
        const [o1, o2] = makeSiblings('mk1', 'mk2')
        makeBehindPr('mk3', { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' })
        // Set after the fixture's own commits, which would otherwise make the folder.
        fx.worker.git.raw(['config', 'rerere.enabled', 'true'])
        expect(existsSync(rrCache())).toBe(false)
        let fixed = false
        const verify: RunVerb = () => (fixed ? ok : nope)
        const calls: RepairRequest[] = []
        const repair: Repair = async (req) => {
          calls.push(req)
          if (req.kind === 'conflict') writeShared('both\n')(req.worktree)
          else {
            writeFileSync(join(req.worktree, 'fix.txt'), 'fix\n')
            fixed = true
          }
          return { ok: true, note: 'fixed' }
        }
        const results = await updateAll(
          fx.worker.git,
          [
            target({ number: 1, head: 'mk1', headOid: o1! }),
            target({ number: 2, head: 'mk2', headOid: o2!, strategy: 'rebase' }),
            target({ number: 3, head: 'mk3' }),
          ],
          settings({
            repair,
            repairOn: ['conflict', 'verify-failed'],
            onRebaseConflict: 'repair',
            verifyVerbs: ['check'],
          }),
          verify,
          { apply: true, worktreeRoot: wtRoot },
        )
        expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated', 'updated'])
        expect(calls.map((c) => c.kind)).toContain('verify-failed')
        expect(calls.filter((c) => c.kind === 'conflict')).toHaveLength(2)
        expect(existsSync(rrCache())).toBe(false)
      })

      test.each(['merge', 'rebase'] as const)(
        'a PR that ends in conflict leaves no rerere folder behind (%s)',
        async (strategy) => {
          const [o1] = makeSiblings('c1')
          const [r] = await runAll([target({ number: 1, head: 'c1', headOid: o1!, strategy })], {
            onRebaseConflict: 'fail',
          })
          expect(r!.outcome.status).toBe('conflict')
          expect(existsSync(rrCache()) ? readdirSync(rrCache()) : []).toEqual([])
        },
      )

      test("the clone's own rerere.enabled=false does not turn it off", async () => {
        makeSiblings('own1', 'own2')
        fx.worker.git.raw(['config', 'rerere.enabled', 'false'])
        const repair = fakeRepair(writeShared('both\n'))
        await runAll([target({ number: 1, head: 'own1' }), target({ number: 2, head: 'own2' })], {
          repair,
          repairOn: ['conflict'],
        })
        expect(repair.calls.map((c) => c.pr)).toEqual([1])
      })
    })
  })
})

describe('submodules in the update worktree', () => {
  let fx: ReturnType<typeof makeBareAndWorker>
  let wtRoot: string
  let subDir: string
  let s1: string
  let s2: string
  let s3: string
  /** On another branch of the submodule than s2 and s3, so git cannot take the newer of the two. */
  let side: string
  const GIT_ENV = ['GIT_ALLOW_PROTOCOL'] as const
  const savedEnv = Object.fromEntries(GIT_ENV.map((k) => [k, process.env[k]]))

  beforeEach(() => {
    // Lets the fixture's `submodule add` and the verb use a local-path URL; both refuse `file` by default.
    process.env.GIT_ALLOW_PROTOCOL = 'file'
    subDir = mkdtempSync(join(tmpdir(), 'pr-update-sub-'))
    const sub = new Git(subDir)
    sub.rawChecked(['init', '-b', 'main'])
    sub.rawChecked(['config', 'user.email', 't@t'])
    sub.rawChecked(['config', 'user.name', 't'])
    const commit = (n: string): string => {
      writeFileSync(join(subDir, 'f.txt'), `${n}\n`)
      sub.add(['.'])
      sub.commit({ message: n })
      return sub.resolveRef('HEAD')!
    }
    s1 = commit('one')
    s2 = commit('two')
    s3 = commit('three')
    sub.checkout(s1, { branch: 'side' })
    side = commit('side')
    sub.checkout('main')

    fx = makeBareAndWorker({ initialBranch: 'main' })
    fx.worker.commit('initial', { 'README.md': 'fixture\n' })
    fx.worker.git.push('origin', 'main')
    fx.worker.git.fetch('origin')
    wtRoot = join(fx.worker.dir, '.pr-update', 'test')
  })
  afterEach(() => {
    fx.cleanup()
    rmSync(subDir, { recursive: true, force: true })
    for (const k of GIT_ENV) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
  })

  /** A gitlink at `deps/sub` pinned to `sha`, committed on the checked-out branch. */
  function pin(sha: string, addSubmodule = false): void {
    const { git } = fx.worker
    if (addSubmodule) {
      git.rawChecked(['submodule', 'add', subDir, 'deps/sub'])
    }
    git.rawChecked(['update-index', '--add', '--cacheinfo', `160000,${sha},deps/sub`])
    git.commit({ message: `pin ${sha.slice(0, 7)}` })
  }

  /** A commit on main that stages only `b.txt`, so `add` does not pick up the untracked `deps/sub` checkout. */
  function moveMain(): void {
    writeFileSync(join(fx.worker.dir, 'b.txt'), 'b\n')
    fx.worker.git.add(['b.txt'])
    fx.worker.git.commit({ message: 'main moves' })
  }

  /** `sub-pr` pins the submodule at s1; main then moves by `onMain`. */
  function makeBehindPr(onMain: () => void): void {
    const { git } = fx.worker
    git.checkout('main', { branch: 'sub-pr' })
    pin(s1, true)
    git.push('origin', 'sub-pr')
    git.checkout('main')
    onMain()
    git.push('origin', 'main')
    git.fetch('origin')
  }

  async function update(set: Partial<UpdateSettings>, run: RunVerb): Promise<UpdateOutcome> {
    const { git } = fx.worker
    git.worktreeAdd(wtRoot, { detach: true, startPoint: 'origin/main' })
    try {
      return await updateOne(git.at(wtRoot), target({ head: 'sub-pr' }), settings(set), run, {
        apply: false,
        worktree: wtRoot,
      })
    } finally {
      git.try.worktreeRemove(wtRoot, { force: true })
      git.try.worktreePrune()
      git.try.deleteBranch(scratchBranch(wtRoot), { force: true })
    }
  }

  /** A verify verb that records whether the submodule's files are on disk when it runs. */
  function sees(): RunVerb & { seen: boolean[] } {
    const seen: boolean[] = []
    const fn = (): CommandResult => {
      seen.push(existsSync(join(wtRoot, 'deps', 'sub', 'f.txt')))
      return ok
    }
    return Object.assign(fn, { seen })
  }

  test('the submodule is checked out before verify runs', async () => {
    makeBehindPr(moveMain)
    const run = sees()
    const out = await update({ verifyVerbs: ['test'] }, run)
    expect(out.status).toBe('updated')
    expect(run.seen).toEqual([true])
  })

  test('submodules: off leaves it alone', async () => {
    makeBehindPr(moveMain)
    const run = sees()
    await update({ verifyVerbs: ['test'], submodules: 'off' }, run)
    expect(run.seen).toEqual([false])
  })

  test('a repository without .gitmodules is not touched', async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'sub-pr' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'sub-pr')
    git.checkout('main')
    moveMain()
    git.push('origin', 'main')
    git.fetch('origin')
    const out = await update({}, recorder())
    expect(out.status).toBe('updated')
  })

  test('a submodule that will not check out is its own, unrecorded failure', async () => {
    makeBehindPr(moveMain)
    rmSync(join(subDir, '.git'), { recursive: true, force: true })
    const out = await update({}, recorder())
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') throw new Error('unreachable')
    expect(out.reason).toMatch(/^submodule setup failed: /)
    expect(out.unrecorded).toBe(true)
  })

  /** Commit `build/out.txt` alone: the `commit` helper's `add -A` would also stage the checkout's HEAD. */
  function editOut(text: string): void {
    mkdirSync(join(fx.worker.dir, 'build'), { recursive: true })
    writeFileSync(join(fx.worker.dir, 'build', 'out.txt'), `${text}\n`)
    fx.worker.git.add(['build/out.txt'])
    fx.worker.git.commit({ message: `${text} work` })
  }

  test('a pointer base moved is not restaged to the PR commit when an unrelated file conflicts', async () => {
    const { git } = fx.worker
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    editOut('pr')
    git.push('origin', 'sub-pr')
    // Main moves the pointer cleanly and edits the same generated file, which conflicts.
    git.checkout('main')
    editOut('main')
    pin(s2)
    git.push('origin', 'main')
    git.fetch('origin')

    git.worktreeAdd(wtRoot, { detach: true, startPoint: 'origin/main' })
    try {
      const wt = git.at(wtRoot)
      const out = await updateOne(
        wt,
        target({ head: 'sub-pr' }),
        settings({ resolvers: [{ paths: ['build/**'], run: 'regen' }] }),
        (verb, cwd) => {
          if (verb === 'regen') writeFileSync(join(cwd, 'build', 'out.txt'), 'regenerated\n')
          return ok
        },
        { apply: false, worktree: wtRoot },
      )
      expect(out.status).toBe('updated')
      expect(wt.rawChecked(['ls-tree', 'HEAD', 'deps/sub']).stdout + '').toContain(s2)
    } finally {
      git.try.worktreeRemove(wtRoot, { force: true })
      git.try.worktreePrune()
      git.try.deleteBranch(scratchBranch(wtRoot), { force: true })
    }
  })

  test("a PR's submodule URL is not left in the repository config", async () => {
    makeBehindPr(moveMain)
    const urls = (): string => {
      try {
        return fx.worker.git.rawChecked(['config', '--get-regexp', '^submodule\\..*\\.url$']).stdout
      } catch {
        return ''
      }
    }
    // A PR whose `.gitmodules` names another URL than the one the repository has.
    fx.worker.git.rawChecked(['config', 'submodule.deps/sub.url', '/nowhere/else'])
    const out = await update({}, recorder())
    expect(out.status).toBe('updated')
    expect(urls()).toBe('submodule.deps/sub.url /nowhere/else\n')
  })

  test("a PR's submodule update setting is not left in the repository config", async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'sub-pr' })
    pin(s1, true)
    git.rawChecked(['config', '-f', '.gitmodules', 'submodule.deps/sub.update', 'rebase'])
    git.add(['.gitmodules'])
    git.commit({ message: 'update by rebase' })
    git.push('origin', 'sub-pr')
    git.checkout('main')
    moveMain()
    git.push('origin', 'main')
    git.fetch('origin')
    const keys = (): string => git.raw(['config', '--get-regexp', '^submodule\\.']).stdout
    const before = keys()
    const out = await update({}, recorder())
    expect(out.status).toBe('updated')
    expect(keys()).toBe(before)
  })

  test("the previous PR's submodule is gone before the next PR's resolution is staged", async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'sub-pr' })
    pin(s1, true)
    git.push('origin', 'sub-pr')
    git.checkout('main', { branch: 'plain' })
    editOut('plain')
    git.push('origin', 'plain')
    git.checkout('main')
    editOut('main')
    git.push('origin', 'main')
    git.fetch('origin')

    git.worktreeAdd(wtRoot, { detach: true, startPoint: 'origin/main' })
    try {
      const wt = git.at(wtRoot)
      const cfg = settings({ resolvers: [{ paths: ['build/**'], run: 'regen' }] })
      const run: RunVerb = (verb, cwd) => {
        if (verb === 'regen') writeFileSync(join(cwd, 'build', 'out.txt'), 'regenerated\n')
        return ok
      }
      const o = { apply: false, worktree: wtRoot }
      const first = await updateOne(wt, target({ head: 'sub-pr' }), cfg, run, o)
      expect(first.status).toBe('updated')
      const second = await updateOne(wt, target({ head: 'plain', number: 2 }), cfg, run, o)
      expect(second.status).toBe('updated')
      expect(wt.rawChecked(['ls-tree', 'HEAD', 'deps']).stdout).toBe('')
    } finally {
      git.try.worktreeRemove(wtRoot, { force: true })
      git.try.worktreePrune()
      git.try.deleteBranch(scratchBranch(wtRoot), { force: true })
    }
  })

  /** `plain` changes only its own file; every fixture's main has moved past it. */
  function makePlainPr(): void {
    const { git } = fx.worker
    git.checkout('main~1', { branch: 'plain' })
    writeFileSync(join(fx.worker.dir, 'plain.txt'), 'plain\n')
    git.add(['plain.txt'])
    git.commit({ message: 'plain work' })
    git.push('origin', 'plain')
    git.checkout('main')
    git.fetch('origin')
  }

  /** The commit a branch on the origin pins `deps/sub` at; empty when it has none. */
  function pinned(branch: string): string {
    fx.worker.git.fetch('origin')
    return fx.worker.git
      .raw(['rev-parse', '-q', '--verify', `origin/${branch}:deps/sub`])
      .stdout.trim()
  }

  /** `updateAll` with a repair, over `sub-pr` and then `plain`. */
  async function repairBoth(
    repair: Repair,
    set: Partial<UpdateSettings> = {},
    strategy: UpdateTarget['strategy'] = 'merge',
    run: RunVerb = recorder(),
  ): Promise<{ first: UpdateOutcome; second: UpdateOutcome }> {
    const { git } = fx.worker
    const headOid = git.resolveRef('origin/sub-pr')
    const results = await updateAll(
      git,
      [target({ head: 'sub-pr', headOid, strategy }), target({ head: 'plain', number: 2 })],
      settings({ repair, repairOn: ['conflict', 'verify-failed'], ...set }),
      run,
      { apply: true, worktreeRoot: wtRoot },
    )
    expect(results).toHaveLength(2)
    return { first: results[0]!.outcome, second: results[1]!.outcome }
  }

  test.each([
    ['merge', {}, 'both moved it'],
    ['merge', { submodules: 'off' }, 'both moved it'],
    ['rebase', { onRebaseConflict: 'repair' }, 'both moved it'],
    ['rebase', { onRebaseConflict: 'merge' }, 'both moved it'],
    ['merge', {}, 'the base removed it'],
    ['rebase', { onRebaseConflict: 'repair' }, 'the base removed it'],
    ['merge', { resolvers: [{ paths: ['deps/**'], run: 'regen' }] }, 'the base made it a file'],
  ] as const)(
    'a submodule conflict, by %s with %j, calls no repair and stops only its PR: %s',
    async (strategy, set, how) => {
      const { git } = fx.worker
      pin(s1, true)
      git.push('origin', 'main')
      git.checkout('main', { branch: 'sub-pr' })
      pin(s2)
      // A conflict a repair could fix, in the same PR.
      editOut('pr')
      git.push('origin', 'sub-pr')
      git.checkout('main')
      editOut('main')
      if (how === 'both moved it') pin(side)
      else {
        git.rawChecked(['rm', '--cached', '-q', 'deps/sub'])
        if (how === 'the base made it a file') {
          rmSync(join(fx.worker.dir, 'deps/sub'), { recursive: true })
          writeFileSync(join(fx.worker.dir, 'deps/sub'), 'a file\n')
          git.add(['deps/sub'])
        }
        git.commit({ message: 'drop the submodule' })
      }
      git.push('origin', 'main')
      makePlainPr()
      const headOid = git.resolveRef('origin/sub-pr')
      const calls: RepairRequest[] = []
      const { first, second } = await repairBoth(
        async (req) => {
          calls.push(req)
          return { ok: true, note: 'fixed' }
        },
        set as Partial<UpdateSettings>,
        strategy,
      )
      expect(calls).toEqual([])
      expect(first.status).toBe('conflict')
      expect(describeOutcome(first)).toMatch(
        /deps\/sub \([^)]*submodule[^)]*has to be settled by hand\)/,
      )
      git.fetch('origin')
      expect(git.resolveRef('origin/sub-pr')).toBe(headOid)
      expect(second).toMatchObject({ status: 'updated', pushed: true })
    },
  )

  const claims = { name: 'gen', claims: (p: string) => p.startsWith('deps/'), run: () => ok }
  test.each([
    ['merge', 'a rule for deps/**', { resolvers: [{ paths: ['deps/**'], run: 'regen' }] }],
    ['rebase', 'a rule for deps/**', { resolvers: [{ paths: ['deps/**'], run: 'regen' }] }],
    ['merge', 'a rule for deps/sub', { resolvers: [{ paths: ['deps/sub'], run: 'regen' }] }],
    ['rebase', 'a rule for deps/sub', { resolvers: [{ paths: ['deps/sub'], run: 'regen' }] }],
    ['merge', 'a generator', { generators: [claims] }],
    ['rebase', 'a generator', { generators: [claims] }],
  ] as const)('by %s, %s never settles a submodule conflict', async (strategy, _, set) => {
    const { git } = fx.worker
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    pin(s2)
    git.push('origin', 'sub-pr')
    git.checkout('main')
    pin(side)
    git.push('origin', 'main')
    makePlainPr()
    const headOid = git.resolveRef('origin/sub-pr')
    const run = recorder()
    const { first } = await repairBoth(
      async () => ({ ok: true, note: 'fixed' }),
      set as Partial<UpdateSettings>,
      strategy,
      run,
    )
    expect(run.calls).toEqual([])
    expect(first.status).toBe('conflict')
    expect(describeOutcome(first)).toContain('has to be settled by hand')
    git.fetch('origin')
    expect(git.resolveRef('origin/sub-pr')).toBe(headOid)
  })

  /** `sub-pr` and main edit one file, and main moves the pointer from s1 to s2 with no conflict. */
  function makeFileConflict(): void {
    const { git } = fx.worker
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    editOut('pr')
    git.push('origin', 'sub-pr')
    git.checkout('main')
    editOut('main')
    pin(s2)
    git.push('origin', 'main')
    makePlainPr()
  }

  test.each([
    ['merge', 'edits the file', {}],
    ['merge', 'edits the file', { submodules: 'off' }],
    ['merge', 'stages everything', {}],
    ['merge', 'deletes the submodule folder', { submodules: 'off' }],
    ['rebase', 'stages everything', { onRebaseConflict: 'repair' }],
  ] as const)(
    "by %s, a repair that %s keeps the base's submodule pointer, with %j",
    async (strategy, what, set) => {
      makeFileConflict()
      const { first, second } = await repairBoth(
        async ({ worktree }) => {
          writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
          if (what === 'stages everything') fx.worker.git.at(worktree).add(['.'])
          if (what === 'deletes the submodule folder') {
            rmSync(join(worktree, 'deps'), { recursive: true })
          }
          return { ok: true, note: 'fixed' }
        },
        set,
        strategy,
      )
      expect(first).toMatchObject({ status: 'updated', pushed: true })
      expect(pinned('sub-pr')).toBe(s2)
      expect(second).toMatchObject({ status: 'updated', pushed: true })
    },
  )

  /** Main and the PR conflict in a file, and main puts `inPlace` where the submodule was. */
  function makeRemovedSubmodule(inPlace: 'nothing' | 'a folder'): void {
    const { git, dir } = fx.worker
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    editOut('pr')
    git.push('origin', 'sub-pr')
    git.checkout('main')
    git.rawChecked(['rm', '-qf', 'deps/sub', '.gitmodules'])
    rmSync(join(dir, 'deps/sub'), { recursive: true, force: true })
    if (inPlace === 'a folder') {
      mkdirSync(join(dir, 'deps/sub'), { recursive: true })
      writeFileSync(join(dir, 'deps/sub/own.txt'), 'own\n')
      git.add(['deps/sub/own.txt'])
    }
    editOut('main')
    git.push('origin', 'main')
    makePlainPr()
  }

  test.each([
    ['merge', 'nothing', []],
    ['merge', 'a folder', ['deps/sub/own.txt']],
    ['rebase', 'nothing', []],
    ['rebase', 'a folder', ['deps/sub/own.txt']],
  ] as const)(
    'by %s, a submodule the base removed for %s is not committed again',
    async (strategy, inPlace, files) => {
      makeRemovedSubmodule(inPlace)
      const { first, second } = await repairBoth(
        ({ worktree }) => {
          writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
          return Promise.resolve({ ok: true, note: 'fixed' })
        },
        strategy === 'rebase' ? { onRebaseConflict: 'repair' } : {},
        strategy,
      )
      expect(first).toMatchObject({ status: 'updated', pushed: true })
      const { git } = fx.worker
      git.fetch('origin')
      const tree = git.rawChecked(['ls-tree', '-r', '--name-only', 'origin/sub-pr', 'deps/']).stdout
      expect(tree.split('\n').filter((l) => l !== '')).toEqual(files)
      expect(second).toMatchObject({ status: 'updated', pushed: true })
    },
  )

  test.runIf(canHandOver())(
    "a rebase handed over keeps the base's submodule pointer and lets it be verified",
    async () => {
      makeFileConflict()
      const run = sees()
      const { first } = await repairBoth(
        ({ worktree, handoff }) => {
          const tree = fx.worker.git.at(worktree)
          writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
          tree.add(['build/out.txt'])
          tree.rebaseContinue({ env: handoff!.env })
          return Promise.resolve({ ok: true, note: 'done' })
        },
        { onRebaseConflict: 'handoff', verifyVerbs: ['test'] },
        'rebase',
        run,
      )
      expect(first).toMatchObject({
        status: 'updated',
        pushed: true,
        repaired: [{ kind: 'conflict', note: 'done', mode: 'handoff', stops: 1 }],
      })
      expect(run.seen[0]).toBe(true)
      expect(pinned('sub-pr')).toBe(s2)
    },
  )

  test('a submodule the PR adds after the commit that conflicted is checked out for verify', async () => {
    const { git } = fx.worker
    editOut('base')
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    editOut('pr')
    pin(s1, true)
    git.push('origin', 'sub-pr')
    git.checkout('main')
    editOut('main')
    git.push('origin', 'main')
    makePlainPr()
    const seen: string[] = []
    const { first } = await repairBoth(
      ({ worktree }) => {
        writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
        return Promise.resolve({ ok: true, note: 'fixed' })
      },
      { onRebaseConflict: 'repair', verifyVerbs: ['test'] },
      'rebase',
      (_verb, cwd) => {
        const file = join(cwd, 'deps/sub/f.txt')
        seen.push(existsSync(file) ? readFileSync(file, 'utf8') : 'none')
        return ok
      },
    )
    expect(first).toMatchObject({ status: 'updated', pushed: true })
    expect(seen[0]).toBe('one\n')
    expect(pinned('sub-pr')).toBe(s1)
  })

  test('with submodules: off, a repair settles what replaces a submodule both sides removed', async () => {
    const { git } = fx.worker
    const replace = (text: string): void => {
      git.rawChecked(['rm', '-qf', 'deps/sub'])
      writeFileSync(join(fx.worker.dir, 'deps/sub'), `${text}\n`)
      git.add(['deps/sub'])
      git.commit({ message: `${text} file` })
    }
    git.checkout('main')
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    replace('pr')
    git.push('origin', 'sub-pr')
    git.checkout('main')
    replace('main')
    git.push('origin', 'main')
    git.fetch('origin')
    makePlainPr()
    const { first } = await repairBoth(
      ({ worktree }) => {
        rmSync(join(worktree, 'deps/sub'), { recursive: true, force: true })
        writeFileSync(join(worktree, 'deps/sub'), 'both\n')
        return Promise.resolve({ ok: true, note: 'fixed' })
      },
      { submodules: 'off' },
    )
    expect(first).toMatchObject({ status: 'updated', pushed: true })
    git.fetch('origin')
    expect(git.showAtRev('origin/sub-pr', 'deps/sub')).toBe('both\n')
  })

  test.each([
    ['checks out another commit', (wt: string) => new Git(join(wt, 'deps/sub')).checkout(s3)],
    [
      'stages another commit',
      (wt: string) =>
        new Git(wt).rawChecked(['update-index', '--cacheinfo', `160000,${s3},deps/sub`]),
    ],
    ['drops it', (wt: string) => new Git(wt).rawChecked(['rm', '-fq', 'deps/sub'])],
    [
      'adds a repository',
      (wt: string) => {
        const git = new Git(wt)
        git.rawChecked(['clone', '-q', subDir, 'extra'])
      },
    ],
  ])('a repair that %s of a submodule is rejected, and nothing is pushed', async (_, move) => {
    makeFileConflict()
    const { git } = fx.worker
    const headOid = git.resolveRef('origin/sub-pr')
    const { first, second } = await repairBoth(async ({ worktree }) => {
      writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
      move(worktree)
      return { ok: true, note: 'fixed' }
    })
    expect(first).toMatchObject({ status: 'failed' })
    expect(describeOutcome(first)).toMatch(
      /^repair \(conflict\) changed the submodule (deps\/sub|extra), which has to be settled by hand/,
    )
    git.fetch('origin')
    expect(git.resolveRef('origin/sub-pr')).toBe(headOid)
    expect(second).toMatchObject({ status: 'updated', pushed: true })
  })

  /** Check the submodule out at the commit the index pins, as a repair that builds may need to. */
  function checkOutSubmodule(worktree: string): void {
    new Git(worktree).rawChecked(['submodule', 'update', '--init'])
  }

  test('with submodules: off, a repair may check the submodule out at its commit', async () => {
    makeFileConflict()
    const { first, second } = await repairBoth(
      async ({ worktree }) => {
        checkOutSubmodule(worktree)
        writeFileSync(join(worktree, 'build', 'out.txt'), 'both\n')
        return { ok: true, note: 'fixed' }
      },
      { submodules: 'off' },
    )
    expect(first).toMatchObject({ status: 'updated', pushed: true })
    expect(pinned('sub-pr')).toBe(s2)
    expect(second).toMatchObject({ status: 'updated', pushed: true })
  })

  test('with submodules: off, a checkout a repair left does not move the pointer at a later stop', async () => {
    const { git } = fx.worker
    pin(s1, true)
    git.push('origin', 'main')
    git.checkout('main', { branch: 'sub-pr' })
    editOut('pr')
    // Moves the pointer, and conflicts again.
    git.rawChecked(['update-index', '--cacheinfo', `160000,${s2},deps/sub`])
    editOut('pr again')
    git.push('origin', 'sub-pr')
    git.checkout('main')
    editOut('main')
    git.push('origin', 'main')
    makePlainPr()
    let stops = 0
    const { first } = await repairBoth(
      async ({ worktree }) => {
        stops += 1
        if (stops === 1) checkOutSubmodule(worktree)
        writeFileSync(join(worktree, 'build', 'out.txt'), `both ${stops}\n`)
        return { ok: true, note: 'fixed' }
      },
      { submodules: 'off', onRebaseConflict: 'repair' },
      'rebase',
    )
    expect(stops).toBe(2)
    expect(first).toMatchObject({ status: 'updated', pushed: true })
    expect(pinned('sub-pr')).toBe(s2)
  })

  test.each([
    ['merge', {}],
    ['rebase', { onRebaseConflict: 'repair' }],
  ] as const)(
    'by %s, a submodule that will not check out ends the PR before its repair',
    async (strategy, set) => {
      const { git } = fx.worker
      pin(s1, true)
      git.push('origin', 'main')
      git.checkout('main', { branch: 'sub-pr' })
      editOut('pr')
      git.push('origin', 'sub-pr')
      git.checkout('main')
      editOut('main')
      // A commit the submodule does not have.
      pin('1234567890123456789012345678901234567890')
      git.push('origin', 'main')
      git.fetch('origin')
      const calls: RepairRequest[] = []
      const [result] = await updateAll(
        git,
        [target({ head: 'sub-pr', headOid: git.resolveRef('origin/sub-pr'), strategy })],
        settings({
          repair: async (req) => {
            calls.push(req)
            return { ok: true, note: 'fixed' }
          },
          repairOn: ['conflict'],
          ...set,
        }),
        recorder(),
        { apply: true, worktreeRoot: wtRoot },
      )
      expect(calls).toEqual([])
      expect(result!.outcome).toMatchObject({ status: 'failed', unrecorded: true })
      expect(describeOutcome(result!.outcome)).toMatch(/^submodule setup failed: /)
    },
  )

  test('a verify that writes in the submodule does not end the run at its repair', async () => {
    makeBehindPr(moveMain)
    makePlainPr()
    let runs = 0
    const run: RunVerb = (_verb, cwd) => {
      const sub = join(cwd, 'deps', 'sub')
      if (existsSync(sub)) writeFileSync(join(sub, 'report.txt'), 'x\n')
      runs += 1
      return runs === 1 ? nope : ok
    }
    const { first, second } = await repairBoth(
      async ({ worktree }) => {
        writeFileSync(join(worktree, 'fix.txt'), 'fixed\n')
        return { ok: true, note: 'fixed' }
      },
      { verifyVerbs: ['test'] },
      'merge',
      run,
    )
    expect(first).toMatchObject({ status: 'updated', pushed: true })
    expect(pinned('sub-pr')).toBe(s1)
    expect(second).toMatchObject({ status: 'updated', pushed: true })
  })

  test('both sides moving the pointer names the two commits', async () => {
    makeBehindPr(() => pin(s3))
    // The branch moves it too, to s2.
    const { git } = fx.worker
    git.checkout('sub-pr')
    pin(s2)
    git.push('origin', 'sub-pr')
    git.checkout('main')
    git.fetch('origin')
    const out = await update({}, recorder())
    expect(out.status).toBe('conflict')
    if (out.status !== 'conflict') throw new Error('unreachable')
    expect(out.needsHuman).toEqual([
      {
        path: 'deps/sub',
        why: `submodule pointer moved on both sides: base ${s3}, branch ${s2}; it has to be settled by hand`,
      },
    ])
  })
})

describe('updateAll', () => {
  let fx: ReturnType<typeof makeBareAndWorker>

  beforeEach(() => {
    fx = makeBareAndWorker({ initialBranch: 'main' })
    fx.worker.commit('initial', { 'README.md': 'fixture\n' })
    fx.worker.git.push('origin', 'main')
    fx.worker.git.fetch('origin')
  })
  afterEach(() => fx.cleanup())

  test('one stuck PR does not stop the ones after it', async () => {
    const { git } = fx.worker
    for (const [branch, file] of [
      ['a', 'shared.ts'],
      ['b', 'other.txt'],
    ] as const) {
      git.checkout('main', { branch })
      fx.worker.commit(`${branch} work`, { [file]: `${branch}\n` })
      git.push('origin', branch)
    }
    git.checkout('main')
    fx.worker.commit('main moves', { 'shared.ts': 'main\n' })
    git.push('origin', 'main')
    git.fetch('origin')

    const streamed: number[] = []
    const results = await updateAll(
      git,
      [target({ number: 1, head: 'a' }), target({ number: 2, head: 'b' })],
      SETTINGS,
      recorder(),
      {
        apply: true,
        worktreeRoot: join(fx.worker.dir, '.pr-update', 'run'),
        onResult: (r) => streamed.push(r.number),
      },
    )
    expect(results.map((r) => r.outcome.status)).toEqual(['conflict', 'updated'])
    // Reported as each PR finishes, so a caller can show progress during a long run.
    expect(streamed).toEqual([1, 2])
    expect(tally(results)).toEqual({ updated: 1, 'up-to-date': 0, conflict: 1, failed: 0 })
  })

  test('a forwarded signal stops the run before the next PR is updated', async () => {
    const { git } = fx.worker
    for (const branch of ['a', 'b']) {
      git.checkout('main', { branch })
      fx.worker.commit(`${branch} work`, { [`${branch}.txt`]: `${branch}\n` })
      git.push('origin', branch)
    }
    git.checkout('main')
    git.fetch('origin')

    const skipped: unknown[] = []
    const results = await updateAll(
      git,
      [target({ number: 1, head: 'a' }), target({ number: 2, head: 'b' })],
      SETTINGS,
      recorder(),
      {
        apply: true,
        worktreeRoot: join(fx.worker.dir, '.pr-update', 'abort'),
        onResult: () => {
          forwarded.signal = 'SIGINT'
        },
        onSkip: (s) => skipped.push(s),
      },
    )
    forwarded.signal = undefined
    expect(results.map((r) => r.number)).toEqual([1])
    expect(skipped).toEqual([
      { repo: 'o/r', number: 2, head: 'b', reason: 'not updated: the run was stopped by SIGINT' },
    ])
  })

  test('with a lock, it lets go once the worktree is added and takes it again to remove it', async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'a' })
    fx.worker.commit('a work', { 'a.txt': 'a\n' })
    git.push('origin', 'a')
    git.checkout('main')
    git.fetch('origin')

    const worktreeRoot = join(fx.worker.dir, '.pr-update', 'locked')
    const listed = (): boolean =>
      git.worktrees().some((w) => w.path.endsWith(join('.pr-update', 'locked')))
    const events: string[] = []
    await updateAll(git, [target({ number: 1, head: 'a' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot,
      lock: {
        added: () => events.push(`added: listed ${listed()}`),
        keeping: () => {
          throw new Error('nothing failed, so nothing is kept')
        },
        removing: (_worktree, remove) => {
          events.push(`removing: listed ${listed()}`)
          remove()
          events.push(`removed: listed ${listed()}`)
        },
      },
      onResult: (r) => events.push(`result ${r.number}`),
    })
    expect(events).toEqual([
      'added: listed true',
      'result 1',
      'removing: listed true',
      'removed: listed false',
    ])
  })

  test('with a lock and no targets, it lets go at once and adds no worktree', async () => {
    const { git } = fx.worker
    const before = git.worktrees().length
    const events: string[] = []
    const results = await updateAll(git, [], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: join(fx.worker.dir, '.pr-update', 'none'),
      lock: {
        added: () => events.push('added'),
        keeping: () => {
          throw new Error('nothing failed, so nothing is kept')
        },
        removing: () => {
          throw new Error('no worktree was added, so none is removed')
        },
      },
    })
    expect(results).toEqual([])
    expect(events).toEqual(['added'])
    expect(git.worktrees()).toHaveLength(before)
  })

  test("untracked output one PR's verify left is not committed into the next PR", async () => {
    const { git } = fx.worker
    for (const [branch, file] of [
      ['first', 'a.txt'],
      ['second', 'build/out.txt'],
    ] as const) {
      git.checkout('main', { branch })
      fx.worker.commit(`${branch} work`, { [file]: `${branch}\n` })
      git.push('origin', branch)
    }
    git.checkout('main')
    fx.worker.commit('main moves', { 'build/out.txt': 'main\n' })
    git.push('origin', 'main')
    git.fetch('origin')

    // `check` writes a report that is not ignored, as a test runner's junit file is.
    const runVerb: RunVerb = (verb, cwd) => {
      if (verb === 'check') writeFileSync(join(cwd, 'report.xml'), '<ok/>\n')
      if (verb === 'regen') writeFileSync(join(cwd, 'build', 'out.txt'), 'regenerated\n')
      return ok
    }
    const results = await updateAll(
      git,
      [target({ number: 1, head: 'first' }), target({ number: 2, head: 'second' })],
      settings({ verifyVerbs: ['check'], resolvers: [{ paths: ['build/**'], run: 'regen' }] }),
      runVerb,
      { apply: true, worktreeRoot: join(fx.worker.dir, '.pr-update', 'leftovers') },
    )
    expect(results.map((r) => r.outcome.status)).toEqual(['updated', 'updated'])

    git.fetch('origin')
    // The second PR's merge resolution stages `.`, which would have swept it in.
    expect(git.showAtRev('origin/second', 'build/out.txt')).toBe('regenerated\n')
    expect(git.showAtRev('origin/second', 'report.xml')).toBeNull()
  })

  test('the ephemeral worktree and its scratch branch are gone afterwards', async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'solo' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'solo')
    git.checkout('main')
    fx.worker.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'main')
    git.fetch('origin')

    const root = join(fx.worker.dir, '.pr-update', 'teardown')
    await updateAll(git, [target({ head: 'solo' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: root,
    })

    expect(existsSync(root)).toBe(false)
    expect(git.worktrees().some((w) => w.path === root)).toBe(false)
    expect(git.branches().filter((b) => b.startsWith(WORK_BRANCH))).toEqual([])
  })

  test('two runs in one repository at once each get their own scratch branch', async () => {
    const { git } = fx.worker
    for (const name of ['first', 'second']) {
      git.checkout('main', { branch: name })
      fx.worker.commit(name, { [`${name}.txt`]: `${name}\n` })
      git.push('origin', name)
    }
    git.checkout('main')
    fx.worker.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'main')
    git.fetch('origin')

    // Run names as a run makes them: this process's pid and a time after it started.
    const now = Date.now()
    const roots = [now, now + 1].map((t) =>
      join(fx.worker.dir, '.pr-update', `${process.pid}.${t}`),
    )
    // Whether the first run's worktree was still there when the second began its PR: the second's
    // cleanup of killed runs' worktrees must not take it.
    const firstThere: boolean[] = []
    const run = (head: string, root: string, prepare?: () => void) =>
      updateAll(git, [target({ head, number: head === 'first' ? 1 : 2 })], SETTINGS, recorder(), {
        apply: true,
        worktreeRoot: root,
        prepare: (t) => {
          prepare?.()
          return t
        },
      })
    const [a, b] = await Promise.all([
      run('first', roots[0]!),
      run('second', roots[1]!, () => firstThere.push(existsSync(roots[0]!))),
    ])

    expect(a.map((r) => r.outcome.status)).toEqual(['updated'])
    expect(b.map((r) => r.outcome.status)).toEqual(['updated'])
    expect(firstThere).toEqual([true])
    expect(git.branches().filter((x) => x.startsWith(WORK_BRANCH))).toEqual([])
  })

  test('a scratch worktree left by a dead run is removed before the next run', async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'after' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'after')
    git.checkout('main')
    fx.worker.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'main')
    git.fetch('origin')
    // No process has pid 0x7ffffffe, so this worktree's run is dead.
    const stale = join(fx.worker.dir, '.pr-update', '2147483646.1')
    git.worktreeAdd(stale, { branch: scratchBranch(stale), startPoint: 'origin/main' })

    const results = await updateAll(git, [target({ head: 'after' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: join(fx.worker.dir, '.pr-update', 'next'),
    })
    expect(results.map((r) => r.outcome.status)).toEqual(['updated'])
    expect(existsSync(stale)).toBe(false)
  })

  // The real probes: Windows, or a platform whose start times cannot be read, answers alive.
  test.skipIf(process.platform === 'win32' || processStartedAt(process.ppid) === null)(
    "a scratch worktree whose pid now names a later-started process is a dead run's, and is removed",
    async () => {
      const { git } = fx.worker
      git.checkout('main', { branch: 'after' })
      fx.worker.commit('work', { 'a.txt': 'a\n' })
      git.push('origin', 'after')
      git.checkout('main')
      fx.worker.commit('main moves', { 'b.txt': 'b\n' })
      git.push('origin', 'main')
      git.fetch('origin')
      // The parent process is alive, but it started long after this name's time: it reuses a
      // dead run's pid.
      const stale = join(fx.worker.dir, '.pr-update', `${process.ppid}.1`)
      git.worktreeAdd(stale, { branch: scratchBranch(stale), startPoint: 'origin/main' })

      const results = await updateAll(git, [target({ head: 'after' })], SETTINGS, recorder(), {
        apply: true,
        worktreeRoot: join(fx.worker.dir, '.pr-update', 'next'),
      })
      expect(results.map((r) => r.outcome.status)).toEqual(['updated'])
      expect(existsSync(stale)).toBe(false)
      expect(git.branches().filter((b) => b.startsWith(WORK_BRANCH))).toEqual([])
    },
  )

  test("a scratch worktree named for this process is a live run's, and stays, though no run holds it", async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'after' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'after')
    git.checkout('main')
    fx.worker.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'main')
    git.fetch('origin')
    // Named as a run of this process names it, with a time after the process started.
    const live = join(fx.worker.dir, '.pr-update', `${process.pid}.${Date.now()}`)
    git.worktreeAdd(live, { branch: scratchBranch(live), startPoint: 'origin/main' })

    const results = await updateAll(git, [target({ head: 'after' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: join(fx.worker.dir, '.pr-update', 'next'),
    })
    expect(results.map((r) => r.outcome.status)).toEqual(['updated'])
    expect(existsSync(live)).toBe(true)
    expect(git.branches()).toContain(scratchBranch(live))
    git.worktreeRemove(live, { force: true })
    git.try.deleteBranch(scratchBranch(live), { force: true })
  })

  test("a scratch worktree not named <pid>.<time> is not a run's, and stays, as prune leaves it", async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'after' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'after')
    git.checkout('main')
    fx.worker.commit('main moves', { 'b.txt': 'b\n' })
    git.push('origin', 'main')
    git.fetch('origin')
    const other = join(fx.worker.dir, '.pr-update', 'not-a-run')
    git.worktreeAdd(other, { branch: scratchBranch(other), startPoint: 'origin/main' })

    const results = await updateAll(git, [target({ head: 'after' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: join(fx.worker.dir, '.pr-update', 'next'),
    })
    expect(results.map((r) => r.outcome.status)).toEqual(['updated'])
    expect(existsSync(other)).toBe(true)
    git.worktreeRemove(other, { force: true })
    git.try.deleteBranch(scratchBranch(other), { force: true })
  })

  test("a dead run's scratch worktree git will not remove (a locked one) stays, with its branch", async () => {
    const { git } = fx.worker
    git.checkout('main', { branch: 'after' })
    fx.worker.commit('work', { 'a.txt': 'a\n' })
    git.push('origin', 'after')
    git.checkout('main')
    git.fetch('origin')
    const root = join(fx.worker.dir, '.pr-update')
    const stale = join(root, '2147483646.1')
    git.worktreeAdd(stale, { branch: scratchBranch(stale), startPoint: 'origin/main' })
    const tip = git.resolveRef(scratchBranch(stale))
    git.raw(['worktree', 'lock', '--reason', 'held', stale])

    const results = await updateAll(git, [target({ head: 'after' })], SETTINGS, recorder(), {
      apply: true,
      worktreeRoot: join(root, 'next'),
      records: ownedUnder([root]),
    })
    expect(results.map((r) => r.outcome.status)).toEqual(['up-to-date'])
    expect(git.worktrees().some((w) => w.path.endsWith('2147483646.1'))).toBe(true)
    expect(git.resolveRef(scratchBranch(stale))).toBe(tip)
    expect(existsSync(stale)).toBe(true)
  })

  test('removeWorktree removes once with --force, and reports what git will not remove', () => {
    const { git } = fx.worker
    const root = join(fx.worker.dir, '.pr-update')
    const tree = join(root, 'locked')
    git.worktreeAdd(tree, { detach: true, startPoint: 'origin/main' })
    writeFileSync(join(tree, 'uncommitted.txt'), 'x\n')
    git.raw(['worktree', 'lock', '--reason', 'held', tree])
    const left = removeWorktree(git, tree, ownedUnder([root]))
    expect(left).toContain(`${tree} stays: git would not remove it`)
    expect(existsSync(join(tree, 'uncommitted.txt'))).toBe(true)
    git.raw(['worktree', 'unlock', tree])
    expect(removeWorktree(git, tree, ownedUnder([root]))).toBeUndefined()
    expect(existsSync(tree)).toBe(false)
    expect(git.worktrees().some((w) => w.path.endsWith('locked'))).toBe(false)
  })

  test('an empty run creates no worktree at all', async () => {
    const { git } = fx.worker
    const root = join(fx.worker.dir, '.pr-update', 'never')
    expect(
      await updateAll(git, [], SETTINGS, recorder(), { apply: true, worktreeRoot: root }),
    ).toEqual([])
    expect(existsSync(root)).toBe(false)
  })
})

describe('isStalePush', () => {
  test('recognizes the rejections that mean "re-run", not "go look"', async () => {
    expect(isStalePush('stale')).toBe(true)
    expect(isStalePush('non-fast-forward')).toBe(true)
    expect(isStalePush('lock-failed')).toBe(true)
    expect(isStalePush('already-exists')).toBe(true)
  })

  test('a rejection that fails the same way on every run is not stale', async () => {
    // Running again would not help, and saying it would mislead the user.
    expect(isStalePush('ref-conflict')).toBe(false)
    expect(isStalePush('hook-declined')).toBe(false)
    expect(isStalePush('tag-exists')).toBe(false)
    expect(isStalePush('atomic-failed')).toBe(false)
    expect(isStalePush('other')).toBe(false)
  })
})

describe('targetGitEnv', () => {
  test('turns hooks, rerere and background maintenance off with no parent git config', () => {
    expect(targetGitEnv({})).toEqual({
      GIT_CONFIG_COUNT: '4',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/dev/null',
      GIT_CONFIG_KEY_1: 'rerere.enabled',
      GIT_CONFIG_VALUE_1: 'false',
      GIT_CONFIG_KEY_2: 'maintenance.auto',
      GIT_CONFIG_VALUE_2: 'false',
      GIT_CONFIG_KEY_3: 'gc.auto',
      GIT_CONFIG_VALUE_3: '0',
      GIT_CONFIG_PARAMETERS:
        "'core.hooksPath'='/dev/null' 'rerere.enabled'='false' 'maintenance.auto'='false' 'gc.auto'='0'",
    })
  })

  test('appends after the git config the parent already set, -c settings included', () => {
    expect(
      targetGitEnv({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_PARAMETERS: "'rerere.enabled'='true'" }),
    ).toEqual({
      GIT_CONFIG_COUNT: '6',
      GIT_CONFIG_KEY_2: 'core.hooksPath',
      GIT_CONFIG_VALUE_2: '/dev/null',
      GIT_CONFIG_KEY_3: 'rerere.enabled',
      GIT_CONFIG_VALUE_3: 'false',
      GIT_CONFIG_KEY_4: 'maintenance.auto',
      GIT_CONFIG_VALUE_4: 'false',
      GIT_CONFIG_KEY_5: 'gc.auto',
      GIT_CONFIG_VALUE_5: '0',
      GIT_CONFIG_PARAMETERS:
        "'rerere.enabled'='true' 'core.hooksPath'='/dev/null' 'rerere.enabled'='false' 'maintenance.auto'='false' 'gc.auto'='0'",
    })
  })

  test('sets extra config after the rest, so a call can pass the whole set and turn rerere back on', () => {
    const env = targetGitEnv({}, [['rerere.enabled', 'true']])
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '5',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_KEY_1: 'rerere.enabled',
      GIT_CONFIG_VALUE_1: 'false',
      GIT_CONFIG_KEY_4: 'rerere.enabled',
      GIT_CONFIG_VALUE_4: 'true',
    })
    expect(env.GIT_CONFIG_PARAMETERS).toMatch(/'gc\.auto'='0' 'rerere\.enabled'='true'$/)
  })
})
