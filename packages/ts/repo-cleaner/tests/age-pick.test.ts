/**
 * `--pick-review-older-than`: every `review` local branch whose last commit
 * is older than the duration is picked, as if named with `--pick`.
 *
 * Fixture: a worker with a bare `origin`, named acme/app on GitHub, and `main`
 * pushed; `old-a` (60 days) and `old-b` (45 days), unmerged review branches;
 * `new-c` (5 days), the same but recent; `merged`, a delete row; and a dirty
 * worktree on `old-wt` (90 days). Each branch was also made on its day, so its
 * reflog is as old. Unless a test says otherwise `gh` is signed in and lists
 * no pull request.
 */

import { afterEach, describe, expect, test } from 'vitest'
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
import { dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeBareAndWorker } from '@osdlc/typed-git/testing'

import { cannedGh, interposedRunner, isGetUrlOrigin, sh, type CannedPr } from './helpers.ts'
import { parseAge, pickedByAge } from '../src/approval.ts'
import { check, run as runClean } from '../src/clean.ts'
import { main, type MainDeps } from '../src/cli.ts'
import { parsePlan, plan, type Plan } from '../src/plan.ts'
import { ReceiptSchema, type Receipt, type Step } from '../src/receipt.ts'
import { renderPreview } from '../src/render.ts'
import { sweep, type SweepOptions } from '../src/sweep.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

const DAY = 86_400_000

const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString()

