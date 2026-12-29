/**
 * `check` and `run` on a worker repository with a bare remote.
 *
 * Fixture rows:
 *   - `merged-a`, `merged-b`: merged into main and pushed — safe to delete
 *     locally and on the remote, no risk to allow.
 *   - `unmerged`: one commit main lacks — needs `abandon-unmerged`.
 *   - worktree `wt-a` on `wt-branch` at main: clean, deletable.
 */

import { afterEach, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

import { spawnRunner, type CommandResult, type CommandRunner } from '@osdlc/command-seam'
import { Git, PUSH_REJECTIONS } from '@osdlc/typed-git'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { cannedGh, commitFile, git, gitDirOf, settleHead, sh } from './helpers.ts'
import { resolveApproval, type Approval } from '../src/approval.ts'
import { candidatesOf } from '../src/candidates.ts'
import {
  archiveCandidates,
  archiveProblem,
  check,
  prunableWorktrees,
  PruneListUnreadable,
  removeCandidate,
  REMOVAL_CODES,
  run,
  type CheckOptions,
  type Preview,
  type RunOptions,
} from '../src/clean.ts'
import { PLAN_VERSION, parsePlan, plan, readPlan, writePlan, type Plan } from '../src/plan.ts'
import type { Receipt } from '../src/receipt.ts'
import { summarizeRun } from '../src/render.ts'
import { networkRemoteKey } from '../src/repository.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'
import { RepoCleanerError, type ErrorCode, type Row, type Sweep } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

interface Fixture {
  root: string
  bare: string
  worktree: string
}

function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  const commit = (msg: string): void => {
    sh(root, ['commit', '--allow-empty', '-m', msg])
  }
  commit('initial')
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  for (const name of ['merged-a', 'merged-b']) {
    sh(root, ['checkout', '-q', '-b', name])
    commit(`feat: ${name}`)
    sh(root, ['push', '-q', '-u', 'origin', name])
    sh(root, ['checkout', '-q', 'main'])
    sh(root, ['merge', '-q', '--no-ff', '-m', `Merge ${name}`, name])
  }
  sh(root, ['push', '-q', 'origin', 'main'])
  sh(root, ['checkout', '-q', '-b', 'unmerged'])
  commit('wip: unmerged')
  sh(root, ['checkout', '-q', 'main'])
  const worktree = join(pair.parent, 'wt-a')
  sh(root, ['worktree', 'add', '-q', '-b', 'wt-branch', worktree, 'main'])
  // git reports worktree paths resolved (`/private/var` on macOS).
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree) }
}

/** Commit on `wt-branch` in the worktree and merge it into main, so both can go. */
function mergeWorktreeBranch(fx: Fixture): void {
  sh(fx.worktree, ['commit', '--allow-empty', '-m', 'feat: worktree work'])
  sh(fx.root, ['merge', '-q', '--no-ff', '-m', 'Merge wt-branch', 'wt-branch'])
  sh(fx.root, ['push', '-q', 'origin', 'main'])
}

/** A sweep of every kind, remote branches judged on the refs on disk, no provider. */
function sweepOf(targets: string[], cwd: string, extra: SweepOptions = {}): Sweep {
  return sweep(targets, { remotes: [''], offline: true, provider: 'none', cwd, ...extra })
}

function makePlan(root: string, extra: SweepOptions = {}): Plan {
  return plan(sweepOf([root], root, extra))
}

/** The `wt` row's id. */
const wt = (path: string) => `worktree:${path}` as const

function preview(fx: Fixture, p: Plan, approval: Approval, opts: CheckOptions = {}): Preview {
  return check(p, approval, { cwd: fx.root, ...opts })
}

function apply(
  fx: Fixture,
  p: Plan,
  approval: Approval,
  opts: RunOptions = {},
): { receipt: Receipt; receiptPath: string } {
  const receiptPath = join(fx.root, '.receipts', 'test.json')
  const receipt = run(check(p, approval, { cwd: fx.root }), {
    cwd: fx.root,
    receiptPath,
    source: 'plan.json',
    ...opts,
  })
  return { receipt, receiptPath }
}

/** The error `fn` throws, which must be a {@link RepoCleanerError}. */
function refusal(fn: () => unknown): RepoCleanerError {
  try {
    fn()
  } catch (err) {
    if (err instanceof RepoCleanerError) return err
    throw err
  }
  throw new Error('expected a RepoCleanerError, but nothing was thrown')
}

function expectRefused(fn: () => unknown, code: ErrorCode, message?: RegExp | string): void {
  const err = refusal(fn)
  expect(err.code).toBe(code)
  if (message !== undefined) expect(err.message).toMatch(message)
}

const refs = (root: string): string =>
  sh(root, ['for-each-ref', '--format=%(refname) %(objectname)'])
const remoteHeads = (bare: string): string => sh(bare, ['for-each-ref', '--format=%(refname)'])

/** A fresh temp directory, removed after the test. */
function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('check and run fetch as the plan did', () => {
  /** A plan of `merged-a`'s local row, and a push to `main` the worker has not fetched. */
  function setup(fetch: boolean) {
    const fx = buildFixture()
    const p = makePlan(fx.root, { offline: !fetch })
    const other = join(tempDir('rc-other-'), 'c')
    sh(dirname(other), ['clone', '-q', fx.bare, other])
    sh(other, ['commit', '-q', '--allow-empty', '-m', 'moved on'])
    sh(other, ['push', '-q', 'origin', 'main'])
    return { fx, plan: p, remoteMain: sh(fx.bare, ['rev-parse', 'main']) }
  }
  const runIt = (fx: Fixture, p: Plan) =>
    run(check(p, { select: ['branch:merged-a'] }, { cwd: fx.root }), { cwd: fx.root })

  test("the run's own re-check reports a listing that fails only at the run", () => {
    const fx = buildFixture()
    const good = cannedGh([])
    const failing = cannedGh([], { listError: 'boom: rate limited' })
    const p = makePlan(fx.root, { provider: 'github', gh: good })
    const shown = check(p, { select: ['branch:merged-a'] }, { cwd: fx.root, gh: good })
    expect(shown.notes).toEqual([])
    const heard: { repo: string; note: string }[] = []
    const receipt = run(shown, { cwd: fx.root, gh: failing, onNotes: (n) => heard.push(...n) })
    expect(receipt.status).toBe('complete')
    expect(heard).toHaveLength(1)
    expect(heard[0]?.repo).toBe(realpathSync(fx.root))
    expect(heard[0]?.note).toMatch(/^Listing PRs with `gh api` failed \(.*rate limited/)
  })

  test('a plan swept after a fetch is re-checked after one', () => {
    const { fx, plan: p, remoteMain } = setup(true)
    expect(p.repos[0]!.fetched).toEqual(['origin'])
    expect(runIt(fx, p).status).toBe('complete')
    expect(sh(fx.root, ['rev-parse', 'origin/main'])).toBe(remoteMain)
  })

  test('a plan that did not fetch is not fetched', () => {
    const { fx, plan: p, remoteMain } = setup(false)
    expect(p.repos[0]!.fetched).toEqual([])
    expect(runIt(fx, p).status).toBe('complete')
    expect(sh(fx.root, ['rev-parse', 'origin/main'])).not.toBe(remoteMain)
  })

  test('a plan repository marked fetched is fetched, whatever the sweep did', () => {
    const { fx, plan: p, remoteMain } = setup(false)
    p.repos[0]!.fetched = ['origin']
    expect(runIt(fx, p).status).toBe('complete')
    expect(sh(fx.root, ['rev-parse', 'origin/main'])).toBe(remoteMain)
  })

  test('a failed fetch fails the run before any step', () => {
    const { fx, plan: p } = setup(true)
    sh(fx.root, ['remote', 'set-url', 'origin', join(tmpdir(), 'rc-missing.git')])
    expect(() => runIt(fx, p)).toThrow(/fetch of origin failed/)
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
  })

  test('a plan repository without the fetched field is refused', () => {
    expectRefused(
      () =>
        parsePlan(
          JSON.stringify({
            version: PLAN_VERSION,
            createdAt: 'x',
            options: {
              only: ['branch'],
              remotes: [],
              offline: false,
              against: null,
              provider: 'none',
              branch: null,
            },
            repos: [{ root: '/r', rows: [] }],
          }),
          'old.json',
        ),
      'bad-plan',
      /bad plan old\.json/,
    )
  })
})

describe('the re-check of an offline plan', () => {
  test('refuses the run, touching nothing, when the remote cannot be asked', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    // ls-remote fails; the tracking refs on disk still name merged-a.
    sh(fx.root, ['config', 'remote.origin.uploadpack', '/bin/false'])
    const approval = { select: ['remote:origin/merged-a', 'branch:merged-a'] }
    expect(() => check(p, approval, { cwd: fx.root })).toThrow(
      /`git ls-remote origin` failed .*nothing was run/,
    )
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-a')
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
  })
})

describe('a remote branch deleted between the re-check and the push', () => {
  test('is reported as gone, not deleted, and its tracking ref goes too', () => {
    const fx = buildFixture()
    const id = 'remote:origin/merged-a'
    const preview = check(makePlan(fx.root), { select: [id] }, { cwd: fx.root })
    const receipt = run(preview, {
      cwd: fx.root,
      source: 'plan.json',
      // The re-check has seen the branch; someone deletes it before the push.
      onStart: () => sh(fx.bare, ['update-ref', '-d', 'refs/heads/merged-a']),
    })
    expect(receipt.status).toBe('complete')
    const step = receipt.steps.find((s) => s.row === id)!
    expect([step.action, step.result, step.gone]).toEqual(['delete-remote', 'ok', true])
    expect(step.verification).toBe('already gone from origin')
    expect(refs(fx.root)).not.toContain('refs/remotes/origin/merged-a ')
    expect(summarizeRun(receipt)).toMatchObject({
      deleted: { worktree: 0, branch: 0, remote: 0 },
      gone: 1,
    })
  })
})

