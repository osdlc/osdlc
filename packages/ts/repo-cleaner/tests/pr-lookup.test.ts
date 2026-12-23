/**
 * What a pull request lookup that differs, fails or is not made costs a plan,
 * a run and a report: only the rows that rest on it, said in words.
 */

import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import type { CommandRunner } from '@osdlc/command-seam'
import { afterEach, describe, expect, test } from 'vitest'

import { cannedGh, sh, withRemotes, type CannedPr } from './helpers.ts'
import { check } from '../src/clean.ts'
import { main } from '../src/cli.ts'
import type { Approval } from '../src/approval.ts'
import { parsePlan, plan, type Plan } from '../src/plan.ts'
import { sweep, type Runners } from '../src/sweep.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const c of cleanups.splice(0)) c()
})

const idle = { alive: () => false, holders: () => [] }
const MISSING = { installed: false }

/**
 * A checkout of acme/app with `landed`, merged into main with a merge commit,
 * so git alone proves it, and `squashed`, which only a pull request does.
 */
function fixture(github = 'acme/app') {
  const fx = withRemotes('rc-pr-lookup', { origin: { github } })
  cleanups.push(fx.cleanup)
  const { root } = fx
  const landed = fx.pushBranch('origin', 'landed')
  sh(root, ['merge', '-q', '--no-ff', '-m', 'Merge landed', 'landed'])
  sh(root, ['push', '-q', 'origin', 'main'])
  const squashed = fx.pushBranch('origin', 'squashed')
  const pr = (
    number: number,
    state: CannedPr['state'],
    headRefName: string,
    headRefOid: string,
  ): CannedPr => ({ number, state, headRefName, headRefOid })
  const merged = [pr(1, 'MERGED', 'landed', landed), pr(2, 'MERGED', 'squashed', squashed)]
  const runners = (gh: Runners['gh']): Runners => ({ git: fx.git, gh, probe: idle })
  const planned = (gh: Runners['gh']): Plan => plan(sweep([root], { cwd: root, ...runners(gh) }))
  /** The rows `clean` would delete, and those it drops with each one's detail. */
  const checked = (p: Plan, gh: Runners['gh'], approval: Approval = {}) => {
    const preview = check(p, approval, { cwd: root, ...runners(gh) })
    return {
      runs: preview.steps.map((s) => s.row as string),
      dropped: new Map<string, string>(
        preview.dropped.map((d) => [d.row, `${d.reason}: ${d.detail}`]),
      ),
    }
  }
  return { fx, root, landed, squashed, pr, merged, runners, planned, checked }
}

/** `p` as a repo-cleaner that did not record what a verdict rests on wrote it. */
function asOlder(p: Plan): Plan {
  const older = structuredClone(p)
  for (const repo of older.repos) for (const row of repo.rows) delete row.restsOnPr
  return parsePlan(JSON.stringify(older), 'older')
}

