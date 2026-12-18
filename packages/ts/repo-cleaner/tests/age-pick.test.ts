/**
 * `--pick-review-older-than`: every `review` local branch whose last commit
 * is older than the duration is picked, as if named with `--pick`.
 *
 * Fixture: a worker with a bare `origin` and `main` pushed; `old-a` (60 days)
 * and `old-b` (45 days), unmerged review branches; `new-c` (5 days), the same
 * but recent; `merged`, a delete row; and a dirty worktree on `old-wt` (90
 * days).
 */

import { afterEach, describe, expect, test } from 'vitest'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import { sh } from './helpers.ts'
import { parseAge, pickedByAge } from '../src/approval.ts'
import { check, run as runClean } from '../src/clean.ts'
import { main, type MainDeps } from '../src/cli.ts'
import { plan, type Plan } from '../src/plan.ts'
import type { Receipt, Step } from '../src/receipt.ts'
import { renderPreview } from '../src/render.ts'
import { sweep } from '../src/sweep.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

const DAY = 86_400_000

const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString()

/** Commit, empty, with both dates `n` days back. */
function commitAged(cwd: string, message: string, n: number): void {
  const date = daysAgo(n)
  new Git(cwd, {
    env: { ...IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).rawChecked(['commit', '-q', '--allow-empty', '-m', message])
}

interface Fixture {
  root: string
  bare: string
  worktree: string
}

function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  writeFileSync(join(root, 'tracked.txt'), 'one\n')
  sh(root, ['add', 'tracked.txt'])
  sh(root, ['commit', '-q', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  for (const [name, days] of [
    ['old-a', 60],
    ['old-b', 45],
    ['new-c', 5],
  ] as const) {
    sh(root, ['checkout', '-q', '-b', name, 'main'])
    commitAged(root, `wip: ${name}`, days)
  }
  sh(root, ['checkout', '-q', 'main'])
  sh(root, ['branch', 'merged', 'main'])
  const worktree = join(pair.parent, 'wt-old')
  sh(root, ['worktree', 'add', '-q', '-b', 'old-wt', worktree, 'main'])
  commitAged(worktree, 'wip: old-wt', 90)
  writeFileSync(join(worktree, 'tracked.txt'), 'one\nchanged\n')
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree) }
}

async function run(argv: string[], cwd: string, deps: MainDeps = {}) {
  const ctx = captureContext({ cwd })
  const code = await main(argv, ctx, { confirm: () => null, ...deps })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

interface DryRun {
  steps: Step[]
  dropped: Receipt['dropped']
  pickedByAge: Array<{ id: string; lastCommit: string }>
}

const branches = (dir: string): string[] =>
  sh(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).split('\n').filter(Boolean)

const PICK = ['--pick-review-older-than', '30d']

describe('--pick-review-older-than', () => {
  test('a dry run lists every review branch older than the duration, and no newer one', async () => {
    const fx = buildFixture()
    const res = await run(['clean', ...PICK, '--dry-run', '--format', 'json'], fx.root)
    expect(res.code).toBe(0)
    const out = JSON.parse(res.out) as DryRun
    expect(out.pickedByAge.map((p) => p.id).sort()).toEqual(['branch:old-a', 'branch:old-b'])
    // Picked, but each still needs its risk allowed.
    const dropped = Object.fromEntries(out.dropped.map((d) => [d.row, `${d.reason}: ${d.detail}`]))
    expect(dropped['branch:old-a']).toBe('not-allowed: needs abandon-unmerged')
    expect(dropped['branch:old-b']).toBe('not-allowed: needs abandon-unmerged')
    expect(dropped['branch:new-c']).toMatch(/^needs-pick: review/)
    expect(out.steps.map((s) => s.row)).toEqual(['branch:merged'])

    const text = await run(['clean', ...PICK, '--dry-run'], fx.root)
    expect(text.out).toMatch(/skip +branch:old-a\n.*\n +picked by age: last commit \d{4}-/)
  })

  test('picked rows run only with --allow abandon-unmerged', async () => {
    const fx = buildFixture()
    const refused = await run(['clean', ...PICK, '--yes'], fx.root)
    expect(refused.code).toBe(0)
    expect(branches(fx.root)).toContain('old-a')

    const res = await run(['clean', ...PICK, '--allow', 'abandon-unmerged', '--yes'], fx.root)
    expect(res.code).toBe(0)
    const left = branches(fx.root)
    expect(left).not.toContain('old-a')
    expect(left).not.toContain('old-b')
    expect(left).toEqual(expect.arrayContaining(['main', 'new-c', 'old-wt']))
  })

  test('a dirty worktree, and the branch it holds, are never picked by age', async () => {
    const fx = buildFixture()
    const res = await run(
      [
        'clean',
        ...PICK,
        '--allow',
        'abandon-unmerged',
        '--allow',
        'discard-changes',
        '--dry-run',
        '--format',
        'json',
      ],
      fx.root,
    )
    const out = JSON.parse(res.out) as DryRun
    expect(out.pickedByAge.map((p) => p.id)).not.toContain('branch:old-wt')
    const touched = [...out.steps.map((s) => s.row), ...out.dropped.map((d) => d.row)]
    expect(touched).not.toContain('branch:old-wt')
    expect(out.steps.map((s) => s.row)).not.toContain(`worktree:${fx.worktree}`)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('--spare removes a row from the age pick', async () => {
    const fx = buildFixture()
    const res = await run(
      ['clean', ...PICK, '--spare', 'old-a', '--allow', 'abandon-unmerged', '--yes'],
      fx.root,
    )
    expect(res.code).toBe(0)
    const left = branches(fx.root)
    expect(left).toContain('old-a')
    expect(left).not.toContain('old-b')
  })

  test('with --archive, the picked work is archived before it is deleted', async () => {
    const fx = buildFixture()
    const tips = ['old-a', 'old-b'].map((name) => sh(fx.root, ['rev-parse', name]))
    const res = await run(
      ['clean', ...PICK, '--archive', '--allow', 'discard-archived', '--yes', '--format', 'json'],
      fx.root,
    )
    expect(res.code).toBe(0)
    const { receipt } = JSON.parse(res.out) as { receipt: Receipt }
    expect(receipt.status).toBe('complete')
    const actions = receipt.steps.map((s) => `${s.action} ${s.row}`)
    expect(actions[0]).toMatch(/^archive /)
    expect(actions).toEqual(
      expect.arrayContaining(['delete-branch branch:old-a', 'delete-branch branch:old-b']),
    )
    const archive = receipt.steps[0]!.archive!.ref
    for (const tip of tips) {
      expect(sh(fx.bare, ['merge-base', '--is-ancestor', tip, archive])).toBe('')
    }
    expect(branches(fx.root)).not.toContain('old-a')
  })

  test('works from a saved plan, which records each branch last commit', async () => {
    const fx = buildFixture()
    const path = join(fx.root, 'plan.json')
    expect((await run(['plan', '-o', path], fx.root)).code).toBe(0)
    const saved = JSON.parse(readFileSync(path, 'utf-8')) as Plan
    const row = saved.repos[0]!.rows.find((r) => r.id === 'branch:old-a')!
    expect(Date.parse(row.lastCommit!)).toBeLessThan(Date.now() - 59 * DAY)

    const res = await run(
      ['clean', '--plan', path, ...PICK, '--allow', 'abandon-unmerged', '--yes'],
      fx.root,
    )
    expect(res.code).toBe(0)
    expect(branches(fx.root)).not.toContain('old-a')
    expect(branches(fx.root)).toContain('new-c')
  })

  test('a plan that records no commit dates is refused', async () => {
    const fx = buildFixture()
    const path = join(fx.root, 'plan.json')
    await run(['plan', '-o', path], fx.root)
    const saved = JSON.parse(readFileSync(path, 'utf-8')) as Plan
    for (const r of saved.repos[0]!.rows) delete r.lastCommit
    writeFileSync(path, JSON.stringify(saved))
    const res = await run(['clean', '--plan', path, ...PICK, '--dry-run'], fx.root)
    expect(res.code).toBe(1)
    expect(res.err).toContain('make a new plan')
    // A row spared or picked by name is not considered, so its date is not needed.
    const spared = await run(
      [
        'clean',
        '--plan',
        path,
        ...PICK,
        '--spare',
        'old-a',
        '--spare',
        'old-b',
        '--spare',
        'new-c',
      ],
      fx.root,
    )
    expect(spared.err).not.toContain('make a new plan')
    expect(
      (
        await run(
          [
            'clean',
            '--plan',
            path,
            ...PICK,
            '--pick',
            'old-a',
            '--spare',
            'old-b',
            '--spare',
            'new-c',
            '--dry-run',
          ],
          fx.root,
        )
      ).code,
    ).toBe(0)
  })

  test('refused combinations', async () => {
    const fx = buildFixture()
    const bad = await run(['clean', '--pick-review-older-than', '30', '--dry-run'], fx.root)
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('bad duration')
    // Too long to be a date: refused, never read as "every review branch".
    for (const huge of ['99999999999d', `${'9'.repeat(400)}d`]) {
      const res = await run(['clean', '--pick-review-older-than', huge, '--dry-run'], fx.root)
      expect(res.code).toBe(2)
      expect(res.err).toContain('at most 100 years')
    }
    const i = await run(['clean', '-i', ...PICK], fx.root, { checklist: () => [] })
    expect(i.code).toBe(2)
    const wt = await run(['clean', '--worktrees', ...PICK, '--dry-run'], fx.root)
    expect(wt.code).toBe(2)
    expect(wt.err).toContain('picks local branches')
  })
})

describe('the library', () => {
  test('parseAge reads hours, days and weeks', () => {
    expect(parseAge('12h')).toBe(12 * 3_600_000)
    expect(parseAge('30d')).toBe(30 * DAY)
    expect(parseAge('2w')).toBe(14 * DAY)
    expect(parseAge('030d')).toBe(30 * DAY)
    expect(parseAge('36500d')).toBe(36_500 * DAY)
    for (const bad of ['0d', '000d', '30', 'd', '1.5d', '30m', '-1d', '36501d', '9999999999w']) {
      expect(() => parseAge(bad)).toThrow('bad duration')
    }
  })

  test('an invalid cutoff is refused, not read as picking every review branch', () => {
    const fx = buildFixture()
    const p = plan(sweep([fx.root], { cwd: fx.root }))
    expect(() => pickedByAge(p, new Date(Number.NaN))).toThrow('not a valid date')
    expect(() => check(p, { pickReviewBefore: new Date('bad') }, { cwd: fx.root })).toThrow(
      'not a valid date',
    )
  })

  test('a resolved approval without aged is read as none', () => {
    const fx = buildFixture()
    const p = plan(sweep([fx.root], { cwd: fx.root }))
    const preview = check(p, {}, { cwd: fx.root })
    const { aged: _, ...approval } = preview.approval
    expect(renderPreview({ ...preview, approval })).toContain('branch:merged')
    expect(runClean({ ...preview, approval }, { cwd: fx.root }).status).toBe('complete')
  })

  test('a row picked by age that the re-check no longer judges review is dropped', () => {
    const fx = buildFixture()
    const p = plan(sweep([fx.root], { cwd: fx.root }))
    const before = new Date(Date.now() - 30 * DAY)
    expect(pickedByAge(p, before).map((r) => r.id)).toEqual(['branch:old-a', 'branch:old-b'])
    // Checked out since the plan: the branch is now kept for its worktree.
    sh(fx.root, ['worktree', 'add', '-q', join(fx.root, '..', 'wt-a'), 'old-a'])
    const preview = check(
      p,
      { pickReviewBefore: before, allow: ['abandon-unmerged'] },
      { cwd: fx.root },
    )
    expect(preview.steps.map((s) => s.row)).toEqual(['branch:merged', 'branch:old-b'])
    expect(preview.dropped.find((d) => d.row === 'branch:old-a')?.reason).toBe('keep')
    expect(renderPreview(preview)).toMatch(/branch:old-b\n.*\n +picked by age: last commit/)
  })

  test('a row picked by name is not also listed as picked by age', () => {
    const fx = buildFixture()
    const p = plan(sweep([fx.root], { cwd: fx.root }))
    const preview = check(
      p,
      { pick: ['old-a'], pickReviewBefore: new Date(Date.now() - 30 * DAY) },
      { cwd: fx.root },
    )
    expect(preview.approval.aged!.map((r) => r.id)).toEqual(['branch:old-b'])
  })
})