describe('sparing a remote branch (#583)', () => {
  const SPARE = 'remote:origin/merged-a'
  const LOCAL = 'branch:merged-a'

  /** A push to `merged-a` on the remote from another clone. */
  function moveRemote(fx: Fixture): string {
    const other = join(tempDir('rc-keep-'), 'c')
    sh(dirname(other), ['clone', '-q', '-b', 'merged-a', fx.bare, other])
    sh(other, ['commit', '-q', '--allow-empty', '-m', 'more'])
    sh(other, ['push', '-q', 'origin', 'merged-a'])
    return sh(fx.bare, ['rev-parse', 'merged-a'])
  }
  const runIt = (fx: Fixture, p: Plan, extra: RunOptions = {}) =>
    run(check(p, { select: [LOCAL], spare: [SPARE] }, { cwd: fx.root }), {
      cwd: fx.root,
      source: 'plan.json',
      ...extra,
    })

  test('the remote branch stays, its tip checked first; the local branch goes', () => {
    const fx = buildFixture()
    const receipt = runIt(fx, makePlan(fx.root))
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['verify-remote', 'ok'],
      ['delete-branch', 'ok'],
    ])
    expect(receipt.steps[0]!.verification).toBe('tip unchanged; spared')
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-a')
    expect(refs(fx.root)).not.toContain('refs/heads/merged-a ')
    expect(summarizeRun(receipt).deleted).toEqual({ worktree: 0, branch: 1, remote: 0 })
  })

  test('a spared branch that moved since the plan refuses the run, touching nothing', () => {
    const fx = buildFixture()
    // Fetched, so the re-check sees the remote's tip rather than the ref on disk.
    const p = makePlan(fx.root, { offline: false })
    moveRemote(fx)
    expectRefused(
      () => runIt(fx, p),
      'spared-changed',
      /spared remote:origin\/merged-a moved since the plan/,
    )
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
  })

  test('one that moves after the re-check stops the run at its tip check', () => {
    const fx = buildFixture()
    let moved = ''
    const receipt = runIt(fx, makePlan(fx.root), { onStart: () => (moved = moveRemote(fx)) })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.action).toBe('verify-remote')
    expect(receipt.steps[0]!.error).toContain(`moved to ${moved}`)
    expect(receipt.steps[1]!.result).toBe('pending')
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
    expect(summarizeRun(receipt).notRun).toBe(1)
  })

  for (const offline of [false, true]) {
    test(`${offline ? 'offline' : 'online'}, one deleted on the remote after the re-check stops the run at its tip check`, () => {
      const fx = buildFixture()
      const gone = () => sh(fx.bare, ['update-ref', '-d', 'refs/heads/merged-a'])
      const receipt = runIt(fx, makePlan(fx.root, { offline }), { onStart: gone })
      expect(receipt.status).toBe('failed')
      expect(receipt.steps[0]!.error).toContain('is gone from origin')
      expect(receipt.steps[1]!.result).toBe('pending')
      expect(refs(fx.root)).toContain('refs/heads/merged-a ')
    })
  }

  test('offline, one the remote deleted after the plan refuses the run, and its local branch stays', () => {
    const fx = buildFixture()
    // The offline plan read the tracking ref; the re-check asks the remote.
    const p = makePlan(fx.root)
    sh(fx.bare, ['update-ref', '-d', 'refs/heads/merged-a'])
    expectRefused(
      () => runIt(fx, p),
      'spared-changed',
      /spared remote:origin\/merged-a is no longer on the remote; refusing to run/,
    )
    // The spared remote branch was the local work's backup: nothing is deleted.
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
  })

  test('spared through one clone, the branch is not deleted through another', () => {
    const fx = buildFixture()
    // The second clone names its remote `upstream`, so `remote:origin/merged-a` names one row.
    const second = tempDir('repo-cleaner-clone-')
    sh(second, ['clone', '-q', '-o', 'upstream', fx.bare, 'b'])
    // As git reports them: macOS puts the temp dir behind a symlink (/var to /private/var).
    const [rootA, rootB] = [realpathSync(fx.root), join(second, 'b')]
    const p = plan(sweepOf([rootA, rootB], fx.root))
    expect(p.repos.map((r) => r.root).sort()).toEqual([rootA, rootB].sort())
    const receipt = run(check(p, { spare: [SPARE] }, { cwd: fx.root }), {
      cwd: fx.root,
      source: '(test)',
    })
    expect(receipt.status).toBe('complete')
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-a')
    expect(receipt.dropped).toContainEqual({
      repo: rootB,
      row: 'remote:upstream/merged-a',
      reason: 'spared',
      detail: `the same remote branch is spared through ${rootA}`,
    })
    expect(receipt.steps.some((s) => s.action === 'delete-remote' && s.row === SPARE)).toBe(false)
    expect(
      receipt.steps.some(
        (s) => s.action === 'delete-remote' && s.row === 'remote:upstream/merged-a',
      ),
    ).toBe(false)
  })

  test('the spare check is the tip alone: PR facts that changed do not refuse it', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const row = p.repos[0]!.rows.find((r) => r.id === SPARE)!
    // As if the plan had seen an open PR that has since closed: same sha, other facts.
    row.fingerprint = { ...row.fingerprint, prNumber: 7, prState: 'OPEN' }
    expect(runIt(fx, p).status).toBe('complete')
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-a')
  })

  test('a spared row with no planned tip is refused rather than checked against nothing', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const row = p.repos[0]!.rows.find((r) => r.id === SPARE)!
    const { sha: _sha, ...rest } = row.fingerprint
    row.fingerprint = rest
    expectRefused(
      () => runIt(fx, p),
      'spared-changed',
      /spared remote:origin\/merged-a moved since the plan \(planned undefined/,
    )
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
  })

  test('a row cannot be both picked and spared', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    expectRefused(
      () => preview(fx, p, { select: [LOCAL, SPARE], spare: [SPARE] }),
      'conflict',
      /both picked and spared/,
    )
  })

  test('with no rows picked, every other row applies and the spared one is checked', () => {
    const fx = buildFixture()
    const p = preview(fx, makePlan(fx.root), { spare: [SPARE] })
    expect(p.steps[0]!.action).toBe('verify-remote')
    expect(p.steps.some((s) => s.action === 'delete-remote' && s.row === SPARE)).toBe(false)
    expect(p.steps.some((s) => s.action === 'delete-branch' && s.row === LOCAL)).toBe(true)
  })
})

describe('sparing a worktree or a local branch', () => {
  test('a spared local branch is not deleted; the rest of the plan runs', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const shown = preview(fx, p, { spare: ['branch:merged-a'] })
    expect(shown.steps.some((s) => s.row === 'branch:merged-a')).toBe(false)
    expect(shown.dropped.some((d) => d.row === 'branch:merged-a')).toBe(false)
    expect(shown.steps.some((s) => s.row === 'branch:merged-b')).toBe(true)

    const receipt = run(shown, { cwd: fx.root })
    expect(receipt.status).toBe('complete')
    expect(refs(fx.root)).toContain('refs/heads/merged-a ')
    expect(refs(fx.root)).not.toContain('refs/heads/merged-b ')
    // A spared local branch has no tip check; that is for remote branches.
    expect(receipt.steps.some((s) => s.action === 'verify-remote')).toBe(false)
  })

  test('a spared worktree stays, and holds the branch it would have freed', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    expect(p.repos[0]!.rows.map((r) => r.id)).toEqual(
      expect.arrayContaining([wt(fx.worktree), 'branch:wt-branch']),
    )
    const shown = preview(fx, p, { spare: [wt(fx.worktree)] })
    expect(shown.steps.some((s) => s.row === wt(fx.worktree))).toBe(false)
    expect(shown.dropped.filter((d) => d.row === 'branch:wt-branch')).toEqual([
      {
        repo: p.repos[0]!.root,
        row: 'branch:wt-branch',
        reason: 'held',
        detail: `checked out in ${fx.worktree}, which this run does not remove`,
      },
    ])

    const receipt = run(shown, { cwd: fx.root })
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(true)
    expect(refs(fx.root)).toContain('refs/heads/wt-branch ')
  })

  test('the same worktree picked rather than spared goes, its branch with it', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    const shown = preview(fx, p, { select: [wt(fx.worktree), 'branch:wt-branch'] })
    expect(shown.dropped).toEqual([])
    expect(shown.steps.map((s) => s.row)).toEqual([wt(fx.worktree), 'branch:wt-branch'])
  })
})

describe('naming rows', () => {
  test('a bare name picks the one row that has it', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const shown = preview(fx, p, { select: ['merged-a'] })
    expect(shown.approval.select).toEqual([{ repo: p.repos[0]!.root, id: 'branch:merged-a' }])
    expect(shown.steps.map((s) => [s.action, s.row])).toEqual([
      ['delete-branch', 'branch:merged-a'],
    ])
  })

  test('a remote branch by bare name, and a worktree by its path or a path relative to cwd', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const root = p.repos[0]!.root
    expect(resolveApproval(p, { select: ['origin/merged-a'] }, fx.root).select).toEqual([
      { repo: root, id: 'remote:origin/merged-a' },
    ])
    for (const path of [fx.worktree, relative(fx.root, fx.worktree)]) {
      expect(resolveApproval(p, { select: [path] }, fx.root).select).toEqual([
        { repo: root, id: wt(fx.worktree) },
      ])
    }
  })

  test('a name two plan repositories share is ambiguous, by bare name and by id', () => {
    const a = buildFixture()
    const b = buildFixture()
    const p = plan(sweepOf([a.root, b.root], a.root))
    for (const name of ['merged-a', 'branch:merged-a']) {
      expectRefused(() => preview(a, p, { select: [name] }), 'ambiguous', /matches 2 rows/)
      // Sparing errs toward leaving alone: a bare name spares it in each repository.
      if (name.includes(':')) expectRefused(() => preview(a, p, { spare: [name] }), 'ambiguous')
      else
        expect(
          preview(a, p, { spare: [name] }).steps.some((st) => st.row === 'branch:merged-a'),
        ).toBe(false)
      expectRefused(
        () => preview(a, p, { allow: [{ risk: 'abandon-unmerged', row: name }] }),
        'ambiguous',
      )
    }
  })
})

describe('a worktree whose HEAD only a remote branch holds (#659)', () => {
  function pushedWorktree(): Fixture & { plan: Plan } {
    const fx = buildFixture()
    const topic = join(dirname(fx.worktree), 'wt-topic')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'topic', topic])
    sh(topic, ['commit', '--allow-empty', '-m', 'topic work'])
    sh(topic, ['push', '-q', '-u', 'origin', 'topic'])
    const p = plan(sweep([fx.root], { remotes: [''], provider: 'none', cwd: fx.root }))
    return { ...fx, worktree: realpathSync(topic), plan: p }
  }

  test('the worktree alone runs without abandon-unmerged', () => {
    const fx = pushedWorktree()
    const shown = preview(fx, fx.plan, { select: [wt(fx.worktree)] })
    expect(shown.dropped).toEqual([])
    expect(shown.steps.some((s) => s.row === wt(fx.worktree))).toBe(true)
  })

  test('with the remote branch picked too, it is dropped until abandon-unmerged is allowed', () => {
    const fx = pushedWorktree()
    const pick = [wt(fx.worktree), 'remote:origin/topic']
    const remoteAllowed = { risk: 'abandon-unmerged', row: 'remote:origin/topic' } as const
    const refused = preview(fx, fx.plan, { pick, allow: [remoteAllowed] })
    expect(refused.dropped.find((d) => d.row === wt(fx.worktree))).toMatchObject({
      reason: 'not-allowed',
      detail: expect.stringContaining('needs abandon-unmerged'),
    })
    const allowed = preview(fx, fx.plan, {
      pick,
      allow: [remoteAllowed, { risk: 'abandon-unmerged', row: wt(fx.worktree) }],
    })
    expect(allowed.dropped.some((d) => d.row === wt(fx.worktree))).toBe(false)
  })
})

/** A plan of `fx`'s worktrees alone. */
const planWorktrees = (fx: Fixture): Plan =>
  plan(sweep([fx.root], { only: ['worktree'], cwd: fx.root }))

/** A detached worktree of `fx` at main, its HEAD `days` old (years when absent). */
function snapshot(fx: Fixture, days?: number): string {
  const path = join(tempDir('rc-snap-'), 'snap')
  sh(fx.root, ['worktree', 'add', '-q', '--detach', path, 'main'])
  settleHead(path, days)
  return realpathSync(path)
}

describe('a row planned as review that turned delete by waiting', () => {
  test('runs only when picked', () => {
    const fx = buildFixture()
    const snap = snapshot(fx, 6.9)
    const p = planWorktrees(fx)
    expect(p.repos[0]!.rows.find((r) => r.id === wt(snap))?.verdict).toBe('review')
    // Hours pass.
    settleHead(snap, 7.1)
    const drops = preview(fx, p, {}).dropped.filter((d) => d.row === wt(snap))
    expect(drops).toMatchObject([
      {
        reason: 'needs-pick',
        detail: expect.stringMatching(/^planned as review, now delete: clean; detached at/),
      },
    ])
    const { receipt } = apply(fx, p, {})
    expect(receipt.status).toBe('complete')
    expect(receipt.steps).toEqual([])
    expect(existsSync(snap)).toBe(true)

    expect(apply(fx, p, { pick: [wt(snap)] }).receipt.status).toBe('complete')
    expect(existsSync(snap)).toBe(false)
  })

  test('planned as delete, it runs with no pick', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    const { receipt } = apply(fx, planWorktrees(fx), {})
    expect(receipt.steps.map((s) => [s.row, s.result])).toEqual([[wt(snap), 'ok']])
    expect(existsSync(snap)).toBe(false)
  })
})