describe('a pull request lookup that differs between the plan and the run', () => {
  test('that went: a branch git proves merged runs, one judged on the PR is dropped with the reason', () => {
    const { planned, checked, merged } = fixture()
    const made = planned(cannedGh(merged))
    expect(made.repos[0]!.rows.map((r) => [r.id, r.restsOnPr])).toEqual(
      expect.arrayContaining([
        ['branch:landed', null],
        ['branch:squashed', 2],
      ]),
    )
    for (const p of [made, asOlder(made)]) {
      const { runs, dropped } = checked(p, cannedGh([], MISSING))
      expect(runs).toEqual(['branch:landed'])
      expect(dropped.get('branch:squashed')).toMatch(
        /^needs-pick: .*PR #2, which the plan judged it on, could not be looked up again \(`gh` is not installed\)/,
      )
    }
  })

  test('that came: a branch git proves merged runs, one now judged on a PR is dropped in words', () => {
    const { planned, checked, merged } = fixture()
    const p = planned(cannedGh([], MISSING))
    const { runs, dropped } = checked(p, cannedGh(merged), { pick: ['branch:squashed'] })
    expect(runs).toEqual(['branch:landed'])
    expect(dropped.get('branch:squashed')).toMatch(
      /^changed: .*; it now has PR #2 \(MERGED\), which the plan did not know of$/,
    )
  })

  test('an open PR now is never run past, picked or not, whatever git proves', () => {
    const { planned, checked, pr, landed, squashed, merged } = fixture()
    const now = cannedGh([pr(8, 'OPEN', 'landed', landed), pr(9, 'OPEN', 'squashed', squashed)])
    const allow = [{ risk: 'confirm-open-pr' as const }, { risk: 'abandon-unmerged' as const }]
    for (const before of [cannedGh([], MISSING), cannedGh(merged)]) {
      const p = planned(before)
      const unpicked = checked(p, now, { allow })
      expect(unpicked.runs).toEqual([])
      expect(unpicked.dropped.get('branch:landed')).toMatch(/^changed: .*it now has PR #8 \(OPEN\)/)
      expect(unpicked.dropped.get('branch:squashed')).toMatch(/^needs-pick: keep: open PR #9/)
      const pick = ['branch:landed', 'branch:squashed']
      const picked = checked(p, now, { allow, pick })
      expect(picked.runs).toEqual([])
      expect(picked.dropped.get('branch:squashed')).toMatch(/^changed: .*it now has PR #9 \(OPEN\)/)
    }
  })

  test('an open PR the plan saw and the run cannot see still holds its branch', () => {
    const { planned, checked, pr, landed } = fixture()
    const p = planned(cannedGh([pr(8, 'OPEN', 'landed', landed)]))
    const { runs, dropped } = checked(p, cannedGh([], MISSING))
    expect(runs).toEqual([])
    expect(dropped.get('branch:landed')).toMatch(
      /^changed: .*PR #8, .*could not be looked up again/,
    )
  })

  test('a closed PR that comes or goes does not drop a picked branch; a moved tip does', () => {
    const { root, planned, checked, pr, squashed } = fixture()
    const closed = cannedGh([pr(4, 'CLOSED', 'squashed', squashed)])
    const none = cannedGh([])
    const approval = {
      pick: ['branch:squashed'],
      allow: [{ risk: 'abandon-unmerged' as const }],
    }
    expect(checked(planned(none), closed, approval).runs).toContain('branch:squashed')
    const p = planned(closed)
    expect(checked(p, none, approval).runs).toContain('branch:squashed')
    sh(root, ['branch', '-q', '-f', 'squashed', 'main~1'])
    const moved = checked(p, none, approval)
    expect(moved.runs).not.toContain('branch:squashed')
    expect(moved.dropped.get('branch:squashed')).toMatch(/^changed: /)
  })

  test('a dropped worktree names the lookup that failed, as its branch does', () => {
    const { fx, root, pr, planned, checked } = fixture()
    const sha = fx.pushBranch('origin', 'held')
    const worktree = join(realpathSync(dirname(root)), 'wt')
    sh(root, ['worktree', 'add', '-q', worktree, 'held'])
    const p = planned(cannedGh([pr(5, 'MERGED', 'held', sha)]))
    const row = p.repos[0]!.rows.find((r) => r.id === `worktree:${worktree}`)
    expect(row).toMatchObject({ verdict: 'delete', restsOnPr: 5 })
    // Not in the fingerprint, so an older plan's worktrees still compare.
    expect(row?.fingerprint).not.toHaveProperty('restsOnPr')
    const { dropped } = checked(p, cannedGh([], MISSING))
    expect(dropped.get(`worktree:${worktree}`)).toContain(
      'PR #5, which the plan judged it on, could not be looked up again (`gh` is not installed)',
    )
  })

  test('the re-check of several repositories probes gh once', () => {
    const { fx, root, runners } = fixture()
    const other = fixture()
    const roots = [root, other.root]
    const p = plan(sweep(roots, { cwd: root, ...runners(cannedGh([])) }))
    const gh = cannedGh([])
    const preview = check(p, {}, { cwd: root, git: fx.git, gh, probe: idle })
    expect(new Set(preview.steps.map((s) => s.repo))).toEqual(new Set(roots))
    expect(gh.calls.filter((argv) => argv[0] === '--version')).toHaveLength(1)
    expect(gh.calls.filter((argv) => argv[0] === 'auth')).toHaveLength(1)
  })
})

describe('what a local sweep and clean say of a lookup', () => {
  async function cli(root: string, runners: Runners, ...argv: string[]) {
    const ctx = captureContext({ cwd: root })
    const code = await main([...argv, '--no-progress'], ctx, { confirm: () => null, runners })
    return { code, out: ctx.io.out, err: ctx.io.err }
  }

  test('an incomplete listing says why, for local rows', async () => {
    const { root, runners } = fixture()
    const res = await cli(root, runners(cannedGh([], { forkWithoutParent: true })), 'status')
    expect(res.out).toMatch(
      /note: The PR listing from `gh api` is incomplete \(the repository is a fork of its parent.*\), so a local branch or worktree with no PR found may still have an open one\./,
    )
    expect(res.out).toContain(
      'Pull requests looked up in part: `gh api` did not read every PR (see the note).',
    )
  })

  test('every gh call of a sweep and a re-check has a time limit, and one that runs out is named', async () => {
    const { root, runners, merged, planned, checked } = fixture()
    const limits: Array<[string, number | undefined]> = []
    const gh = cannedGh(merged)
    const recorded: CommandRunner = {
      run(argv, opts) {
        limits.push([argv[0]!, opts.timeoutMs])
        return gh.run(argv, opts)
      },
    }
    checked(planned(recorded), recorded)
    expect(new Set(limits.map(([word, ms]) => `${word} ${String(ms)}`))).toEqual(
      new Set(['--version 15000', 'auth 15000', 'api 60000']),
    )
    // A small repository: its open PRs, its newest, and whether it is a fork, for the sweep and the re-check.
    expect(limits.filter(([word]) => word === 'api')).toHaveLength(6)

    /** `gh`, whose time limit runs out on every call that starts with `word`. */
    const stuckOn = (word: string): CommandRunner => ({
      run: (argv, opts) =>
        argv[0] === word
          ? { exitCode: 1, stdout: '', stderr: '', neverExited: true, reason: 'timeout' }
          : gh.run(argv, opts),
    })
    expect((await cli(root, runners(stuckOn('auth')), 'status')).out).toContain(
      'Pull requests not looked up: `gh` is not signed in, or cannot reach github.com.',
    )
    expect((await cli(root, runners(stuckOn('api')), 'status')).out).toContain(
      'note: Listing PRs with `gh api` failed (`gh` timed out and was stopped.); judged on git evidence alone.',
    )
  })

  test('signed in only to another server, a github.com checkout is not looked up there', async () => {
    const { root, runners, merged } = fixture()
    const gh = cannedGh(merged, { signedInHosts: ['ghe.example.com'] })
    const res = await cli(root, runners(gh), 'status')
    expect(res.out).toContain(
      'Pull requests not looked up: `gh` is not signed in, or cannot reach github.com.',
    )
    expect(gh.listings).toEqual([])
  })

  test('clean says once on stderr that no lookup was made, and nothing when one was', async () => {
    const { root, runners, merged } = fixture()
    const said = (err: string) => err.split('\n').filter((l) => l.includes('ull requests'))
    const clean = (gh: Runners['gh'], ...argv: string[]) =>
      cli(root, runners(gh), 'clean', '--dry-run', ...argv)

    const missing = cannedGh([], MISSING)
    expect(said((await clean(missing)).err)).toEqual([
      'repo-cleaner clean: Pull requests not looked up: `gh` is not installed. Without them, local rows are judged on git alone: install `gh`, or pass --provider none to stop asking.',
    ])
    const signedOut = await clean(cannedGh([], { signedInHosts: [], authenticated: false }))
    expect(said(signedOut.err)).toHaveLength(1)
    expect(signedOut.err).toContain('check `gh auth status`')
    // A failed listing has its note, and only that.
    const failed = await clean(cannedGh([], { listError: 'HTTP 502' }))
    expect(failed.err.split('\n').filter((l) => l !== '')).toEqual([
      expect.stringContaining('Listing PRs with `gh api` failed (HTTP 502)'),
    ])

    expect((await clean(cannedGh(merged))).err).toBe('')
    expect((await clean(missing, '--provider', 'none')).err).toBe('')
    expect(said((await clean(missing, '--format', 'json')).err)).toEqual([])

    const file = join(dirname(root), 'plan.json')
    await cli(root, runners(cannedGh(merged)), 'plan', '-o', file)
    const saved = await clean(missing, '--plan', file)
    expect(said(saved.err)).toEqual([expect.stringContaining('plan again with --provider none')])
  })
})