/** Run git with both dates `n` days back, which the reflog records too. */
function shAged(cwd: string, args: string[], n: number): void {
  const date = daysAgo(n)
  new Git(cwd, {
    env: { ...IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).rawChecked(args)
}

/** Commit, empty, with both dates `n` days back. */
const commitAged = (cwd: string, message: string, n: number): void =>
  shAged(cwd, ['commit', '-q', '--allow-empty', '-m', message], n)

/** Real git, except that `origin`'s URL is `url`. */
const originAt = (url: string) =>
  interposedRunner((argv) =>
    isGetUrlOrigin(argv) ? { exitCode: 0, stdout: `${url}\n`, stderr: '' } : undefined,
  )

const git = originAt('https://github.com/acme/app.git')

/** The runners for a repository on GitHub whose pull requests are `prs`. */
const onGitHub = (prs: CannedPr[] = [], opts: Parameters<typeof cannedGh>[1] = {}) => ({
  git,
  gh: cannedGh(prs, opts),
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
  writeFileSync(join(root, 'tracked.txt'), 'one\n')
  sh(root, ['add', 'tracked.txt'])
  sh(root, ['commit', '-q', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  for (const [name, days] of [
    ['old-a', 60],
    ['old-b', 45],
    ['new-c', 5],
  ] as const) {
    shAged(root, ['checkout', '-q', '-b', name, 'main'], days)
    commitAged(root, `wip: ${name}`, days)
  }
  sh(root, ['checkout', '-q', 'main'])
  sh(root, ['branch', 'merged', 'main'])
  const worktree = join(pair.parent, 'wt-old')
  shAged(root, ['worktree', 'add', '-q', '-b', 'old-wt', worktree, 'main'], 90)
  commitAged(worktree, 'wip: old-wt', 90)
  writeFileSync(join(worktree, 'tracked.txt'), 'one\nchanged\n')
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree) }
}

async function run(argv: string[], cwd: string, deps: MainDeps = {}) {
  const ctx = captureContext({ cwd })
  const code = await main(argv, ctx, { confirm: () => null, runners: onGitHub(), ...deps })
  return { code, out: ctx.io.out, err: ctx.io.err }
}

interface DryRun {
  steps: Step[]
  dropped: Receipt['dropped']
  pickedByAge: Array<{ id: string; lastCommit: string; lastUsed?: string }>
}

const branches = (dir: string): string[] =>
  sh(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).split('\n').filter(Boolean)

const PICK = ['--pick-review-older-than', '30d']

/** A plan of the fixture, whose pull requests are looked up. */
const planOf = (fx: Fixture, opts: SweepOptions = {}): Plan =>
  plan(sweep([fx.root], { cwd: fx.root, ...onGitHub(), ...opts }))

const thirtyDaysAgo = (): Date => new Date(Date.now() - 30 * DAY)

/** Why each dropped row was dropped, by row id. */
const whyDropped = (dropped: Receipt['dropped']): Record<string, string> =>
  Object.fromEntries(dropped.map((d) => [d.row, `${d.reason}: ${d.detail}`]))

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
    const p = planOf(fx)
    const preview = check(p, {}, { cwd: fx.root })
    const { aged: _, ...approval } = preview.approval
    expect(renderPreview({ ...preview, approval })).toContain('branch:merged')
    expect(runClean({ ...preview, approval }, { cwd: fx.root }).status).toBe('complete')
  })

  test('a row picked by age that the re-check no longer judges review is dropped', () => {
    const fx = buildFixture()
    const p = planOf(fx)
    const before = thirtyDaysAgo()
    expect(pickedByAge(p, before).map((r) => r.id)).toEqual(['branch:old-a', 'branch:old-b'])
    // Checked out since the plan: the branch is now kept for its worktree.
    sh(fx.root, ['worktree', 'add', '-q', join(fx.root, '..', 'wt-a'), 'old-a'])
    const preview = check(
      p,
      { pickReviewBefore: before, allow: ['abandon-unmerged'] },
      { cwd: fx.root, ...onGitHub() },
    )
    expect(preview.steps.map((s) => s.row)).toEqual(['branch:merged', 'branch:old-b'])
    expect(preview.dropped.find((d) => d.row === 'branch:old-a')?.reason).toBe('keep')
    expect(preview.approval.aged!.map((r) => r.id)).toEqual(['branch:old-b'])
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

describe('a branch whose pull requests are open, or could not be checked', () => {
  const ALLOW = [...PICK, '--allow', 'abandon-unmerged']

  test('one with an open PR and an unpushed commit is kept, in the default scope', async () => {
    const fx = buildFixture()
    // The PR's head is behind the local tip: `old-a` has a commit no one pushed.
    const pushed = sh(fx.root, ['rev-parse', 'main'])
    const runners = onGitHub([
      { number: 7, state: 'OPEN', headRefName: 'old-a', headRefOid: pushed },
    ])
    // Not even with confirm-open-pr allowed: that is for a branch picked by name.
    const res = await run(
      ['clean', ...ALLOW, '--allow', 'confirm-open-pr', '--yes', '--format', 'json'],
      fx.root,
      { runners },
    )
    expect(res.code).toBe(0)
    expect(branches(fx.root)).toContain('old-a')
    // Looked up, and with none open: picked.
    expect(branches(fx.root)).not.toContain('old-b')
    const { pickedByAge: picked, receipt } = JSON.parse(res.out) as DryRun & { receipt: Receipt }
    expect(picked.map((p) => p.id)).toEqual(['branch:old-b'])
    expect(whyDropped(receipt.dropped)['branch:old-a']).toMatch(/^needs-pick: keep: open PR #7/)
  })

  test.each([
    [
      'gh is signed out',
      { authenticated: false },
      '`gh` is not signed in, or cannot reach github.com',
      'check `gh auth status`, or ',
    ],
    ['gh is missing', { installed: false }, '`gh` is not installed', 'install `gh`, or '],
    ['the listing fails', { listError: 'HTTP 502' }, '`gh api` failed', ''],
    ['the listing is incomplete', { apiFails: true }, '`gh api` did not read every PR', ''],
  ])('not run when %s, unless confirm-open-pr is allowed', async (_, opts, why, fix) => {
    const fx = buildFixture()
    const runners = onGitHub([], opts)
    const res = await run(['clean', ...ALLOW, '--yes', '--format', 'json'], fx.root, { runners })
    expect(res.code).toBe(0)
    expect(branches(fx.root)).toEqual(expect.arrayContaining(['old-a', 'old-b']))
    const { receipt } = JSON.parse(res.out) as { receipt: Receipt }
    expect(whyDropped(receipt.dropped)['branch:old-a']).toBe(
      `not-allowed: needs confirm-open-pr: pull requests could not be checked (${why}); ${fix}pass \`--allow confirm-open-pr\` once you have checked`,
    )

    const one = await run(
      ['clean', ...ALLOW, '--allow', 'confirm-open-pr=old-a', '--yes'],
      fx.root,
      { runners },
    )
    expect(one.code).toBe(0)
    expect(one.out).not.toContain('unused: --allow')
    expect(branches(fx.root)).not.toContain('old-a')
    expect(branches(fx.root)).toContain('old-b')
  })

  test('the preview names both risks, and the summary asks for exactly those', async () => {
    const fx = buildFixture()
    const res = await run(['clean', ...PICK, '--dry-run'], fx.root, {
      runners: onGitHub([], { authenticated: false }),
    })
    expect(res.out).toContain('needs abandon-unmerged, confirm-open-pr: pull requests could not')
    expect(res.out).toMatch(/2 not-allowed \(--allow abandon-unmerged, --allow confirm-open-pr\)/)
  })

  test('a branch picked by name asks for no pull request check', async () => {
    const fx = buildFixture()
    const res = await run(
      ['clean', '--pick', 'old-a', '--allow', 'abandon-unmerged', '--yes'],
      fx.root,
      { runners: onGitHub([], { authenticated: false }) },
    )
    expect(res.code).toBe(0)
    expect(branches(fx.root)).not.toContain('old-a')
    // Beside an age pick, too.
    await run(['clean', ...ALLOW, '--pick', 'old-b', '--yes'], fx.root, {
      runners: onGitHub([], { authenticated: false }),
    })
    expect(branches(fx.root)).not.toContain('old-b')
  })

  test('a host that only a guess says is GitHub is not a check; --provider github says it is', async () => {
    const fx = buildFixture()
    const runners = {
      git: originAt('https://bitbucket.org/acme/app.git'),
      gh: cannedGh([], { signedInHosts: ['github.com'] }),
    }
    const dry = [...ALLOW, '--dry-run', '--format', 'json']
    const guessed = JSON.parse((await run(['clean', ...dry], fx.root, { runners })).out) as DryRun
    expect(whyDropped(guessed.dropped)['branch:old-a']).toContain(
      '`gh` is not signed in to bitbucket.org',
    )
    const named = JSON.parse(
      (await run(['clean', '--provider', 'github', ...dry], fx.root, { runners })).out,
    ) as DryRun
    expect(named.steps.map((s) => s.row)).toContain('branch:old-a')
    // With remote rows `auto` asks it all the same, and that is no check either.
    const all = JSON.parse(
      (await run(['clean', '--all', ...dry], fx.root, { runners })).out,
    ) as DryRun
    expect(whyDropped(all.dropped)['branch:old-a']).toContain(
      'bitbucket.org may not be a GitHub host',
    )
    // Signed in to that host, a local sweep's lookup is a check.
    const own = { ...runners, gh: cannedGh([], { signedInHosts: ['bitbucket.org'] }) }
    const asked = JSON.parse(
      (await run(['clean', ...dry], fx.root, { runners: own })).out,
    ) as DryRun
    expect(asked.steps.map((s) => s.row)).toContain('branch:old-a')
  })

  test('a plan records whether they were checked; the re-check judges on its own lookup', async () => {
    const fx = buildFixture()
    const approval = { pickReviewBefore: thirtyDaysAgo(), allow: ['abandon-unmerged'] as const }
    const signedOut = onGitHub([], { authenticated: false })
    const agedSteps = (p: Plan, runners: ReturnType<typeof onGitHub>): string[] =>
      check(p, approval, { cwd: fx.root, ...runners })
        .steps.map((s) => s.row)
        .filter((id) => id !== 'branch:merged')

    const checked = planOf(fx)
    expect(checked.repos[0]!.prsChecked).toBe(true)
    expect(agedSteps(checked, onGitHub())).toEqual(['branch:old-a', 'branch:old-b'])
    expect(agedSteps(checked, signedOut)).toEqual([])

    const unchecked = planOf(fx, signedOut)
    expect(unchecked.repos[0]!.prsChecked).toBe(false)
    expect(agedSteps(unchecked, onGitHub())).toEqual(['branch:old-a', 'branch:old-b'])

    // A plan made before it was recorded loads, and is judged the same way.
    const { prsChecked: _, ...repo } = checked.repos[0]!
    const old = parsePlan(JSON.stringify({ ...checked, repos: [repo] }), 'old')
    expect(agedSteps(old, signedOut)).toEqual([])

    // A plan that was told to look none up has a re-check that looks none up.
    const path = join(fx.root, 'plan.json')
    await run(['plan', '--provider', 'none', '-o', path], fx.root)
    const res = await run(['clean', '--plan', path, ...ALLOW, '--dry-run'], fx.root)
    expect(res.out).toContain(
      '(the sweep looked none up); sweep or plan again without `--provider none`',
    )
  })

  test('one that landed since the plan still needs its pull requests checked', () => {
    const fx = buildFixture()
    const p = planOf(fx)
    sh(fx.root, ['push', '-q', 'origin', 'old-a:main'])
    const at = (opts?: Parameters<typeof onGitHub>[1]) => ({ cwd: fx.root, ...onGitHub([], opts) })
    const approval = { pickReviewBefore: thirtyDaysAgo() }
    expect(check(p, approval, at()).steps.map((s) => s.row)).toContain('branch:old-a')
    const signedOut = check(p, approval, at({ authenticated: false }))
    expect(signedOut.steps.map((s) => s.row)).not.toContain('branch:old-a')
    expect(whyDropped(signedOut.dropped)['branch:old-a']).toMatch(
      /^not-allowed: needs confirm-open-pr: /,
    )
  })

  test('a guessed host is no check in a second checkout of the repository either', () => {
    const fx = buildFixture()
    const second = join(dirname(fx.root), 'second')
    sh(dirname(fx.root), ['clone', '-q', fx.bare, second])
    shAged(second, ['checkout', '-q', '-b', 'old-c', 'main'], 60)
    commitAged(second, 'wip: old-c', 60)
    sh(second, ['checkout', '-q', 'main'])
    const at = {
      cwd: fx.root,
      git: originAt('https://git.example.com/acme/app.git'),
      gh: cannedGh([], { signedInHosts: ['github.com'] }),
    }
    const swept = sweep([fx.root, second], { ...at, remotes: ['*'] })
    // Its remote branches are judged in the first one.
    expect(swept.repos.map((r) => r.repo!.remotes.map((x) => x.judged))).toEqual([[true], [false]])
    const p = plan(swept)
    expect(p.repos.map((r) => r.prsChecked)).toEqual([false, false])
    const allow = ['abandon-unmerged'] as const
    const preview = check(p, { pickReviewBefore: thirtyDaysAgo(), allow }, { ...at, sweep: swept })
    expect(whyDropped(preview.dropped)['branch:old-c']).toContain('may not be a GitHub host')
    expect(preview.steps.map((s) => s.row)).not.toContain('branch:old-c')
  })

  test('a lookup that fails only at the run drops the rows the preview showed', () => {
    const fx = buildFixture()
    const preview = check(
      planOf(fx),
      { pickReviewBefore: thirtyDaysAgo(), allow: ['abandon-unmerged'] },
      { cwd: fx.root, ...onGitHub() },
    )
    expect(preview.steps.map((s) => s.row)).toContain('branch:old-a')
    const receipt = runClean(preview, { cwd: fx.root, ...onGitHub([], { listError: 'down' }) })
    expect(receipt.steps.map((s) => s.row)).toEqual(['branch:merged'])
    expect(whyDropped(receipt.dropped)['branch:old-a']).toContain('could not be checked')
    expect(branches(fx.root)).toContain('old-a')
  })
})

describe('how old a branch is', () => {
  const dry = ['clean', ...PICK, '--dry-run', '--format', 'json']
  const pickedIn = async (fx: Fixture): Promise<string[]> =>
    (JSON.parse((await run(dry, fx.root)).out) as DryRun).pickedByAge.map((p) => p.id)

  test('one made today at an old commit is not old', async () => {
    const fx = buildFixture()
    shAged(fx.root, ['branch', 'fresh', 'old-a'], 0)
    expect(await pickedIn(fx)).toEqual(['branch:old-a', 'branch:old-b'])
  })

  test('the later of the two dates is shown, and a plan without lastUsed falls back', () => {
    const fx = buildFixture()
    // Made 40 days ago at a commit 60 days old.
    shAged(fx.root, ['branch', 'remade', 'old-a'], 40)
    const p = planOf(fx)
    const row = p.repos[0]!.rows.find((r) => r.id === 'branch:remade')!
    expect(Math.round((Date.now() - Date.parse(row.lastUsed!)) / DAY)).toBe(40)
    expect(Math.round((Date.now() - Date.parse(row.lastCommit!)) / DAY)).toBe(60)
    const ids = (days: number): string[] =>
      pickedByAge(p, new Date(Date.now() - days * DAY)).map((r) => r.id)
    expect(ids(30)).toContain('branch:remade')
    expect(ids(50)).toEqual(['branch:old-a'])

    const text = renderPreview(
      check(p, { pickReviewBefore: thirtyDaysAgo() }, { cwd: fx.root, ...onGitHub() }),
    )
    expect(text).toContain(`picked by age: last used ${row.lastUsed!}`)
    expect(text).toMatch(/branch:old-a\n.*\n +picked by age: last commit /)

    delete row.lastUsed
    expect(ids(50)).toEqual(['branch:old-a', 'branch:remade'])
  })

  test('a reflog that is missing, garbled or from the future', async () => {
    const fx = buildFixture()
    const log = (name: string): string => join(fx.root, '.git', 'logs', 'refs', 'heads', name)
    const sha = sh(fx.root, ['rev-parse', 'old-a'])
    const entry = (seconds: number | string): string =>
      `${sha} ${sha} A B <a@b.c> ${seconds} +0000\tcommit: x\n`
    const seconds = (days: number): number => Math.floor((Date.now() - days * DAY) / 1000)

    // Not a time: passed over, and the newest entry counts wherever it stands.
    writeFileSync(
      log('old-a'),
      `garbage\n${entry('soon')}${entry(seconds(35))}${entry(seconds(50))}`,
    )
    writeFileSync(log('old-b'), '')
    expect(await pickedIn(fx)).toEqual(['branch:old-a', 'branch:old-b'])
    writeFileSync(log('old-a'), `${entry(seconds(2))}${entry(seconds(50))}`)
    expect(await pickedIn(fx)).toEqual(['branch:old-b'])
    // A wrong clock says nothing of how old the branch is, so it is not old.
    for (const future of [seconds(-400), '9'.repeat(30)]) {
      writeFileSync(log('old-a'), entry(future))
      expect(await pickedIn(fx)).toEqual(['branch:old-b'])
    }
    // There, but not readable as a file: it may say anything, so it counts as now.
    rmSync(log('old-a'))
    mkdirSync(log('old-a'))
    expect(await pickedIn(fx)).toEqual(['branch:old-b'])
  })

  test('with reftable refs, git is asked for the reflog', () => {
    const fx = buildFixture()
    // Marks the ref format, as git does; the refs stay files, so any git reads them.
    mkdirSync(join(fx.root, '.git', 'reftable'))
    const days: Record<string, number | null> = { 'old-a': 2, 'old-b': 40, 'new-c': null }
    const asked = interposedRunner((argv) => {
      if (isGetUrlOrigin(argv)) {
        return { exitCode: 0, stdout: 'https://github.com/acme/app.git\n', stderr: '' }
      }
      if (!argv.includes('-g')) return undefined
      const name = argv.find((a) => a.startsWith('refs/heads/'))!.slice('refs/heads/'.length)
      const n = days[name]
      if (n === null) return { exitCode: 128, stdout: '', stderr: 'fatal: broken' }
      if (n === undefined) return { exitCode: 0, stdout: '', stderr: '' }
      const at = (d: number): number => Math.floor((Date.now() - d * DAY) / 1000)
      return { exitCode: 0, stdout: `${name}@{${at(n)}}\n${name}@{${at(80)}}\n`, stderr: '' }
    })
    const rows = planOf(fx, { git: asked }).repos[0]!.rows
    const age = (name: string): number | undefined => {
      const used = rows.find((r) => r.id === `branch:${name}`)!.lastUsed
      return used === undefined ? undefined : Math.round((Date.now() - Date.parse(used)) / DAY)
    }
    expect([age('old-a'), age('old-b'), age('new-c'), age('merged')]).toEqual([2, 40, 0, undefined])
  })

  test('in a repository made with reftable refs', (ctx) => {
    const root = mkdtempSync(join(tmpdir(), 'reftable-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    // git 2.45 and later have it.
    const made = new Git(root).raw(['init', '-q', '-b', 'main', '--ref-format=reftable'])
    if (made.exitCode !== 0) return ctx.skip()
    commitAged(root, 'initial', 60)
    shAged(root, ['branch', 'today'], 0)
    shAged(root, ['branch', 'before'], 40)
    const rows = plan(sweep([root], { cwd: root })).repos[0]!.rows
    const age = (name: string): number =>
      Math.round(
        (Date.now() - Date.parse(rows.find((r) => r.id === `branch:${name}`)!.lastUsed!)) / DAY,
      )
    expect([age('today'), age('before')]).toEqual([0, 40])
  })
})

describe('a branch used since the plan', () => {
  test.each([
    [
      'made again',
      (root: string, sha: string) => {
        sh(root, ['branch', '-D', 'old-a'])
        shAged(root, ['branch', 'old-a', sha], 0)
      },
    ],
    [
      'moved and moved back',
      (root: string, sha: string) => {
        shAged(root, ['branch', '-f', 'old-a', 'main'], 0)
        shAged(root, ['branch', '-f', 'old-a', sha], 0)
      },
    ],
  ])('%s at the same commit, is dropped', (_, use) => {
    const fx = buildFixture()
    const p = planOf(fx)
    use(fx.root, sh(fx.root, ['rev-parse', 'old-a']))
    const at = { cwd: fx.root, ...onGitHub() }
    const allow = ['abandon-unmerged'] as const
    const preview = check(p, { pickReviewBefore: thirtyDaysAgo(), allow }, at)
    expect(preview.steps.map((s) => s.row)).toEqual(['branch:merged', 'branch:old-b'])
    expect(whyDropped(preview.dropped)['branch:old-a']).toMatch(/^changed: .*used since the plan/)
    // Named, it is the person's own choice.
    const named = check(p, { pick: ['old-a'], allow }, at)
    expect(named.steps.map((s) => s.row)).toContain('branch:old-a')
  })

  test('between the preview and the run, is dropped', () => {
    const fx = buildFixture()
    const at = { cwd: fx.root, ...onGitHub() }
    const allow = ['abandon-unmerged'] as const
    const preview = check(planOf(fx), { pickReviewBefore: thirtyDaysAgo(), allow }, at)
    const sha = sh(fx.root, ['rev-parse', 'old-a'])
    sh(fx.root, ['branch', '-D', 'old-a'])
    shAged(fx.root, ['branch', 'old-a', sha], 0)
    const receipt = runClean(preview, at)
    expect(whyDropped(receipt.dropped)['branch:old-a']).toMatch(/^changed: /)
    expect(branches(fx.root)).toContain('old-a')
    expect(branches(fx.root)).not.toContain('old-b')
  })
})

describe('what is recorded as picked by age', () => {
  test('with --branch, not a branch whose worktree the run leaves', async () => {
    const fx = buildFixture()
    const at = ['clean', '--branch', 'old-wt', ...PICK, '--dry-run', '--format', 'json']
    for (const allow of [[], ['--allow', 'abandon-unmerged']]) {
      const out = JSON.parse((await run([...at, ...allow], fx.root)).out) as DryRun
      expect(out.pickedByAge).toEqual([])
      expect(out.steps).toEqual([])
    }
    // Picked with its worktree, it goes, and it is.
    const allows = ['--allow', 'abandon-unmerged', '--allow', 'discard-changes']
    const both = ['--pick', fx.worktree, ...allows]
    const out = JSON.parse((await run([...at, ...both], fx.root)).out) as DryRun
    expect(out.pickedByAge.map((p) => p.id)).toEqual(['branch:old-wt'])
    expect(out.steps.map((s) => s.row)).toEqual([`worktree:${fx.worktree}`, 'branch:old-wt'])
  })

  test('a real run says it in its JSON and its receipt, and only then', async () => {
    const fx = buildFixture()
    const path = join(dirname(fx.root), 'out', 'receipt.json')
    mkdirSync(dirname(path))
    const res = await run(
      [
        'clean',
        ...PICK,
        '--allow',
        'abandon-unmerged=old-a',
        '--receipt',
        path,
        '--yes',
        '--format',
        'json',
      ],
      fx.root,
    )
    const out = JSON.parse(res.out) as DryRun & { receipt: Receipt }
    expect(out.pickedByAge.map((p) => p.id)).toEqual(['branch:old-a', 'branch:old-b'])
    const saved = ReceiptSchema.parse(JSON.parse(readFileSync(path, 'utf-8')))
    expect(saved.pickedByAge).toEqual(out.pickedByAge)
    // `merged` ran by the default rule, and `old-b` was picked but not allowed.
    expect(saved.steps.map((s) => s.row)).toEqual(['branch:merged', 'branch:old-a'])

    const plain = await run(
      ['clean', '--pick', 'old-b', '--allow', 'abandon-unmerged', '--yes', '--format', 'json'],
      fx.root,
    )
    const none = JSON.parse(plain.out) as DryRun & { receipt: Receipt }
    expect(none.pickedByAge).toEqual([])
    expect(none.receipt).not.toHaveProperty('pickedByAge')
  })
})