describe('a worktree worked on after it was judged', () => {
  test('a commit on a detached HEAD, just before the remove, stops it', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    const judged = sh(snap, ['rev-parse', 'HEAD'])
    const { receipt } = apply(
      fx,
      planWorktrees(fx),
      {},
      {
        onStep: () => void commitFile(snap, 'late.txt', 'late\n', 'late work'),
      },
    )
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]).toMatchObject({
      action: 'remove-worktree',
      result: 'failed',
      error: expect.stringMatching(new RegExp(`^refused: HEAD of .* judged at ${judged}$`)),
    })
    expect(existsSync(join(snap, 'late.txt'))).toBe(true)
  })

  test('a commit on a HEAD detached for a while, back on its branch before the remove, stops it', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const branch = sh(fx.worktree, ['symbolic-ref', '--short', 'HEAD'])
    const { receipt } = apply(
      fx,
      planWorktrees(fx),
      {},
      {
        onStep: () => {
          sh(fx.worktree, ['checkout', '-q', '--detach'])
          commitFile(fx.worktree, 'late.txt', 'late\n', 'late work')
          sh(fx.worktree, ['checkout', '-q', branch])
        },
      },
    )
    expect(receipt.steps[0]).toMatchObject({
      action: 'remove-worktree',
      result: 'failed',
      error: `refused: HEAD of ${fx.worktree} moved since it was judged`,
    })
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('git gc between the plan and the run, or before the remove, stops nothing on a branch', () => {
    for (const late of [false, true]) {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const log = join(gitDirOf(fx.worktree), 'logs', 'HEAD')
      expect(readFileSync(log, 'utf-8')).not.toBe('')
      const p = planWorktrees(fx)
      const gc = (): void => {
        // The entries of the fixture are years old, so they expire.
        sh(fx.root, ['gc', '-q'])
        expect(readFileSync(log, 'utf-8')).toBe('')
      }
      if (!late) gc()
      // Picked: without its reflog, nothing says that the branch was ever used.
      const pick = { pick: [`worktree:${fx.worktree}`] }
      const { receipt } = apply(fx, p, pick, late ? { onStep: gc } : {})
      expect(receipt.dropped).toEqual([])
      expect(receipt.steps[0]).toMatchObject({ action: 'remove-worktree', result: 'ok' })
    }
  })

  test('a git operation begun just before the remove stops it, on a branch too', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = planWorktrees(fx)
    const { receipt } = apply(
      fx,
      p,
      {},
      {
        onStep: () => void git(['rebase', '--exec', 'false', 'HEAD~1'], fx.worktree),
      },
    )
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]?.error).toBe(`refused: a rebase is in progress in ${fx.worktree}`)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('one begun between the plan and the check drops a pick as changed, whatever is allowed', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    const p = planWorktrees(fx)
    sh(snap, ['bisect', 'start', 'HEAD', 'HEAD~2'])
    sh(snap, ['checkout', '-q', '--detach', 'main'])
    const approval = { pick: [wt(snap)], allow: [{ risk: 'abandon-unmerged' as const }] }
    const { dropped } = preview(fx, p, approval)
    expect(dropped.find((d) => d.row === wt(snap))?.reason).toBe('changed')
  })

  test('one the plan showed goes when picked and allowed; the archive does not stand in', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    sh(snap, ['bisect', 'start', 'HEAD', 'HEAD~2'])
    const p = planWorktrees(fx)
    const reason = (approval: Approval, opts: CheckOptions = {}) =>
      preview(fx, p, approval, opts).dropped.find((d) => d.row === wt(snap))
    expect(reason({ pick: [wt(snap)] })).toMatchObject({
      reason: 'not-allowed',
      detail: 'needs abandon-unmerged',
    })
    expect(
      reason({ pick: [wt(snap)], allow: [{ risk: 'discard-archived' }] }, { archive: {} }),
    ).toMatchObject({ reason: 'not-allowed', detail: 'needs abandon-unmerged' })
    const { receipt } = apply(fx, p, {
      pick: [wt(snap)],
      allow: [{ risk: 'abandon-unmerged' }],
    })
    expect(receipt.status).toBe('complete')
    expect(existsSync(snap)).toBe(false)
  })
})

describe('a detached worktree whose reflog alone holds commits', () => {
  test('the archive does not stand in for them', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    commitFile(snap, 'left.txt', 'left\n', 'left behind')
    sh(snap, ['checkout', '-q', '--detach', 'main'])
    const p = planWorktrees(fx)
    const approval = { pick: [wt(snap)], allow: [{ risk: 'discard-archived' as const }] }
    const { dropped } = preview(fx, p, approval, { archive: {} })
    expect(dropped.find((d) => d.row === wt(snap))).toMatchObject({
      reason: 'not-allowed',
      detail: 'needs abandon-unmerged',
    })
  })
})

describe('a detached worktree whose HEAD only a remote branch holds', () => {
  test('is dropped when the run deletes that branch too', () => {
    const fx = buildFixture()
    const snap = snapshot(fx)
    commitFile(snap, 'topic.txt', 'topic\n', 'topic work')
    sh(snap, ['push', '-q', 'origin', 'HEAD:refs/heads/solo'])
    settleHead(snap)
    const p = plan(sweep([fx.root], { remotes: [''], provider: 'none', cwd: fx.root }))
    expect(p.repos[0]!.rows.find((r) => r.id === wt(snap))?.verdict).toBe('delete')
    const drops = (approval: Approval) =>
      preview(fx, p, approval).dropped.filter((d) => d.row === wt(snap))
    expect(drops({ select: [wt(snap)] })).toEqual([])
    expect(
      drops({
        select: [wt(snap), 'remote:origin/solo'],
        allow: [{ risk: 'abandon-unmerged', row: 'remote:origin/solo' }],
      }),
    ).toHaveLength(1)
  })
})

describe('a worktree held by two remote branches (#659)', () => {
  test('deleting only one of them leaves the worktree to run', () => {
    const fx = buildFixture()
    const topic = join(dirname(fx.worktree), 'wt-two')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'two', topic])
    sh(topic, ['commit', '--allow-empty', '-m', 'two work'])
    sh(topic, ['push', '-q', '-u', 'origin', 'two'])
    sh(topic, ['push', '-q', 'origin', 'HEAD:refs/heads/two-copy'])
    const p = plan(sweep([fx.root], { remotes: [''], provider: 'none', cwd: fx.root }))
    const row = realpathSync(topic)
    const shown = preview(fx, p, {
      select: [wt(row), 'remote:origin/two'],
      allow: [{ risk: 'abandon-unmerged', row: 'remote:origin/two' }],
    })
    expect(shown.dropped.some((d) => d.row === wt(row))).toBe(false)
  })
})

describe('unusedAllows', () => {
  test('lists the allows no row that runs carries', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const shown = preview(fx, p, {
      select: ['branch:merged-a', 'branch:unmerged'],
      allow: [
        'abandon-unmerged',
        'discard-changes',
        { risk: 'abandon-unmerged', row: 'branch:merged-a' },
      ],
    })
    expect(shown.steps.map((s) => s.row)).toEqual(['branch:merged-a', 'branch:unmerged'])
    expect(shown.unusedAllows).toEqual([
      { risk: 'discard-changes', row: null },
      { risk: 'abandon-unmerged', row: 'branch:merged-a' },
    ])
  })

  test('an allow for a row that is dropped is unused', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    sh(fx.root, ['branch', '-D', 'unmerged'])
    const shown = preview(fx, p, {
      select: ['branch:unmerged'],
      allow: [{ risk: 'abandon-unmerged', row: 'branch:unmerged' }],
    })
    expect(shown.dropped.map((d) => d.reason)).toEqual(['gone'])
    expect(shown.unusedAllows).toEqual([{ risk: 'abandon-unmerged', row: 'branch:unmerged' }])
  })

  test('none when every allow is used', () => {
    const fx = buildFixture()
    const shown = preview(fx, makePlan(fx.root), {
      select: ['branch:unmerged'],
      allow: ['abandon-unmerged'],
    })
    expect(shown.unusedAllows).toEqual([])
  })
})

describe('resolveApproval refuses', () => {
  /** A hand-built plan of one repository. */
  function handPlan(options: Partial<Plan['options']> = {}): Plan {
    const row = (id: string) =>
      ({
        id,
        verdict: 'delete',
        action: 'delete',
        risks: [],
        fingerprint: {},
      }) as Plan['repos'][number]['rows'][number]
    return {
      version: PLAN_VERSION,
      createdAt: 'x',
      options: {
        only: ['worktree', 'branch', 'remote'],
        remotes: [''],
        fetch: false,
        offline: true,
        against: null,
        provider: 'none',
        branch: null,
        ...options,
      },
      repos: [
        {
          root: '/r',
          remotes: ['origin'],
          fetched: [],
          rows: [row('branch:feat/x'), row('branch:feat/y'), row('remote:origin/feat/x')],
        },
      ],
    }
  }
  const resolve = (approval: Approval, p: Plan = handPlan()) => resolveApproval(p, approval, '/r')

  test('resolves rows by id and by bare name, each once', () => {
    expect(
      resolve({
        select: ['branch:feat/x', 'feat/x', 'remote:origin/feat/x'],
        spare: ['feat/y'],
        allow: ['confirm-open-pr', { risk: 'abandon-unmerged', row: 'feat/x' }],
      }),
    ).toEqual({
      select: [
        { repo: '/r', id: 'branch:feat/x' },
        { repo: '/r', id: 'remote:origin/feat/x' },
      ],
      pick: [],
      aged: [],
      spare: [{ repo: '/r', id: 'branch:feat/y' }],
      spareMatched: [],
      allow: [
        { risk: 'confirm-open-pr', row: null },
        { risk: 'abandon-unmerged', row: { repo: '/r', id: 'branch:feat/x' } },
      ],
    })
  })

  test('a bare path holding a colon is a bare name, not a kind', () => {
    const p = handPlan()
    p.repos[0]!.rows.push({ ...p.repos[0]!.rows[0]!, id: 'worktree:/w/a:b' })
    expect(resolveApproval(p, { select: ['/w/a:b'] }, '/').select).toEqual([
      { repo: '/r', id: 'worktree:/w/a:b' },
    ])
  })

  test('bad-input: an unknown kind, a kind with no name, an empty row, an unknown risk', () => {
    expectRefused(() => resolve({ select: ['tag:v1'] }), 'bad-input', /expected <kind>:<name>/)
    expectRefused(() => resolve({ select: ['branch:'] }), 'bad-input', /no name/)
    expectRefused(() => resolve({ spare: [''] }), 'bad-input', /empty row/)
    expectRefused(
      () => resolve({ allow: ['delete-everything' as 'abandon-unmerged'] }),
      'bad-input',
      /unknown risk "delete-everything"/,
    )
  })

  test('conflict: a row both picked and spared', () => {
    expectRefused(
      () => resolve({ select: ['feat/x'], spare: ['branch:feat/x'] }),
      'conflict',
      'branch:feat/x is both picked and spared',
    )
  })

  test('conflict: an allow for a spared row, or for a row outside the selection', () => {
    expectRefused(
      () =>
        resolve({ spare: ['feat/y'], allow: [{ risk: 'abandon-unmerged', row: 'branch:feat/y' }] }),
      'conflict',
      /branch:feat\/y is spared/,
    )
    expectRefused(
      () =>
        resolve({
          select: ['feat/x'],
          allow: [{ risk: 'abandon-unmerged', row: 'branch:feat/y' }],
        }),
      'conflict',
      /branch:feat\/y is not selected/,
    )
    // With no pick every row is selected, so an allow for any unspared row stands.
    expect(resolve({ allow: [{ risk: 'abandon-unmerged', row: 'feat/y' }] }).allow).toEqual([
      { risk: 'abandon-unmerged', row: { repo: '/r', id: 'branch:feat/y' } },
    ])
  })

  test('conflict: a row of a kind the plan did not sweep', () => {
    const p = handPlan({ only: ['branch'] })
    for (const approval of [
      { select: ['worktree:/w'] },
      { spare: ['remote:origin/feat/x'] },
      { allow: [{ risk: 'discard-changes' as const, row: 'worktree:/w' }] },
    ]) {
      expectRefused(() => resolve(approval, p), 'conflict', /the sweep has no \w+ rows/)
    }
  })

  test('conflict: a branch or remote row that is not the plan branch', () => {
    const p = handPlan({ branch: 'feat/x' })
    expectRefused(
      () => resolve({ select: ['branch:feat/y'] }, p),
      'conflict',
      /is not a row of --branch feat\/x/,
    )
    expectRefused(
      () => resolve({ spare: ['remote:origin/feat/y'] }, p),
      'conflict',
      /is not a row of --branch feat\/x/,
    )
    expect(resolve({ select: ['branch:feat/x', 'remote:origin/feat/x'] }, p).select).toHaveLength(2)
  })

  test('not-found: a row the plan does not have', () => {
    for (const approval of [
      { select: ['branch:main'] },
      { spare: ['branch:nope'] },
      { allow: [{ risk: 'abandon-unmerged' as const, row: 'remote:origin/nope' }] },
    ]) {
      expectRefused(() => resolve(approval), 'not-found', /no such row in the plan/)
    }
  })

  test('a bare --spare name no row has spares nothing, as a glob that matches nothing', () => {
    const r = resolve({ spare: ['nope', 'nope/*'] })
    expect([...r.spare, ...r.spareMatched]).toEqual([])
  })

  test('ambiguous: a bare name two rows share, or an id in two repositories', () => {
    const p = handPlan()
    p.repos.push({ ...p.repos[0]!, root: '/s' })
    expectRefused(() => resolve({ select: ['branch:feat/y'] }, p), 'ambiguous', /matches 2 rows/)
    // One repository, two kinds: `x` is both a branch and a remote's name.
    const q = handPlan()
    q.repos[0]!.rows.push({ ...q.repos[0]!.rows[0]!, id: 'remote:feat/x' })
    expectRefused(() => resolve({ select: ['feat/x'] }, q), 'ambiguous')
    expect(resolve({ select: ['branch:feat/x'] }, q).select).toEqual([
      { repo: '/r', id: 'branch:feat/x' },
    ])
  })

  test('check refuses before sweeping anything', () => {
    // `/r` is no repository: a refusal must come before any re-sweep reads it.
    expectRefused(() => check(handPlan(), { select: ['branch:main'] }, { cwd: '/' }), 'not-found')
  })
})

describe('check and run', () => {
  // Root writes into a read-only directory, so the receipt can always be saved there.
  test.skipIf(process.getuid?.() === 0)(
    'onStepDone hears each finished step, even when the receipt then cannot be saved',
    () => {
      const fx = buildFixture()
      const p = makePlan(fx.root)
      const receiptDir = join(fx.root, '.receipts')
      const done: string[] = []
      const runIt = () =>
        run(check(p, { select: ['branch:merged-a'] }, { cwd: fx.root }), {
          cwd: fx.root,
          receiptPath: join(receiptDir, 'r.json'),
          source: 'plan.json',
          // The receipt is saved once before the first step; lock its directory
          // once that has happened, so the save after the step fails.
          onStep: () => chmodSync(receiptDir, 0o500),
          onStepDone: (_i, _n, step) => done.push(`${step.action}:${step.result}`),
        })
      cleanups.push(() => chmodSync(receiptDir, 0o700))
      expect(runIt).toThrow()
      expect(done).toEqual(['delete-branch:ok'])
    },
  )

  test('runs worktree, local, remote in order and verifies each', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const { receipt, receiptPath } = apply(fx, p, {
      select: ['remote:origin/merged-a', 'branch:merged-a', wt(fx.worktree)],
    })

    expect(receipt.status).toBe('complete')
    expect(receipt.dropped).toEqual([])
    expect(receipt.steps.map((s) => s.action)).toEqual([
      'remove-worktree',
      'delete-branch',
      'delete-remote',
    ])
    expect(receipt.steps.every((s) => s.result === 'ok')).toBe(true)
    expect(existsSync(fx.worktree)).toBe(false)
    expect(refs(fx.root)).not.toContain('refs/heads/merged-a ')
    expect(remoteHeads(fx.bare)).not.toContain('refs/heads/merged-a')
    expect(new Git(fx.root).configGet('branch.merged-a.remote')).toBeNull()
    const saved = JSON.parse(readFileSync(receiptPath, 'utf-8')) as Receipt
    expect(saved).toMatchObject({ version: 3, plan: 'plan.json', status: 'complete' })
    expect(saved.steps[1]).toMatchObject({
      row: 'branch:merged-a',
      action: 'delete-branch',
      expectedSha: expect.stringMatching(/^[0-9a-f]{40}$/),
    })
  })

  test('removes a merged worktree and deletes its branch in one run', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    const { receipt } = apply(fx, p, { select: ['branch:wt-branch', wt(fx.worktree)] })

    expect(receipt.dropped).toEqual([])
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['remove-worktree', 'ok'],
      ['delete-branch', 'ok'],
    ])
    expect(existsSync(fx.worktree)).toBe(false)
    expect(refs(fx.root)).not.toContain('refs/heads/wt-branch ')
  })

  test('a branch freed by its worktree is not deleted without that worktree', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    expect(p.repos[0]!.rows.some((r) => r.id === 'branch:wt-branch')).toBe(true)
    const { receipt } = apply(fx, p, { select: ['branch:wt-branch'] })

    expect(receipt.dropped.map((d) => [d.row, d.reason, d.detail])).toEqual([
      ['branch:wt-branch', 'held', `checked out in ${fx.worktree}, which this run does not remove`],
    ])
    expect(receipt.steps).toEqual([])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(refs(fx.root)).toContain('refs/heads/wt-branch ')
  })

  // src bug: picked alone, the re-sweep covers only branches (clean.ts:321), so
  // the worktree never frees the branch (sweep.ts:383) and the row drops as a
  // structural `keep`. Picked beside another worktree, the same row drops as
  // `held` — the reason for "a branch whose worktree this run does not remove".
  test('a freed branch picked without its worktree drops as held', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const shown = preview(fx, makePlan(fx.root), { select: ['branch:wt-branch'] })
    expect(shown.dropped.map((d) => [d.row, d.reason, d.detail])).toEqual([
      ['branch:wt-branch', 'held', `checked out in ${fx.worktree}, which this run does not remove`],
    ])
  })

  test('a freed branch picked with another worktree is dropped, not refused mid-run', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const other = join(dirname(fx.worktree), 'wt-b')
    sh(fx.root, ['worktree', 'add', '-q', other, 'merged-b'])
    const p = makePlan(fx.root)
    const { receipt } = apply(fx, p, { select: ['branch:wt-branch', wt(realpathSync(other))] })

    expect(receipt.dropped.map((d) => [d.row, d.reason, d.detail])).toEqual([
      ['branch:wt-branch', 'held', `checked out in ${fx.worktree}, which this run does not remove`],
    ])
    expect(receipt.status).toBe('complete')
    expect(refs(fx.root)).toContain('refs/heads/wt-branch ')
  })

  test('drops a branch that moved after the plan and leaves it alone', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    sh(fx.root, ['checkout', '-q', 'merged-a'])
    sh(fx.root, ['commit', '--allow-empty', '-m', 'late work'])
    sh(fx.root, ['checkout', '-q', 'main'])
    const before = refs(fx.root)

    const { receipt } = apply(fx, p, { select: ['branch:merged-a'] })

    expect(receipt.dropped.map((d) => d.reason)).toEqual(['changed'])
    expect(receipt.status).toBe('complete')
    expect(refs(fx.root)).toBe(before)
  })

  test('drops a row needing abandon-unmerged unless it is allowed', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const row = 'branch:unmerged'

    const refused = apply(fx, p, { select: [row] }).receipt
    expect(refused.dropped.map((d) => [d.reason, d.detail])).toEqual([
      ['not-allowed', 'needs abandon-unmerged'],
    ])
    expect(refs(fx.root)).toContain('refs/heads/unmerged ')

    const other = 'branch:merged-a'
    const wrongRow = apply(fx, p, {
      select: [row, other],
      allow: [{ risk: 'abandon-unmerged', row: other }],
    })
    expect(wrongRow.receipt.dropped.map((d) => d.reason)).toEqual(['not-allowed'])

    const allowed = apply(fx, p, { select: [row], allow: ['abandon-unmerged'] }).receipt
    expect(allowed.dropped).toEqual([])
    expect(allowed.status).toBe('complete')
    expect(refs(fx.root)).not.toContain('refs/heads/unmerged ')
  })

  test('a failing remote delete is recorded and the unrelated remote delete still runs', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const hook = join(fx.bare, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\necho rejected >&2\nexit 1\n')
    chmodSync(hook, 0o755)

    const { receipt, receiptPath } = apply(fx, p, {
      select: ['remote:origin/merged-a', 'remote:origin/merged-b'],
    })

    expect(receipt.status).toBe('failed')
    expect(receipt.steps.map((s) => s.result)).toEqual(['failed', 'failed'])
    // The summary, git's reason once in parentheses, then the reference text.
    const error = receipt.steps[0]!.error!
    expect(error).toMatch(/^\[remote rejected\] \([^()]+\): /)
    expect(error.slice(error.indexOf('): ') + 3)).toBe(PUSH_REJECTIONS['hook-declined'].message)
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-b')
    expect((JSON.parse(readFileSync(receiptPath, 'utf-8')) as Receipt).status).toBe('failed')
  })

  test('a failed worktree removal skips the branch it freed and nothing unrelated', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    // A process takes the worktree after the re-check, so its removal fails.
    let taken = false
    const busy = {
      alive: () => false,
      holders: () => (taken ? [{ pid: 1, command: 'node' }] : []),
    }
    const pick = [
      wt(fx.worktree),
      'branch:wt-branch',
      'branch:merged-a',
      'branch:merged-b',
      'remote:origin/merged-a',
    ] as const
    const { receipt } = apply(
      fx,
      p,
      { select: [...pick] },
      { probe: busy, onStart: () => (taken = true) },
    )

    const by = (action: string, row: string) =>
      receipt.steps.find((s) => s.action === action && s.row === row)!
    const removal = by('remove-worktree', wt(fx.worktree))
    expect(removal.result).toBe('failed')
    const freed = by('delete-branch', 'branch:wt-branch')
    expect(freed.result).toBe('skipped')
    expect(freed.error).toContain(`remove-worktree of ${wt(fx.worktree)}`)
    for (const row of ['branch:merged-a', 'branch:merged-b']) {
      expect(by('delete-branch', row).result).toBe('ok')
    }
    expect(by('delete-remote', 'remote:origin/merged-a').result).toBe('ok')
    expect(receipt.status).toBe('failed')
    expect(refs(fx.root)).toContain('refs/heads/wt-branch ')
    expect(existsSync(fx.worktree)).toBe(true)
    expect(refs(fx.root)).not.toContain('refs/heads/merged-a ')
    expect(summarizeRun(receipt)).toMatchObject({ failed: 1, skipped: 1, notRun: 0 })
  })

  test('a failed worktree step skips the repository-wide prune in that repository', () => {
    const fx = buildFixture()
    const other = join(fx.root, '..', 'wt-gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone-branch', other, 'main'])
    const gone = realpathSync(other)
    rmSync(join(fx.worktree, '.git'))
    rmSync(gone, { recursive: true, force: true })
    const p = makePlan(fx.root)
    // The record of `gone` is locked after the re-check, so its removal fails.
    const lockIt = (): void => {
      sh(fx.root, ['worktree', 'lock', gone])
    }
    const { receipt } = apply(fx, p, { select: [wt(fx.worktree), wt(gone)] }, { onStart: lockIt })
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['prune-worktrees', 'failed'],
      ['prune-worktrees', 'skipped'],
    ])
    expect(receipt.steps[1]!.error).toContain('prune-worktrees of')
  })

  test("a failed local branch delete skips that branch's remote delete only", () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    // The branch moves after the re-check, so its compare-and-swap delete fails.
    const move = (): void => {
      sh(fx.root, ['checkout', '-q', 'merged-a'])
      sh(fx.root, ['commit', '--allow-empty', '-m', 'late'])
      sh(fx.root, ['checkout', '-q', 'main'])
    }
    const { receipt } = apply(
      fx,
      p,
      { select: ['branch:merged-a', 'remote:origin/merged-a', 'remote:origin/merged-b'] },
      { onStart: move },
    )
    const results = Object.fromEntries(receipt.steps.map((s) => [s.row, s.result]))
    expect(results).toEqual({
      'branch:merged-a': 'failed',
      'remote:origin/merged-a': 'skipped',
      'remote:origin/merged-b': 'ok',
    })
    expect(remoteHeads(fx.bare)).toContain('refs/heads/merged-a')
    expect(remoteHeads(fx.bare)).not.toContain('refs/heads/merged-b')
  })

  test('check changes no ref and writes no receipt', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const before = refs(fx.root)

    const shown = preview(fx, p, { select: ['branch:merged-a', 'remote:origin/merged-a'] })

    expect(shown.steps.map((s) => s.action)).toEqual(['delete-branch', 'delete-remote'])
    expect(shown.steps.every((s) => s.result === 'would-run')).toBe(true)
    expect(refs(fx.root)).toBe(before)
    expect(existsSync(join(fx.root, '.receipts'))).toBe(false)
  })

  test('drops rows that are gone or no longer deletable', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    sh(fx.root, ['branch', '-D', 'merged-a'])
    sh(fx.root, ['worktree', 'add', '-q', join(fx.worktree, '..', 'wt-b'), 'merged-b'])

    const { receipt } = apply(fx, p, { select: ['branch:merged-a', 'branch:merged-b'] })

    expect(receipt.dropped.map((d) => [d.row, d.reason])).toEqual([
      ['branch:merged-a', 'gone'],
      // Its new worktree frees it, but this run does not remove that worktree.
      ['branch:merged-b', 'held'],
    ])
    expect(refs(fx.root)).toContain('refs/heads/merged-b ')
  })

  test('drops a planned worktree whose edits skip-worktree hides', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.root, 'tracked.txt'), 'x\n')
    sh(fx.root, ['add', 'tracked.txt'])
    sh(fx.root, ['commit', '-q', '-m', 'track'])
    sh(fx.worktree, ['merge', '-q', '--ff-only', 'main'])
    const p = makePlan(fx.root)
    expect(p.repos[0]!.rows.some((r) => r.id === wt(fx.worktree))).toBe(true)
    sh(fx.worktree, ['update-index', '--skip-worktree', 'tracked.txt'])
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'hidden edit\n')

    const { receipt, receiptPath } = apply(fx, p, { select: [wt(fx.worktree)] })

    expect(receipt.dropped).toMatchObject([
      { row: wt(fx.worktree), reason: 'blocked', detail: expect.stringMatching(/hidden|skip/i) },
    ])
    expect(receipt.steps).toEqual([])
    expect(readFileSync(join(fx.worktree, 'tracked.txt'), 'utf-8')).toBe('hidden edit\n')
    expect((JSON.parse(readFileSync(receiptPath, 'utf-8')) as Receipt).dropped).toEqual(
      receipt.dropped,
    )
  })

  test('a locked worktree is blocked in a new plan and is dropped from an old one', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    sh(fx.root, ['worktree', 'lock', fx.worktree])

    expect(makePlan(fx.root).repos[0]!.rows.find((r) => r.id === wt(fx.worktree))).toMatchObject({
      verdict: 'blocked',
      action: null,
    })
    const { receipt } = apply(fx, p, { select: [wt(fx.worktree)] })

    expect(receipt.dropped.map((d) => [d.reason, d.detail])).toEqual([
      ['blocked', expect.stringMatching(/lock/i)],
    ])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a row named twice runs once', () => {
    const fx = buildFixture()
    const { receipt } = apply(fx, makePlan(fx.root), {
      select: ['branch:merged-a', 'branch:merged-a', 'merged-a'],
    })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => s.action)).toEqual(['delete-branch'])
  })

  test('a spared gone worktree keeps its record while the rest of the run goes', () => {
    const fx = buildFixture()
    const other = join(fx.root, '..', 'wt-gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone-branch', other, 'main'])
    const gone = realpathSync(other)
    rmSync(fx.worktree, { recursive: true, force: true })
    rmSync(gone, { recursive: true, force: true })
    const { receipt } = apply(fx, makePlan(fx.root), {
      select: [wt(fx.worktree), 'branch:merged-a'],
      spare: [wt(gone)],
    })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => s.action)).toEqual(['prune-worktrees', 'delete-branch'])
    const listed = sh(fx.root, ['worktree', 'list', '--porcelain'])
    expect(listed).not.toContain(fx.worktree)
    expect(listed).toContain(gone)
  })

  test('a worktree left without its .git is not pruned while another gone one would go too', () => {
    const fx = buildFixture()
    const other = join(fx.root, '..', 'wt-gone')
    sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone-branch', other, 'main'])
    const gone = realpathSync(other)
    rmSync(join(fx.worktree, '.git'))
    rmSync(gone, { recursive: true, force: true })
    const p = makePlan(fx.root)

    // The repository-wide prune would also drop `gone`, which is not picked.
    const alone = preview(fx, p, { select: [wt(fx.worktree)] })
    expect(alone.steps).toEqual([])
    expect(alone.dropped).toMatchObject([
      { row: wt(fx.worktree), reason: 'blocked', detail: expect.stringContaining(gone) },
    ])

    // Picked together, `gone` goes by its own record first, then the prune.
    const { receipt } = apply(fx, p, { select: [wt(fx.worktree), wt(gone)] })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => [s.row, s.command.split(' ').slice(3).join(' ')])).toEqual([
      [wt(gone), `worktree remove ${gone}`],
      [wt(fx.worktree), 'worktree prune'],
    ])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(sh(fx.root, ['worktree', 'list', '--porcelain'])).not.toContain('wt-')
  })

  test('prunes a worktree whose directory is gone', () => {
    const fx = buildFixture()
    rmSync(fx.worktree, { recursive: true, force: true })
    const { receipt } = apply(fx, makePlan(fx.root), { select: [wt(fx.worktree)] })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]!.verification).toBe('unregistered')
  })

  test('refuses to unregister a worktree whose directory is there again', () => {
    const fx = buildFixture()
    const away = `${fx.worktree}-away`
    renameSync(fx.worktree, away)
    // Back between the re-check and the step, as a drive mounted again.
    const { receipt } = apply(
      fx,
      makePlan(fx.root),
      { select: [wt(fx.worktree)] },
      { onStep: () => renameSync(away, fx.worktree) },
    )
    expect(receipt.steps[0]).toMatchObject({ action: 'prune-worktrees', result: 'failed' })
    expect(receipt.steps[0]!.error).toContain('is there again')
    expect(existsSync(join(fx.worktree, '.git'))).toBe(true)
  })

  test('a worktree directory whose .git is gone is swept, then pruned and left in place', () => {
    const fx = buildFixture()
    rmSync(join(fx.worktree, '.git'))
    writeFileSync(join(fx.worktree, 'left.txt'), 'kept\n')

    const swept = sweepOf([fx.root], fx.root).repos[0]!
    expect(swept.error).toBeNull()
    const row = swept.rows.find((r) => r.id === wt(fx.worktree))!
    expect(row).toMatchObject({
      verdict: 'delete',
      action: 'prune',
      commands: [expect.stringContaining('worktree prune')],
    })
    expect(row.evidence).toMatchObject({ onDisk: false, directoryLeft: true })

    const { receipt } = apply(fx, makePlan(fx.root), { select: [wt(fx.worktree)] })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]!.action).toBe('prune-worktrees')
    expect(sh(fx.root, ['worktree', 'list'])).not.toContain(fx.worktree)
    expect(readFileSync(join(fx.worktree, 'left.txt'), 'utf-8')).toBe('kept\n')
  })

  test('a prune row whose .git came back is dropped, not turned into a remove', () => {
    const fx = buildFixture()
    const dotGit = readFileSync(join(fx.worktree, '.git'), 'utf-8')
    rmSync(join(fx.worktree, '.git'))
    const p = makePlan(fx.root)
    writeFileSync(join(fx.worktree, '.git'), dotGit)

    const { receipt } = apply(fx, p, { select: [wt(fx.worktree)] })
    expect(receipt.dropped.map((d) => d.reason)).toEqual(['changed'])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a branch name two repositories share applies in both', () => {
    const a = buildFixture()
    const b = buildFixture()
    const p = plan(sweepOf([a.root, b.root], a.root))
    expect(p.repos).toHaveLength(2)
    const receipt = run(check(p, {}, { cwd: a.root }), { cwd: a.root, source: '(test)' })
    expect(receipt.status).toBe('complete')
    expect(refs(a.root)).not.toContain('refs/heads/merged-a ')
    expect(refs(b.root)).not.toContain('refs/heads/merged-a ')
    // Named without a repository, the shared row is still ambiguous.
    expectRefused(
      () => check(p, { select: ['branch:merged-b'] }, { cwd: a.root }),
      'ambiguous',
      /sweep or plan only the repository it is in/,
    )
  })

  test('two clones of one remote delete its branch once; the second row is a duplicate', () => {
    const fx = buildFixture()
    // The second clone names its remote `upstream`, so each row has its own id.
    const second = tempDir('repo-cleaner-clone-')
    sh(second, ['clone', '-q', '-o', 'upstream', fx.bare, 'b'])
    const b = join(second, 'b')
    const p = plan(sweepOf([fx.root, b], fx.root))
    const receipt = run(
      check(
        p,
        { select: ['remote:origin/merged-a', 'remote:upstream/merged-a'] },
        { cwd: fx.root },
      ),
      { cwd: fx.root, source: '(test)' },
    )
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.filter((s) => s.action === 'delete-remote')).toHaveLength(1)
    expect(receipt.dropped).toMatchObject([
      { repo: b, row: 'remote:upstream/merged-a', reason: 'duplicate' },
    ])
    expect(remoteHeads(fx.bare)).not.toContain('refs/heads/merged-a')
  })

  test('a clone whose URL reaches the remote through insteadOf counts as the same remote', () => {
    const fx = buildFixture()
    const other = tempDir('repo-cleaner-clone-')
    sh(other, ['clone', '-q', '-o', 'upstream', fx.bare, 'b'])
    const b = join(other, 'b')
    sh(b, ['config', `url.${fx.bare}.insteadOf`, 'alias:project'])
    sh(b, ['remote', 'set-url', 'upstream', 'alias:project'])
    const p = plan(sweepOf([fx.root, b], fx.root))
    expect(p.repos.map((r) => r.root)).toContain(b)
    const shown = check(
      p,
      { select: ['remote:origin/merged-a', 'remote:upstream/merged-a'] },
      { cwd: fx.root },
    )
    expect(shown.dropped.map((d) => [d.repo, d.reason])).toEqual([[b, 'duplicate']])
  })

  test('local remotes `x` and `x.git` are different remotes', () => {
    const parent = tempDir('repo-cleaner-remotes-')
    const roots: string[] = []
    for (const bare of ['project', 'project.git']) {
      sh(parent, ['init', '-q', '--bare', '-b', 'main', bare])
      const work = join(parent, `work-${bare}`)
      sh(parent, ['clone', '-q', join(parent, bare), work])
      sh(work, ['commit', '-q', '--allow-empty', '-m', 'init'])
      sh(work, ['push', '-q', '-u', 'origin', 'main'])
      sh(work, ['push', '-q', 'origin', 'main:refs/heads/topic'])
      roots.push(work)
    }
    const p = plan(sweepOf(roots, parent))
    expect(p.repos).toHaveLength(2)
    const shown = check(p, {}, { cwd: parent })
    expect(shown.dropped.filter((d) => d.reason === 'duplicate')).toEqual([])
    expect(shown.steps.filter((s) => s.action === 'delete-remote')).toHaveLength(2)
  })

  test('a sweep given to check stands in for the re-sweep', () => {
    const fx = buildFixture()
    const swept = sweepOf([fx.root], fx.root)
    const pinned: Sweep = {
      ...swept,
      repos: swept.repos.map((r) => ({
        ...r,
        rows: r.rows.map((row): Row =>
          row.id === 'branch:merged-a' ? { ...row, action: null } : row,
        ),
      })),
    }
    const shown = preview(fx, plan(swept), { select: ['branch:merged-a'] }, { sweep: pinned })
    expect(shown.dropped.map((d) => d.reason)).toEqual(['keep'])
  })

  test('rows the preview dropped are recorded first in the receipt file', () => {
    const fx = buildFixture()
    const receiptPath = join(fx.root, 'r.json')
    const shown = preview(fx, makePlan(fx.root), { select: ['branch:merged-a', 'branch:unmerged'] })
    expect(shown.dropped.map((d) => [d.row, d.reason])).toEqual([
      ['branch:unmerged', 'not-allowed'],
    ])
    run(shown, { cwd: fx.root, receiptPath, source: '(test)' })
    const saved = JSON.parse(readFileSync(receiptPath, 'utf-8')) as Receipt
    expect(saved.dropped).toEqual(shown.dropped)
    expect(saved.steps.map((s) => [s.row, s.result])).toEqual([['branch:merged-a', 'ok']])
    expect(refs(fx.root)).toContain('refs/heads/unmerged ')
  })

  test('force-removes a dirty worktree only with discard-changes', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'scratch.txt'), 'wip\n')
    const p = makePlan(fx.root)
    const row = wt(fx.worktree)

    expect(apply(fx, p, { select: [row] }).receipt.dropped.map((d) => d.reason)).toEqual([
      'not-allowed',
    ])

    const { receipt } = apply(fx, p, {
      select: [row],
      allow: [{ risk: 'discard-changes', row }],
    })
    expect(receipt.status).toBe('complete')
    expect(receipt.steps[0]!.command).toContain('--force')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('no pick selects every delete row; review rows are dropped, not run', () => {
    const fx = buildFixture()
    const { receipt } = apply(fx, makePlan(fx.root), {})
    expect(receipt.status).toBe('complete')
    // Review rows run only when picked: the worktree (no disposability signal
    // without a provider) and the unmerged branch.
    expect(receipt.dropped.map((d) => [d.row, d.reason])).toEqual([
      [wt(fx.worktree), 'needs-pick'],
      ['branch:unmerged', 'needs-pick'],
    ])
    expect(refs(fx.root)).not.toContain('refs/heads/merged-a ')
    expect(refs(fx.root)).not.toContain('refs/heads/merged-b ')
    expect(refs(fx.root)).toContain('refs/heads/unmerged ')
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('without a receiptPath the run writes no receipt', () => {
    const fx = buildFixture()
    const receipt = run(
      check(makePlan(fx.root), { select: ['branch:merged-a'] }, { cwd: fx.root }),
      {
        cwd: fx.root,
        source: '(swept)',
      },
    )
    expect(receipt.status).toBe('complete')
    expect(receipt.plan).toBe('(swept)')
    expect(existsSync(join(fx.root, '.receipts'))).toBe(false)
  })

  test('a plan with no rows previews nothing and runs nothing', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    for (const repo of p.repos) repo.rows = []
    const shown = preview(fx, p, {})
    expect(shown.steps).toEqual([])
    expect(shown.dropped).toEqual([])
    const before = refs(fx.root)
    const receipt = run(shown, { cwd: fx.root })
    expect(receipt).toMatchObject({ status: 'complete', steps: [], dropped: [] })
    expect(refs(fx.root)).toBe(before)
  })

  test('rejects a row that is not in the plan', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    expectRefused(
      () => preview(fx, p, { select: ['branch:no-such-branch'] }),
      'not-found',
      'no such row in the plan',
    )
  })
})

describe('networkRemoteKey', () => {
  test('one key for every form of a network URL, the whole path kept', () => {
    const forms = [
      'git@github.com:acme/api.git',
      'ssh://git@github.com/acme/api',
      'https://github.com/acme/api/',
      'https://user@GitHub.com/acme/api.git',
      'github.com:acme/api',
    ]
    expect(new Set(forms.map(networkRemoteKey))).toEqual(new Set(['github.com/acme/api']))
    expect(networkRemoteKey('https://gitlab.com/a/b/c')).not.toBe(
      networkRemoteKey('https://gitlab.com/z/b/c'),
    )
    expect(networkRemoteKey('https://host:8443/o/r')).toBe('host:8443/o/r')
  })

  test('a path on this machine is not a network URL', () => {
    for (const path of [
      '/srv/git/api.git',
      '../api',
      'C:\\repos\\api',
      'C:/repos/api',
      'file:///srv/api',
    ]) {
      expect(networkRemoteKey(path)).toBeNull()
    }
  })
})

describe('plan files', () => {
  test('parsePlan names its source in the error', () => {
    expectRefused(() => parsePlan('{', 'stdin'), 'bad-plan', 'cannot read plan stdin')
    expectRefused(() => parsePlan('{}', 'stdin'), 'bad-plan', /plan stdin is version null/)
    expectRefused(
      () => parsePlan(JSON.stringify({ version: PLAN_VERSION }), 'stdin'),
      'bad-plan',
      'bad plan stdin',
    )
  })

  test('a written plan reads back and applies', () => {
    const fx = buildFixture()
    const path = join(fx.root, '.plans', 'p.json')
    writePlan(path, makePlan(fx.root))
    const { receipt } = apply(fx, readPlan(path), { select: ['branch:merged-a'] })
    expect(receipt.status).toBe('complete')
  })

  test('a version 1 plan is refused, not translated', () => {
    const v1 = {
      version: 1,
      created_at: 'x',
      repos: [
        {
          root: '/r',
          remote: null,
          no_gh: true,
          rows: [{ category: 'local_branch', id: 'feat/x', requires: [], fingerprint: {} }],
        },
      ],
    }
    expectRefused(
      () => parsePlan(JSON.stringify(v1), 'v1.json'),
      'bad-plan',
      /plan v1\.json is version 1; this repo-cleaner reads version 3\. Sweep again/,
    )
    const fx = buildFixture()
    const path = join(fx.root, 'v1.json')
    writeFileSync(path, JSON.stringify(v1))
    expectRefused(() => readPlan(path), 'bad-plan', /is version 1/)
    expectRefused(() => readPlan(join(fx.root, 'missing.json')), 'bad-plan', /cannot read plan/)
  })

  test('a host annotate hook decides what the re-check sees', () => {
    const fx = buildFixture()
    const shown = preview(
      fx,
      makePlan(fx.root),
      { select: ['branch:merged-a'] },
      { annotate: (_repo, rows) => rows.map((row): Row => ({ ...row, action: null })) },
    )
    expect(shown.dropped.map((d) => d.reason)).toEqual(['keep'])
  })

  test('rows passed in as a sweep go through holdFreedBranches too', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const swept = sweepOf([fx.root], fx.root)
    const p = plan(swept)
    const held: Sweep = {
      ...swept,
      repos: swept.repos.map((r) => ({
        ...r,
        rows: r.rows.map((row): Row =>
          row.id === wt(fx.worktree) ? { ...row, verdict: 'keep', action: null } : row,
        ),
      })),
    }
    const shown = preview(fx, p, { select: ['branch:wt-branch'] }, { sweep: held })
    expect(shown.dropped.map((d) => [d.row, d.reason, d.detail])).toEqual([
      ['branch:wt-branch', 'keep', 'checked out in a worktree (handle via that worktree)'],
    ])
  })

  test('a branch freed by a worktree the host holds back is kept with it', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const p = makePlan(fx.root)
    const shown = preview(
      fx,
      p,
      { select: ['branch:wt-branch', wt(fx.worktree)] },
      {
        annotate: (_repo, rows) =>
          rows.map((row): Row =>
            row.id === wt(fx.worktree) ? { ...row, verdict: 'keep', action: null } : row,
          ),
      },
    )
    expect(shown.dropped.map((d) => [d.row, d.reason, d.detail])).toEqual([
      ['branch:wt-branch', 'keep', 'checked out in a worktree (handle via that worktree)'],
      [wt(fx.worktree), 'keep', expect.any(String)],
    ])
  })
})

describe('candidatesOf and removeCandidate', () => {
  const idle = { alive: () => false, holders: () => [] }
  const candidate = (fx: Fixture, id: string) => {
    const c = candidatesOf(sweepOf([fx.root], fx.root)).find((x) => x.id === id)
    if (c === undefined) throw new Error(`no candidate ${id}`)
    return c
  }

  test('lists rows as data: a branch freed by its worktree requires it, risks and blockers ride along', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const all = candidatesOf(sweepOf([fx.root], fx.root))
    const byId = new Map(all.map((c) => [c.id, c]))
    expect(byId.get('branch:wt-branch')?.requires).toEqual([wt(fx.worktree)])
    expect(byId.get(wt(fx.worktree))).toMatchObject({
      kind: 'worktree',
      repo: realpathSync(fx.root),
      path: fx.worktree,
      action: 'remove',
      blockers: [],
      remote: 'origin',
    })
    expect(byId.get('branch:merged-a')?.requires).toBeUndefined()
    expect(byId.get('branch:unmerged')?.risks).toContain('abandon-unmerged')
    expect(JSON.parse(JSON.stringify(byId.get('branch:merged-a')))).toEqual(
      byId.get('branch:merged-a'),
    )
  })

  test('removes a worktree, then the branch it freed', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const worktree = removeCandidate(candidate(fx, wt(fx.worktree)), { cwd: fx.root, probe: idle })
    expect(worktree).toMatchObject({ ok: true, archiveFailed: false, error: null })
    expect(worktree.steps.map((s) => [s.action, s.result, s.verification])).toEqual([
      ['remove-worktree', 'ok', 'directory gone and unregistered'],
    ])
    const branch = removeCandidate(candidate(fx, 'branch:wt-branch'), { cwd: fx.root, probe: idle })
    expect(branch.ok).toBe(true)
    expect(refs(fx.root)).not.toContain('refs/heads/wt-branch ')
  })

  test('a candidate with a live process is refused, and nothing is removed', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const probe = {
      alive: () => false,
      holders: () => [{ pid: 42, command: 'node', cwd: fx.worktree, ppid: 1 }],
    } as never
    const out = removeCandidate(candidate(fx, wt(fx.worktree)), { cwd: fx.root, probe })
    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/^refused: running in .*node \(pid 42\)/)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('the worktree the caller stands in is refused, and stays', () => {
    const fx = buildFixture()
    mergeWorktreeBranch(fx)
    const out = removeCandidate(candidate(fx, wt(fx.worktree)), { cwd: fx.worktree, probe: idle })
    expect(out).toMatchObject({ ok: false, steps: [] })
    expect(out.error).toMatch(/the worktree the caller stands in/)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('archive with no remote is refused before anything runs', () => {
    const fx = buildFixture()
    const c = { ...candidate(fx, 'branch:unmerged'), remote: null }
    const out = removeCandidate(c, {
      cwd: fx.root,
      probe: idle,
      allow: ['abandon-unmerged'],
      archive: { now: new Date(0) } as never,
    })
    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/no remote/)
  })

  test('a risk not granted refuses the delete; granted, it runs', () => {
    const fx = buildFixture()
    const refused = removeCandidate(candidate(fx, 'branch:unmerged'), { cwd: fx.root, probe: idle })
    expect(refused).toMatchObject({
      ok: false,
      steps: [],
      error: expect.stringContaining('needs abandon-unmerged'),
    })
    const done = removeCandidate(candidate(fx, 'branch:unmerged'), {
      cwd: fx.root,
      probe: idle,
      allow: ['abandon-unmerged'],
    })
    expect(done.ok).toBe(true)
  })

  test('a blocked candidate is refused', () => {
    const fx = buildFixture()
    const c = { ...candidate(fx, 'branch:merged-a'), verdict: 'blocked' as const, action: null }
    expect(removeCandidate(c, { cwd: fx.root, probe: idle })).toMatchObject({
      ok: false,
      steps: [],
    })
  })

  test('with archive, the work is pushed first and then deleted', () => {
    const fx = buildFixture()
    const out = removeCandidate(candidate(fx, 'branch:unmerged'), {
      cwd: fx.root,
      probe: idle,
      allow: ['discard-archived'],
      archive: {},
    })
    expect(out.steps.map((s) => [s.action, s.result])).toEqual([
      ['archive', 'ok'],
      ['delete-branch', 'ok'],
    ])
    expect(out.steps[0]!.archive?.ref).toMatch(/^refs\/heads\/archive\//)
    expect(out.ok).toBe(true)
  })

  describe('archiveCandidates', () => {
    const allow = ['abandon-unmerged', 'discard-changes'] as const
    const pushed = (fx: Fixture): string[] =>
      refs(fx.bare)
        .split('\n')
        .filter((l) => l.startsWith('refs/heads/archive/'))

    test('pushes one archive of every candidate, which removeCandidate then deletes on', () => {
      const fx = buildFixture()
      writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
      const all = [candidate(fx, wt(fx.worktree)), candidate(fx, 'branch:unmerged')]
      const opts = { cwd: fx.root, probe: idle, allow: [...allow] }
      const archived = archiveCandidates(all, { ...opts, archive: {} })
      expect(archived.record?.parents.map((p) => p.rows)).toEqual(all.map((c) => [c.id]))
      expect(pushed(fx)).toHaveLength(1)
      for (const c of all) {
        const out = removeCandidate(c, { ...opts, archived })
        expect(out).toMatchObject({ ok: true, error: null })
        expect(out.steps.map((s) => s.action)).not.toContain('archive')
      }
      expect(pushed(fx)).toHaveLength(1)
      expect(existsSync(fx.worktree)).toBe(false)
    })

    test('a worktree that changed since is refused, and stays', () => {
      const fx = buildFixture()
      writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
      const c = candidate(fx, wt(fx.worktree))
      const opts = { cwd: fx.root, probe: idle, allow: [...allow] }
      const archived = archiveCandidates([c], { ...opts, archive: {} })
      expect(archiveProblem(c, archived)).toBeNull()
      writeFileSync(join(fx.worktree, 'wip.txt'), 'changed\n')
      expect(archiveProblem(c, archived)).toContain('changed since it was archived')
      const out = removeCandidate(c, { ...opts, archived })
      expect(out.ok).toBe(false)
      expect(out.steps.map((s) => [s.action, s.result])).toEqual([['remove-worktree', 'failed']])
      expect(out.error).toContain('changed since it was archived')
      expect(readFileSync(join(fx.worktree, 'wip.txt'), 'utf8')).toBe('changed\n')
    })

    test('a worktree that gained a file the archive leaves out is refused, and stays', () => {
      const fx = buildFixture()
      writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
      const c = candidate(fx, wt(fx.worktree))
      const opts = { cwd: fx.root, probe: idle, allow: ['discard-archived' as const] }
      const archived = archiveCandidates([c], { ...opts, archive: {} })
      expect(archived.stamps.has(c.id)).toBe(true)
      // A secret-shaped file is left out of a snapshot.
      writeFileSync(join(fx.worktree, '.env'), 'TOKEN=1\n')
      expect(archiveProblem(c, archived)).toContain('changed since it was archived')
      const out = removeCandidate(c, { ...opts, archived })
      expect(out).toMatchObject({ ok: false, steps: [] })
      expect(out.error).toContain('needs discard-changes')
      expect(existsSync(join(fx.worktree, '.env'))).toBe(true)
    })

    test('a candidate the archive lacks, or holds at another commit, is refused', () => {
      const fx = buildFixture()
      writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
      const worktree = candidate(fx, wt(fx.worktree))
      const branch = candidate(fx, 'branch:unmerged')
      const opts = { cwd: fx.root, probe: idle, allow: [...allow] }
      const archived = archiveCandidates([branch], { ...opts, archive: {} })
      expect(removeCandidate(worktree, { ...opts, archived }).error).toContain('was not archived')
      // The branch moves after the archive, and is found again at its new commit.
      sh(fx.root, ['checkout', '-q', 'unmerged'])
      sh(fx.root, ['commit', '--allow-empty', '-m', 'wip: after the archive'])
      sh(fx.root, ['checkout', '-q', 'main'])
      const moved = candidate(fx, 'branch:unmerged')
      expect(moved.evidence).not.toMatchObject({ sha: (branch.evidence as { sha: string }).sha })
      expect(archiveProblem(moved, archived)).toContain('changed since')
      expect(removeCandidate(moved, { ...opts, archived }).error).toContain('changed since')
      const elsewhere = { ...archived, repo: '/elsewhere' }
      expect(removeCandidate(branch, { ...opts, archived: elsewhere }).error).toContain(
        'was not archived',
      )
      expect(existsSync(fx.worktree)).toBe(true)
      expect(refs(fx.root)).toContain('refs/heads/unmerged ')
    })

    test('a candidate whose risk is not granted is not pushed', () => {
      const fx = buildFixture()
      const c = candidate(fx, 'branch:unmerged')
      const opts = { cwd: fx.root, probe: idle }
      const archived = archiveCandidates([c], { ...opts, archive: {} })
      expect(archived.record).toBeNull()
      expect(archived.refused.get(c.id)).toContain('needs discard-archived')
      expect(pushed(fx)).toEqual([])
      expect(archiveProblem(c, archived)).toContain('needs discard-archived')
    })

    test('a repository with no remote, a failed push and two repositories throw', () => {
      const fx = buildFixture()
      const c = candidate(fx, 'branch:unmerged')
      const opts = { cwd: fx.root, probe: idle, allow: [...allow], archive: {} }
      expect(() => archiveCandidates([{ ...c, remote: null }], opts)).toThrow('no remote')
      const gone = { ...c, remote: join(fx.root, 'no-such-remote') }
      expect(() => archiveCandidates([gone], opts)).toThrow()
      expect(() => archiveCandidates([c, { ...c, repo: '/elsewhere' }], opts)).toThrow(
        "one repository's",
      )
      expect(refs(fx.root)).toContain('refs/heads/unmerged ')
    })
  })

  test('a failed archive push is told apart and deletes nothing', () => {
    const fx = buildFixture()
    const c = { ...candidate(fx, 'branch:unmerged'), remote: join(fx.root, 'no-such-remote') }
    const out = removeCandidate(c, {
      cwd: fx.root,
      probe: idle,
      allow: ['discard-archived'],
      archive: {},
    })
    expect(out).toMatchObject({ ok: false, archiveFailed: true })
    expect(out.reason).toEqual({ code: 'archive-failed' })
    expect(out.steps.map((s) => s.action)).toEqual(['archive'])
    expect(refs(fx.root)).toContain('refs/heads/unmerged ')
  })

  describe('a refusal carries its reason code beside its text', () => {
    test('done: no reason', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const out = removeCandidate(candidate(fx, wt(fx.worktree)), { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({ ok: true, error: null, reason: null })
    })

    test('not-runnable, caller-inside and needs-allow, before any step', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const blocked = { ...candidate(fx, 'branch:merged-a'), verdict: 'blocked' as const }
      expect(
        removeCandidate({ ...blocked, action: null }, { cwd: fx.root, probe: idle }),
      ).toMatchObject({ ok: false, steps: [], reason: { code: 'not-runnable' } })
      const inside = removeCandidate(candidate(fx, wt(fx.worktree)), {
        cwd: fx.worktree,
        probe: idle,
      })
      expect(inside.reason).toEqual({ code: 'caller-inside' })
      const needs = removeCandidate(candidate(fx, 'branch:unmerged'), { cwd: fx.root, probe: idle })
      expect(needs).toMatchObject({
        error: expect.stringContaining('needs abandon-unmerged'),
        reason: { code: 'needs-allow', missing: ['abandon-unmerged'] },
      })
    })

    test('no-remote, not-archived and changed-since-archived', () => {
      const fx = buildFixture()
      const branch = candidate(fx, 'branch:unmerged')
      const opts = {
        cwd: fx.root,
        probe: idle,
        allow: ['abandon-unmerged' as const, 'discard-changes' as const],
      }
      const noRemote = removeCandidate({ ...branch, remote: null }, { ...opts, archive: {} })
      expect(noRemote.reason).toEqual({ code: 'no-remote', repo: branch.repo })
      writeFileSync(join(fx.worktree, 'wip.txt'), 'wip\n')
      const worktree = candidate(fx, wt(fx.worktree))
      const archived = archiveCandidates([branch], { ...opts, archive: {} })
      expect(removeCandidate(worktree, { ...opts, archived }).reason).toEqual({
        code: 'not-archived',
      })
      sh(fx.root, ['checkout', '-q', 'unmerged'])
      sh(fx.root, ['commit', '--allow-empty', '-m', 'wip: after the archive'])
      sh(fx.root, ['checkout', '-q', 'main'])
      const moved = candidate(fx, 'branch:unmerged')
      expect(removeCandidate(moved, { ...opts, archived }).reason).toEqual({
        code: 'changed-since-archived',
        path: 'unmerged',
      })
    })

    test('live-process names the programs; process-unknown when the table cannot be read', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const c = candidate(fx, wt(fx.worktree))
      const busy = {
        alive: () => false,
        holders: () => [{ pid: 42, command: 'node', cwd: fx.worktree, ppid: 1 }],
      } as never
      expect(removeCandidate(c, { cwd: fx.root, probe: busy }).reason).toEqual({
        code: 'live-process',
        path: fx.worktree,
        processes: [{ command: 'node', pid: 42 }],
      })
      const named = {
        alive: () => false,
        holders: () => [{ pid: 43, command: '2.1.337', args: 'claude', app: 'iTerm' }],
      } as never
      const refused = removeCandidate(c, { cwd: fx.root, probe: named })
      expect(refused.reason).toEqual({
        code: 'live-process',
        path: fx.worktree,
        processes: [{ command: '2.1.337', pid: 43, args: 'claude', app: 'iTerm' }],
      })
      expect(refused.error).toContain('claude (pid 43, in iTerm)')
      const blind = {
        alive: () => false,
        holders: () => {
          throw new Error('lsof failed')
        },
      } as never
      expect(removeCandidate(c, { cwd: fx.root, probe: blind }).reason).toEqual({
        code: 'process-unknown',
        path: fx.worktree,
      })
    })

    test('lock-owner-alive and lock-no-owner, at the unlock', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      sh(fx.root, ['worktree', 'lock', '--reason', 'held by pid 999999', fx.worktree])
      const c = candidate(fx, wt(fx.worktree))
      const alive = { alive: () => true, holders: () => [] }
      expect(removeCandidate(c, { cwd: fx.root, probe: alive })).toMatchObject({
        error: 'refused: lock owner pid 999999 is alive',
        reason: { code: 'lock-owner-alive', path: fx.worktree, pid: 999999 },
      })
      const ownerless = { ...c, evidence: { ...c.evidence, lockReason: 'nobody said' } }
      expect(removeCandidate(ownerless as never, { cwd: fx.root, probe: idle }).reason).toEqual({
        code: 'lock-no-owner',
        path: fx.worktree,
      })
    })

    test('unsafe-force says what a forced remove would lose', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const c = candidate(fx, wt(fx.worktree))
      // Forced because its branch is gone; a file written since the sweep is not allowed to go.
      const forced = { ...c, evidence: { ...c.evidence, branchExists: false } }
      writeFileSync(join(fx.worktree, 'late.txt'), 'late\n')
      const out = removeCandidate(forced as never, { cwd: fx.root, probe: idle })
      expect(out.reason).toMatchObject({
        code: 'unsafe-force',
        path: fx.worktree,
        reasons: [expect.stringContaining('modified or untracked')],
      })
      expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
    })

    test('head-moved: a detached HEAD that is not the judged commit', () => {
      const fx = buildFixture()
      const snap = snapshot(fx)
      const c = candidate(fx, wt(snap))
      const judged = sh(snap, ['rev-parse', 'HEAD'])
      const head = commitFile(snap, 'late.txt', 'late\n', 'late work')
      const out = removeCandidate(c, { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({
        ok: false,
        reason: { code: 'head-moved', path: snap, expected: judged, head },
      })
      expect(existsSync(join(snap, 'late.txt'))).toBe(true)
    })

    test('head-moved: a detached HEAD that left the judged commit and came back', () => {
      const fx = buildFixture()
      const snap = snapshot(fx)
      const c = candidate(fx, wt(snap))
      const judged = sh(snap, ['rev-parse', 'HEAD'])
      const late = commitFile(snap, 'late.txt', 'late\n', 'late work')
      sh(snap, ['checkout', '-q', '--detach', judged])
      const out = removeCandidate(c, { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({
        ok: false,
        error: `refused: HEAD of ${snap} left ${late} since, which only its reflog holds`,
        reason: { code: 'head-moved', path: snap, expected: judged, head: judged },
      })
      expect(existsSync(snap)).toBe(true)
    })

    test('head-moved: a worktree on a branch whose HEAD was detached since', () => {
      const fx = buildFixture()
      const c = candidate(fx, wt(fx.worktree))
      const judged = sh(fx.worktree, ['rev-parse', 'HEAD'])
      sh(fx.worktree, ['checkout', '-q', '--detach'])
      const head = commitFile(fx.worktree, 'late.txt', 'late\n', 'late work')
      const out = removeCandidate(c, { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({
        ok: false,
        reason: { code: 'head-moved', path: fx.worktree, expected: judged, head },
      })
      expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
    })

    test('a worktree whose branch was deleted is still removed once its risks are allowed', () => {
      const fx = buildFixture()
      const branch = sh(fx.worktree, ['symbolic-ref', '--short', 'HEAD'])
      sh(fx.root, ['update-ref', '-d', `refs/heads/${branch}`])
      const p = planWorktrees(fx)
      const row = p.repos[0]!.rows.find((r) => r.id === wt(fx.worktree))!
      const { receipt } = apply(fx, p, {
        pick: [wt(fx.worktree)],
        allow: row.risks.map((risk) => ({ risk })),
      })
      expect(receipt.steps.map((s) => s.error ?? null)).toEqual([null])
      expect(receipt.status).toBe('complete')
      expect(existsSync(fx.worktree)).toBe(false)
    })

    test('operation-in-progress names what was begun since', () => {
      const fx = buildFixture()
      const snap = snapshot(fx)
      const c = candidate(fx, wt(snap))
      // The bisect moves HEAD too: said first, as the reason it moved.
      sh(snap, ['bisect', 'start', 'HEAD', 'HEAD~2'])
      const out = removeCandidate(c, { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({
        ok: false,
        error: `refused: a bisect is in progress in ${snap}`,
        reason: { code: 'operation-in-progress', path: snap, operations: ['bisect'] },
      })
      expect(existsSync(join(gitDirOf(snap), 'BISECT_LOG'))).toBe(true)
    })

    test('prune-drops-others lists every other prunable worktree', () => {
      const fx = buildFixture()
      const other = join(fx.root, '..', 'wt-gone')
      sh(fx.root, ['worktree', 'add', '-q', '-b', 'gone-branch', other, 'main'])
      const gone = realpathSync(other)
      rmSync(join(fx.worktree, '.git'))
      rmSync(gone, { recursive: true, force: true })
      const out = removeCandidate(candidate(fx, wt(fx.worktree)), { cwd: fx.root, probe: idle })
      expect(out).toMatchObject({
        ok: false,
        error: `refused: pruning would also drop ${gone}`,
        reason: { code: 'prune-drops-others', others: [gone] },
      })
      expect(sh(fx.root, ['worktree', 'list', '--porcelain'])).toContain(gone)
    })

    describe('inRun: a prune keeps the records of the rest of the run', () => {
      /** The fixture's worktree left without its .git, and `n` more worktrees whose folders are gone. */
      const prunable = (n: number) => {
        const fx = buildFixture()
        const gone = Array.from({ length: n }, (_, i) => {
          const at = join(fx.root, '..', `wt-gone-${i}`)
          sh(fx.root, ['worktree', 'add', '-q', '-b', `gone-${i}`, at, 'main'])
          return realpathSync(at)
        })
        rmSync(join(fx.worktree, '.git'))
        for (const at of gone) rmSync(at, { recursive: true, force: true })
        // Read before the prune.
        const rows = [fx.worktree, ...gone].map((at) => candidate(fx, wt(at)))
        return { fx, gone, rows }
      }
      const listed = (root: string) => sh(root, ['worktree', 'list', '--porcelain'])

      test("the prune drops only the candidate's record; the others stay, unlocked, for their own removal", () => {
        const { fx, gone, rows } = prunable(2)
        const first = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone })
        expect(first).toMatchObject({ ok: true, reason: null })
        expect(first.steps.at(-1)).toMatchObject({
          action: 'prune-worktrees',
          result: 'ok',
          verification: 'unregistered',
        })
        expect(listed(fx.root)).not.toContain(fx.worktree)
        for (const at of gone) expect(listed(fx.root)).toContain(at)
        // No lock was left behind.
        expect(listed(fx.root)).not.toMatch(/^locked/m)
        // Each other goes by its own removal.
        for (const [i, row] of rows.slice(1).entries()) {
          const out = removeCandidate(row, {
            cwd: fx.root,
            probe: idle,
            inRun: [fx.worktree, ...gone],
          })
          expect(out).toMatchObject({ ok: true, reason: null })
          expect(listed(fx.root)).not.toContain(gone[i])
        }
      })

      test('a worktree the prune would drop that is not in the run: still refused, naming only that one', () => {
        const { fx, gone, rows } = prunable(2)
        const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: [gone[0]!] })
        expect(out).toMatchObject({
          ok: false,
          reason: { code: 'prune-drops-others', others: [gone[1]] },
        })
        for (const at of [fx.worktree, ...gone]) expect(listed(fx.root)).toContain(at)
        expect(listed(fx.root)).not.toMatch(/^locked/m)
      })

      test('a lock someone else holds is left as it is', () => {
        const { fx, gone, rows } = prunable(1)
        sh(fx.root, ['worktree', 'lock', '--reason', 'mine', gone[0]!])
        const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone })
        expect(out).toMatchObject({ ok: true })
        const block = listed(fx.root)
          .split('\n\n')
          .find((b) => b.startsWith(`worktree ${gone[0]}\n`))
        expect(block).toMatch(/^locked mine$/m)
      })

      /** Real git, but `hook` answers first for the calls it returns a result for. */
      const gitWith = (hook: (argv: string[]) => CommandResult | undefined): CommandRunner => {
        const real = spawnRunner('git')
        return { binary: 'git', run: (argv, o) => hook(argv) ?? real.run(argv, o) }
      }
      const isVerb = (argv: string[], ...verb: string[]): boolean =>
        verb.every((v, i) => argv[argv.indexOf('worktree') + 1 + i] === v)
      const lockOf = (root: string, path: string): string | undefined =>
        listed(root)
          .split('\n\n')
          .find((b) => b.startsWith(`worktree ${path}\n`))
          ?.split('\n')
          .find((l) => l.startsWith('locked'))

      test('a checkout whose admin gitdir file is missing is never pruned with another', () => {
        for (const n of [0, 1]) {
          const { fx, gone, rows } = prunable(n)
          // Intact: its folder and .git file stay, only git's gitdir file for it goes.
          const intact = realpathSync(join(fx.root, '..'))
          const c = join(intact, 'wt-intact')
          // No background gc: it would prune the record itself.
          sh(fx.root, ['config', 'gc.auto', '0'])
          sh(fx.root, ['config', 'maintenance.auto', 'false'])
          sh(fx.root, ['worktree', 'add', '-q', '--detach', c, 'main'])
          sh(c, ['commit', '-q', '--allow-empty', '-m', 'only here'])
          const admin = join(realpathSync(fx.root), '.git', 'worktrees', 'wt-intact')
          rmSync(join(admin, 'gitdir'))
          // `git worktree list` no longer shows it; the prune would still drop it.
          expect(listed(fx.root)).not.toContain(c)
          const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone })
          expect(out, `with ${n} more`).toMatchObject({
            ok: false,
            reason: { code: 'prune-drops-others', others: [admin] },
          })
          expect(existsSync(admin)).toBe(true)
          expect(sh(c, ['status', '--porcelain'])).toBe('')
          for (const at of [fx.worktree, ...gone]) expect(listed(fx.root)).toContain(at)
          expect(listed(fx.root)).not.toMatch(/^locked/m)
        }
      })

      test('a lock that fails part way releases the locks already taken, and prunes nothing', () => {
        const { fx, gone, rows } = prunable(2)
        let locks = 0
        const git = gitWith((argv) =>
          isVerb(argv, 'lock') && ++locks === 2
            ? { exitCode: 128, stdout: '', stderr: 'fatal: cannot lock' }
            : undefined,
        )
        const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone, git })
        expect(out).toMatchObject({ ok: false, reason: { code: 'failed' } })
        expect(out.error).toContain('cannot lock')
        for (const at of [fx.worktree, ...gone]) expect(listed(fx.root)).toContain(at)
        expect(listed(fx.root)).not.toMatch(/^locked/m)
      })

      test('an unlock that fails is named, and the next clean of this process takes the lock off', () => {
        const { fx, gone, rows } = prunable(1)
        const git = gitWith((argv) =>
          isVerb(argv, 'unlock') ? { exitCode: 1, stdout: '', stderr: 'fatal: no' } : undefined,
        )
        const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone, git })
        expect(out).toMatchObject({ ok: true })
        expect(out.steps.at(-1)!.verification).toBe(
          `unregistered; still locked by this run: ${gone[0]} (the next clean unlocks it)`,
        )
        expect(lockOf(fx.root, gone[0]!)).toMatch(
          /^locked repo-cleaner: kept through a prune, run [0-9a-f]+ \(pid \d+ start /,
        )
        // A survey reads this process's own lock as stale, though this process is alive.
        const again = candidate(fx, wt(gone[0]!))
        expect(again.evidence).toMatchObject({ staleLock: true })
        const real = { alive: () => true, holders: () => [] }
        const done = removeCandidate(again, { cwd: fx.root, probe: real, inRun: [fx.worktree] })
        expect(done).toMatchObject({ ok: true })
        expect(listed(fx.root)).not.toContain(gone[0])
      })

      test('a lock another tool put on meanwhile is left on', () => {
        const { fx, gone, rows } = prunable(1)
        const git = gitWith((argv) => {
          if (!isVerb(argv, 'prune') || argv.includes('--dry-run')) return undefined
          // Just before the prune, another tool replaces our lock with its own.
          sh(fx.root, ['worktree', 'unlock', gone[0]!])
          sh(fx.root, ['worktree', 'lock', '--reason', 'theirs', gone[0]!])
          return undefined
        })
        const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone, git })
        expect(out).toMatchObject({ ok: true })
        expect(lockOf(fx.root, gone[0]!)).toBe('locked theirs')
      })

      /** A git on this machine that translates the prune's lines into German, or null. */
      const germanGit = (root: string): string | null => {
        for (const bin of ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git']) {
          const r = spawnRunner(bin).run(['worktree', 'prune', '--dry-run', '--verbose'], {
            cwd: root,
            env: { LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' },
          })
          if (r.exitCode === 0 && /^Entferne /m.test(r.stderr + r.stdout)) return bin
        }
        return null
      }
      /** `fn` with the process (so every git it starts) in a German locale. */
      const inGerman = <T>(fn: () => T): T => {
        const keys = ['LC_ALL', 'LANG', 'LANGUAGE'] as const
        const was = keys.map((k) => process.env[k])
        Object.assign(process.env, { LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' })
        try {
          return fn()
        } finally {
          keys.forEach((k, i) => {
            if (was[i] === undefined) delete process.env[k]
            else process.env[k] = was[i]
          })
        }
      }

      test("in a translated locale git's dry run is still read: the others are refused or kept", (ctx) => {
        const { fx, gone, rows } = prunable(1)
        const bin = germanGit(fx.root)
        if (bin === null) return ctx.skip()
        const git = spawnRunner(bin)
        const refused = inGerman(() =>
          removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, git }),
        )
        expect(refused).toMatchObject({
          ok: false,
          reason: { code: 'prune-drops-others', others: [gone[0]] },
        })
        for (const at of [fx.worktree, ...gone]) expect(listed(fx.root)).toContain(at)
        const out = inGerman(() =>
          removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone, git }),
        )
        expect(out).toMatchObject({ ok: true })
        expect(listed(fx.root)).not.toContain(fx.worktree)
        expect(listed(fx.root)).toContain(gone[0])
        expect(listed(fx.root)).not.toMatch(/^locked/m)
      })

      /** Real git, but the prune's dry run prints `stdout` and `stderr`. */
      const dryRunSays = (stdout: string, stderr: string): CommandRunner =>
        gitWith((argv) =>
          isVerb(argv, 'prune') && argv.includes('--dry-run')
            ? { exitCode: 0, stdout, stderr }
            : undefined,
        )

      test('a dry run that prints a line not understood, or does not list the candidate, is refused', () => {
        const cases: Array<[string, string, string]> = [
          [
            'translated',
            '',
            'Entferne worktrees/x: gitdir-Datei verweist auf nicht existierenden Ort\n',
          ],
          [
            'one line not understood',
            '',
            'Removing worktrees/wt: gitdir file points to non-existent location\nwarning: something\n',
          ],
          ['silent', '', ''],
          [
            'only another record',
            '',
            'Removing worktrees/wt-gone-0: gitdir file points to non-existent location\n',
          ],
        ]
        for (const [name, stdout, stderr] of cases) {
          const { fx, gone, rows } = prunable(1)
          const git = dryRunSays(stdout, stderr)
          const out = removeCandidate(rows[0]!, { cwd: fx.root, probe: idle, inRun: gone, git })
          expect(out, name).toMatchObject({
            ok: false,
            reason: { code: 'prune-unreadable', path: fx.worktree },
          })
          expect(out.error, name).toMatch(/^refused: git worktree prune --dry-run /)
          for (const at of [fx.worktree, ...gone]) expect(listed(fx.root), name).toContain(at)
          expect(listed(fx.root), name).not.toMatch(/^locked/m)
        }
      })

      test("git's lines are read from stdout (git 2.34) and from stderr (2.35 and later)", () => {
        const { fx, rows } = prunable(0)
        const id = fx.worktree.split('/').at(-1)!
        const line = `Removing worktrees/${id}: gitdir file points to non-existent location`
        for (const [stream, stdout, stderr] of [
          ['stdout', `${line}\n`, ''],
          ['stderr', '', `${line}\n`],
        ] as const) {
          expect(
            prunableWorktrees(new Git(fx.root, { runner: dryRunSays(stdout, stderr) })),
            stream,
          ).toMatchObject([{ id, path: fx.worktree }])
        }
        const ok = removeCandidate(rows[0]!, {
          cwd: fx.root,
          probe: idle,
          git: dryRunSays(`${line}\n`, ''),
        })
        expect(ok).toMatchObject({ ok: true })
        expect(listed(fx.root)).not.toContain(fx.worktree)
      })

      test('prunableWorktrees throws on a line it cannot read', () => {
        const { fx } = prunable(0)
        const git = dryRunSays('', 'Entferne worktrees/x: weg\n')
        expect(() => prunableWorktrees(new Git(fx.root, { runner: git }))).toThrow(
          PruneListUnreadable,
        )
        try {
          prunableWorktrees(new Git(fx.root, { runner: git }))
        } catch (err) {
          expect((err as PruneListUnreadable).line).toBe('Entferne worktrees/x: weg')
        }
        // A line on stdout is named too, ahead of stderr's.
        const both = dryRunSays('hello\r\n', 'Entferne worktrees/x: weg\n')
        expect(() => prunableWorktrees(new Git(fx.root, { runner: both }))).toThrow(
          expect.objectContaining({ line: 'hello' }),
        )
        expect(prunableWorktrees(new Git(fx.root))).toMatchObject([
          { path: fx.worktree, reason: 'gitdir file points to non-existent location' },
        ])
      })

      test('a worktree no longer registered completes as gone', () => {
        const { fx, rows } = prunable(1)
        sh(fx.root, ['worktree', 'prune'])
        const out = removeCandidate(rows[1]!, { cwd: fx.root, probe: idle })
        expect(out).toMatchObject({ ok: true })
        expect(out.steps.at(-1)).toMatchObject({ gone: true, verification: 'no longer registered' })
      })
    })

    test('checked-out-elsewhere names the worktree; failed for a git error', () => {
      const fx = buildFixture()
      mergeWorktreeBranch(fx)
      const branch = candidate(fx, 'branch:wt-branch')
      expect(removeCandidate(branch, { cwd: fx.root, probe: idle }).reason).toEqual({
        code: 'checked-out-elsewhere',
        path: fx.worktree,
      })
      // Deleted once, its ref is gone: a second delete fails in git.
      const merged = candidate(fx, 'branch:merged-a')
      expect(removeCandidate(merged, { cwd: fx.root, probe: idle }).ok).toBe(true)
      expect(removeCandidate(merged, { cwd: fx.root, probe: idle }).reason).toEqual({
        code: 'failed',
      })
    })

    test('checked-out-elsewhere for a branch a rebase begun since will come back to', () => {
      const fx = buildFixture()
      const branch = candidate(fx, 'branch:merged-a')
      const other = join(fx.root, '..', 'wt-rebase')
      sh(fx.root, ['worktree', 'add', '-q', other, 'merged-a'])
      const path = realpathSync(other)
      git(['rebase', '--force-rebase', '--exec', 'false', 'HEAD~1'], path)
      expect(removeCandidate(branch, { cwd: fx.root, probe: idle })).toMatchObject({
        ok: false,
        error: `refused: an unfinished rebase or bisect in ${path} holds it`,
        reason: { code: 'checked-out-elsewhere', path },
      })
      expect(sh(fx.root, ['rev-parse', '--verify', 'merged-a'])).not.toBe('')
    })

    test('every code is listed', () => {
      expect(new Set(REMOVAL_CODES).size).toBe(REMOVAL_CODES.length)
    })
  })
})
