/**
 * Patch equivalence against real repositories: one fixture per merge style,
 * and the cases that must stay unlanded. Everything runs on disk in temp
 * directories; the only fakes are runners that make a git call fail, print
 * nothing or print garbage, to show the check fails closed.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner, spawnRunnerBytes, type CommandResult } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'
import { IDENTITY, makeOriginAndCheckout } from '@osdlc/typed-git/testing'

import { check } from '../src/clean.ts'
import { assessLanding, genericSubject, patchEquivalent, type Onto } from '../src/landing.ts'
import { plan } from '../src/plan.ts'
import { sweep as sweepTargets, type SweepOptions } from '../src/sweep.ts'
import { landedFor, refOf, type Kind, type RepoSweep, type Row } from '../src/types.ts'
import { cannedGh, commitFile, git, interposedRunner, newRepo, settleHead, sh } from './helpers.ts'

const HOOK_TIMEOUT_MS = 60_000

const roots: string[] = []
const fresh = (prefix: string): string => {
  const dir = newRepo(prefix)
  roots.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
}, HOOK_TIMEOUT_MS)

/**
 * Branch `name` off `main` with one commit per `[file, content, subject?]`;
 * returns the shas, oldest first. The subject defaults to `<name>: <file>`.
 */
function branchOff(dir: string, name: string, files: Array<[string, string, string?]>): string[] {
  sh(dir, ['checkout', '-q', '-b', name, 'main'])
  const shas = files.map(([file, content, subject]) =>
    commitFile(dir, file, content, subject ?? `${name}: ${file}`),
  )
  sh(dir, ['checkout', '-q', 'main'])
  return shas
}

/** Squash-merge `branch` into main as one commit. */
function squashMerge(dir: string, branch: string, message = `squash ${branch}`): void {
  sh(dir, ['checkout', '-q', 'main'])
  sh(dir, ['merge', '--squash', branch])
  sh(dir, ['commit', '-q', '-m', message])
}

/** Replay `branch` onto main with a rebase, fast-forward main to it, and drop the copy. */
function rebaseMerge(dir: string, branch: string): void {
  sh(dir, ['checkout', '-q', '-b', `${branch}-copy`, branch])
  sh(dir, ['rebase', '-q', 'main'])
  sh(dir, ['checkout', '-q', 'main'])
  sh(dir, ['merge', '-q', '--ff-only', `${branch}-copy`])
  sh(dir, ['branch', '-q', '-D', `${branch}-copy`])
}

/** The one repository at `dir`, swept from inside it. Its remote, if any, is a local path: `auto` asks no provider. */
function sweep(dir: string, opts: SweepOptions = {}): RepoSweep {
  const swept = sweepTargets([dir], { cwd: dir, ...opts }).repos[0]
  if (swept === undefined) throw new Error(`no repository at ${dir}`)
  if (swept.error !== null) throw new Error(`sweep of ${dir} failed: ${swept.error}`)
  return swept
}

/** Remote branches too, against the remote-tracking refs on disk, with no provider asked. */
const withRemote: SweepOptions = { remotes: [''], provider: 'none' }

function row<K extends Kind>(rows: Row[], kind: K, name: string): Extract<Row, { kind: K }> {
  const found = rows.find((r): r is Extract<Row, { kind: K }> => r.kind === kind && r.name === name)
  if (found === undefined) throw new Error(`no ${kind} row ${name}`)
  return found
}

const branchRow = (dir: string, name: string, opts?: SweepOptions) =>
  row(sweep(dir, opts).rows, 'branch', name)

/** The repository facts a landing check takes, read from a real sweep. */
/** What `dir`'s local rows are judged against. */
function onto(dir: string): Onto {
  const info = sweep(dir).repo
  if (info === null) throw new Error('not a repository')
  return { root: info.root, ref: refOf(landedFor(info)) }
}

/** A client over {@link interposedRunner}. */
function interposed(dir: string, answer: (argv: string[]) => CommandResult | undefined): Git {
  return new Git(dir, { runner: interposedRunner(answer), env: { ...IDENTITY } })
}

const failure = (stderr = 'fatal: boom'): CommandResult => ({ exitCode: 128, stdout: '', stderr })
const printed = (stdout: string): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
const is = (argv: string[], verb: string): boolean => argv.includes(verb)

describe('merge styles', () => {
  test('a merge commit settles on ancestry and records no patch evidence', () => {
    const dir = fresh('landing-merge')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    sh(dir, ['merge', '-q', '--no-ff', '-m', 'merge feat', 'feat'])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.why).toBe('fully merged into main')
    expect(item.evidence.landing).toBeUndefined()
  })

  test('a rebase merge counts as landed, commit by commit', () => {
    const dir = fresh('landing-rebase')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
      ['c.txt', 'c\n'],
    ])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    rebaseMerge(dir, 'feat')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.evidence.landing).toBe('patch-equivalent')
    expect(item.evidence.landingCheck).toBe('per-commit')
    expect(item.evidence.ancestorOfRemoteMain).toBe(false)
    expect(item.commands).toEqual([expect.stringContaining('update-ref -d refs/heads/feat')])
  })

  test('cherry-picked commits count as landed', () => {
    const dir = fresh('landing-pick')
    const shas = branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    for (const sha of shas) sh(dir, ['cherry-pick', sha])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.evidence.landingCheck).toBe('per-commit')
  })

  test('a squash merge of three commits counts as landed with no PR data', () => {
    const dir = fresh('landing-squash')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
      ['c.txt', 'c\n'],
    ])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    squashMerge(dir, 'feat')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.why).toContain('patch-equivalent')
    expect(item.evidence.landing).toBe('patch-equivalent')
    expect(item.evidence.landingCheck).toBe('squashed')
    expect(item.evidence.pr).toBeUndefined()
  })

  test('a squash merge is found after main has moved well past it', () => {
    const dir = fresh('landing-squash-later')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    commitFile(dir, 'later-1.txt', '1\n', 'main: later 1')
    commitFile(dir, 'later-2.txt', '2\n', 'main: later 2')
    expect(branchRow(dir, 'feat').evidence.landingCheck).toBe('squashed')
  })

  test('a squash merge of a branch that merged main in is found', () => {
    const dir = fresh('landing-squash-merged-main')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['checkout', '-q', 'feat'])
    sh(dir, ['merge', '-q', '--no-ff', '-m', 'merge main into feat', 'main'])
    commitFile(dir, 'b.txt', 'b\n', 'feat: b')
    sh(dir, ['checkout', '-q', 'main'])
    squashMerge(dir, 'feat')
    expect(branchRow(dir, 'feat').evidence.landingCheck).toBe('squashed')
  })
})

describe('what stays unlanded', () => {
  test('a branch with an extra commit that is not on main is not landed', () => {
    const dir = fresh('landing-extra')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    squashMerge(dir, 'feat')
    sh(dir, ['checkout', '-q', 'feat'])
    commitFile(dir, 'extra.txt', 'extra\n', 'feat: extra work')
    sh(dir, ['checkout', '-q', 'main'])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })

  test('a rebase merge missing its last commit is not landed, and the commit is named', () => {
    const dir = fresh('landing-partial')
    const shas = branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
      ['c.txt', 'c\n'],
    ])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['cherry-pick', shas[0]!])
    sh(dir, ['cherry-pick', shas[1]!])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
    expect(item.evidence.unmatchedCommits).toEqual([expect.stringContaining('feat: c.txt')])
    expect(item.notes.join(' ')).toContain('feat: c.txt')
  })

  test('an unmatched commit with an empty subject is named without a trailing space', () => {
    const dir = fresh('landing-empty-subject')
    const [a] = branchOff(dir, 'feat', [['a.txt', 'a\n']])
    sh(dir, ['checkout', '-q', 'feat'])
    writeFileSync(join(dir, 'b.txt'), 'b\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['commit', '-q', '--allow-empty-message', '-m', ''])
    const short = sh(dir, ['rev-parse', '--short', 'HEAD'])
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['cherry-pick', a!])
    const unmatched = branchRow(dir, 'feat').evidence.unmatchedCommits ?? []
    expect(unmatched).toHaveLength(1)
    expect(unmatched[0]).toBe(unmatched[0]!.trim())
    expect(short.startsWith(unmatched[0]!.slice(0, 7))).toBe(true)
  })

  test('a plain diverged branch lists no unmatched commits', () => {
    const dir = fresh('landing-diverged')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.unmatchedCommits).toBeUndefined()
  })

  test('a squash merge edited during conflict resolution is not landed', () => {
    const dir = fresh('landing-edited')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['merge', '--squash', 'feat'])
    commitFile(dir, 'a.txt', 'a, edited by hand\n', 'squash feat, with an edit')
    expect(branchRow(dir, 'feat').verdict).toBe('review')
  })

  test('a branch whose changes cancel out matches nothing', () => {
    const dir = fresh('landing-cancel')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'a.txt', 'a\n', 'feat: add')
    sh(dir, ['rm', '-q', 'a.txt'])
    sh(dir, ['commit', '-q', '-m', 'feat: remove'])
    sh(dir, ['checkout', '-q', 'main'])
    // Main holds an empty commit and an unrelated one: neither is a match for
    // the empty combined change.
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'main: empty'])
    commitFile(dir, 'other.txt', 'other\n', 'main: other')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })

  test('a branch of one empty commit is not landed', () => {
    const dir = fresh('landing-empty')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'feat: nothing'])
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'main: nothing too'])
    commitFile(dir, 'other.txt', 'other\n', 'main: other')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })

  test('an empty commit never counts by itself, so only the combined change decides', () => {
    const dir = fresh('landing-empty-among')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    const a = commitFile(dir, 'a.txt', 'a\n', 'feat: a')
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'feat: empty'])
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['commit', '-q', '--allow-empty', '-m', 'main: empty too'])
    sh(dir, ['cherry-pick', a])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.evidence.landingCheck).toBe('squashed')
  })

  test('a merge commit that carries a change of its own is not skipped', () => {
    const dir = fresh('landing-merge-commit')
    const [a] = branchOff(dir, 'feat', [['a.txt', 'a\n']])
    const [side] = branchOff(dir, 'side', [['side.txt', 'side\n']])
    sh(dir, ['checkout', '-q', 'feat'])
    sh(dir, ['merge', '-q', '--no-ff', '--no-commit', 'side'])
    writeFileSync(join(dir, 'evil.txt'), 'only in the merge\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['commit', '-q', '-m', 'merge side, plus a change'])
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    // `git cherry` leaves merge commits out, so every commit it does list is
    // on main. The merge's own change is not.
    sh(dir, ['cherry-pick', a!])
    sh(dir, ['cherry-pick', side!])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })

  test('unrelated histories are not landed', () => {
    const dir = fresh('landing-unrelated')
    sh(dir, ['checkout', '-q', '--orphan', 'stray'])
    commitFile(dir, 'stray.txt', 'stray\n', 'stray: one')
    commitFile(dir, 'stray2.txt', 'stray2\n', 'stray: two')
    sh(dir, ['checkout', '-q', 'main'])
    expect(branchRow(dir, 'stray').verdict).toBe('review')
  })
})

/** True when deleting the row needs the `abandon-unmerged` grant. */
const needsGrant = (item: Row): boolean => item.risks.includes('abandon-unmerged')

describe('a patch match alone needs the grant', () => {
  /**
   * Eight identical lines. `git cherry` hashes the changed lines with their
   * context and ignores line numbers, so inserting a line anywhere in the
   * middle of this file gives one patch id; the merge of two such inserts
   * keeps both lines.
   */
  const BASE = 'z\n'.repeat(8)

  /** BASE with `NEW` inserted after `at` lines. */
  const inserted = (at: number): string =>
    `${'z\n'.repeat(at)}NEW\n${'z\n'.repeat(BASE.split('\n').length - 1 - at)}`

  /** A repository whose base commit has `main.py`. */
  function withMainPy(prefix: string): string {
    const dir = fresh(prefix)
    commitFile(dir, 'main.py', BASE, 'base: main.py')
    return dir
  }

  /** Main inserts a line after 4 lines; the branch inserts the same line after 3. */
  function independentEdit(prefix: string, junkCommits: boolean): string {
    const dir = withMainPy(prefix)
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'main.py', inserted(3), 'feat: insert NEW')
    if (junkCommits) {
      commitFile(dir, 'junk.txt', 'throwaway\n', 'feat: junk')
      sh(dir, ['rm', '-q', 'junk.txt'])
      sh(dir, ['commit', '-q', '-m', 'feat: drop junk'])
    }
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.py', inserted(4), 'main: insert NEW')
    return dir
  }

  test('a whitespace-only difference matches by patch id but conflicts on merge', () => {
    const dir = fresh('landing-fp-indent')
    commitFile(dir, 'cfg.yaml', 'a:\n  x: 1\n', 'base: cfg')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'cfg.yaml', 'a:\n  x: 2\n', 'feat: x is 2')
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'cfg.yaml', 'a:\n      x: 2\n', 'main: x is 2, indented differently')
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('per-commit')
    expect(item.evidence.landingContentConfirmed).toBe(false)
    expect(item.why).toContain('not confirmed')
    expect(needsGrant(item)).toBe(true)
  })

  test('a small edit made independently on main matches a one-commit branch but needs the grant', () => {
    const dir = independentEdit('landing-fp-generic', false)
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('per-commit')
    expect(item.evidence.landingContentConfirmed).toBe(false)
    expect(needsGrant(item)).toBe(true)
  })

  test('a multi-commit branch whose net change equals that edit needs the grant', () => {
    const dir = independentEdit('landing-fp-multi', true)
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('squashed')
    expect(item.evidence.landingContentConfirmed).toBe(false)
    expect(needsGrant(item)).toBe(true)
  })

  test('work that landed and was then reverted on main needs the grant', () => {
    const dir = fresh('landing-fp-reverted')
    const [a] = branchOff(dir, 'feat', [['a.txt', 'a\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['cherry-pick', a!])
    sh(dir, ['revert', '--no-edit', 'HEAD'])
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('per-commit')
    expect(item.evidence.landingContentConfirmed).toBe(false)
    expect(needsGrant(item)).toBe(true)
  })

  test('the same false positives on a worktree and a remote branch need the grant', () => {
    const dir = independentEdit('landing-fp-wt', false)
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    const wtItem = row(sweep(dir).rows, 'worktree', wt)
    expect(wtItem.evidence.landingContentConfirmed).toBe(false)
    expect(wtItem.verdict).toBe('review')
    expect(needsGrant(wtItem)).toBe(true)
    expect(wtItem.notes.join(' ')).toContain('not confirmed')
  })

  test('a worktree whose upstream has its commits is told so, not asked for a grant', () => {
    const dir = independentEdit('landing-fp-upstream', false)
    sh(dir, ['branch', 'feat-copy', 'feat'])
    sh(dir, ['branch', '-q', '--set-upstream-to', 'feat-copy', 'feat'])
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item).toMatchObject({ verdict: 'delete', risks: [] })
    expect(item.why).toBe(
      'clean; patch-equivalent to commits on main (per-commit); content not confirmed by merge-tree, but feat-copy has its commits',
    )
  })

  test('a remote branch with a patch match but different content needs the grant', () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'landing-fp-remote-')))
    roots.push(parent)
    const { origin, checkout } = makeOriginAndCheckout({ parent })
    git(['checkout', '-q', '--detach'], origin.dir)
    const dir = checkout.dir
    commitFile(dir, 'main.py', BASE, 'base: main.py')
    sh(dir, ['push', '-q', 'origin', 'main'])
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'main.py', inserted(3), 'feat: insert NEW')
    sh(dir, ['push', '-q', 'origin', 'feat'])
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.py', inserted(4), 'main: insert NEW')
    sh(dir, ['push', '-q', 'origin', 'main'])
    const remote = row(sweep(dir, withRemote).rows, 'remote', 'origin/feat')
    expect(remote.evidence.landingCheck).toBe('per-commit')
    expect(remote.evidence.landingContentConfirmed).toBe(false)
    expect(needsGrant(remote)).toBe(true)
  })

  test('the same edit made on both sides is confirmed and needs no grant', () => {
    const dir = withMainPy('landing-confirmed-same')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'main.py', inserted(3), 'feat: insert NEW')
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.py', inserted(3), 'main: insert NEW')
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingContentConfirmed).toBe(true)
    expect(item.why).toContain('content confirmed')
    expect(needsGrant(item)).toBe(false)
  })

  test('rebase, cherry-pick and squash merges are confirmed on every kind of row', () => {
    const dir = fresh('landing-confirmed-merges')
    branchOff(dir, 'rebased', [['r.txt', 'r\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    rebaseMerge(dir, 'rebased')
    for (const name of ['squashed', 'wt-branch']) {
      branchOff(dir, name, [
        [`${name}-1.txt`, '1\n'],
        [`${name}-2.txt`, '2\n'],
      ])
      squashMerge(dir, name)
    }
    const wt = join(dir, 'wt', 'wt-branch')
    sh(dir, ['worktree', 'add', '-q', wt, 'wt-branch'])
    const items = sweep(dir).rows
    for (const item of [
      row(items, 'branch', 'rebased'),
      row(items, 'branch', 'squashed'),
      row(items, 'worktree', wt),
    ]) {
      expect(item.evidence.landingContentConfirmed, item.name).toBe(true)
      expect(item.verdict, item.name).toBe('delete')
      expect(needsGrant(item), item.name).toBe(false)
    }
  })

  test('a merge-tree that fails, conflicts, or prints a wrong tree leaves the verdict unconfirmed', () => {
    const dir = fresh('landing-merge-tree-closed')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    const repo = onto(dir)
    const real = new Git(dir, { env: { ...IDENTITY } })
    expect(assessLanding(repo, 'feat', real)).toEqual({ check: 'squashed', confirmed: true })
    const answers: Array<[string, CommandResult]> = [
      ['git older than 2.38', { exitCode: 129, stdout: '', stderr: 'usage: git merge-tree' }],
      ['a failure', failure()],
      ['a conflict', { exitCode: 1, stdout: `${'a'.repeat(40)}\0a.txt\0`, stderr: '' }],
      ['a different tree', printed(`${'a'.repeat(40)}\0`)],
      ['a tree that is not a sha', printed('oops\0')],
      ['no output', printed('')],
    ]
    for (const [name, result] of answers) {
      const git = interposed(dir, (argv) => (is(argv, 'merge-tree') ? result : undefined))
      expect(assessLanding(repo, 'feat', git), name).toEqual({
        check: 'squashed',
        confirmed: false,
      })
    }
  })

  test('a plain merge of main into the branch blocks per-commit, and squashed decides', () => {
    const dir = fresh('landing-merge-of-main')
    const [a] = branchOff(dir, 'feat', [['a.txt', 'a\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['checkout', '-q', 'feat'])
    sh(dir, ['merge', '-q', '--no-ff', '-m', 'merge main into feat', 'main'])
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['cherry-pick', a!])
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('squashed')
  })

  test('squashed accepts any one landed commit with the same net patch', () => {
    // A branch of two commits whose net change was landed as a different single commit.
    const dir = fresh('landing-any-commit')
    sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
    commitFile(dir, 'a.txt', 'one\n', 'feat: one')
    commitFile(dir, 'a.txt', 'one\ntwo\n', 'feat: two')
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'a.txt', 'one\ntwo\n', 'main: written by someone else')
    expect(branchRow(dir, 'feat').evidence.landingCheck).toBe('squashed')
  })
})

describe('merged PR at an earlier head', () => {
  const prFor = (dir: string, head: string) => ({
    // There is no remote, so name the provider: `auto` asks none.
    provider: 'github' as const,
    gh: cannedGh([{ number: 7, state: 'MERGED', headRefName: 'feat', headRefOid: head }]),
  })

  test('a squash merge at the PR head, then a commit that was cherry-picked, is landed', () => {
    const dir = fresh('landing-moved')
    const first = branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ]).at(-1)
    squashMerge(dir, 'feat')
    sh(dir, ['checkout', '-q', 'feat'])
    const later = commitFile(dir, 'later.txt', 'later\n', 'feat: after the merge')
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['cherry-pick', later])
    const item = branchRow(dir, 'feat', { remotes: [''], ...prFor(dir, first!) })
    expect(item.verdict).toBe('delete')
    expect(item.evidence.landingCheck).toBe('head-moved')
    expect(item.evidence.pr?.proof).toBe('head-moved')
  })

  test('the same branch with a commit that is not on main stays, and names that commit', () => {
    const dir = fresh('landing-moved-extra')
    const first = branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ]).at(-1)
    squashMerge(dir, 'feat')
    sh(dir, ['checkout', '-q', 'feat'])
    commitFile(dir, 'later.txt', 'later\n', 'feat: after the merge')
    sh(dir, ['checkout', '-q', 'main'])
    const item = branchRow(dir, 'feat', { remotes: [''], ...prFor(dir, first!) })
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
    expect(item.evidence.unmatchedCommits).toEqual([
      expect.stringContaining('feat: after the merge'),
    ])
    expect(item.notes.join(' ')).toContain('feat: after the merge')
  })

  test('a PR head that was never squash-merged does not lend its trust', () => {
    const dir = fresh('landing-moved-unmerged')
    const first = branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ]).at(-1)
    sh(dir, ['checkout', '-q', 'feat'])
    const later = commitFile(dir, 'later.txt', 'later\n', 'feat: after')
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    sh(dir, ['cherry-pick', later])
    const item = branchRow(dir, 'feat', { remotes: [''], ...prFor(dir, first!) })
    expect(item.verdict).toBe('review')
  })

  test('a PR head that is not in this clone does not count', () => {
    const dir = fresh('landing-moved-missing')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    squashMerge(dir, 'feat')
    sh(dir, ['checkout', '-q', 'feat'])
    commitFile(dir, 'later.txt', 'later\n', 'feat: after')
    sh(dir, ['checkout', '-q', 'main'])
    const item = branchRow(dir, 'feat', { remotes: [''], ...prFor(dir, 'f'.repeat(40)) })
    expect(item.verdict).toBe('review')
  })
})

describe('worktrees and remote branches', () => {
  test('a clean worktree on a squash-merged branch is removable', () => {
    const dir = fresh('landing-wt')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    squashMerge(dir, 'feat')
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('delete')
    expect(item.evidence.landingCheck).toBe('squashed')
    expect(item.evidence.unpushedCommits).toBe(2)
  })

  test('a dirty worktree on a squash-merged branch is still held back', () => {
    const dir = fresh('landing-wt-dirty')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    squashMerge(dir, 'feat')
    writeFileSync(join(wt, 'scratch.txt'), 'uncommitted\n')
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('review')
    expect(item.evidence.dirtyFiles).toBe(1)
  })

  test('a worktree with an unlanded commit is held back', () => {
    const dir = fresh('landing-wt-ahead')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    squashMerge(dir, 'feat')
    commitFile(wt, 'extra.txt', 'extra\n', 'feat: extra')
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })

  describe('with a remote', () => {
    let parent: string
    beforeAll(() => {
      parent = realpathSync(mkdtempSync(join(tmpdir(), 'landing-remote-')))
    })
    afterAll(() => rmSync(parent, { recursive: true, force: true }), HOOK_TIMEOUT_MS)

    test('local and remote copies of a squash-merged branch are both landed', () => {
      const { origin, checkout } = makeOriginAndCheckout({ parent })
      git(['checkout', '-q', '--detach'], origin.dir)
      const dir = checkout.dir
      sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
      commitFile(dir, 'a.txt', 'a\n', 'feat: a')
      commitFile(dir, 'b.txt', 'b\n', 'feat: b')
      sh(dir, ['push', '-q', 'origin', 'feat'])
      sh(dir, ['checkout', '-q', 'main'])
      squashMerge(dir, 'feat')
      sh(dir, ['push', '-q', 'origin', 'main'])
      const items = sweep(dir, withRemote).rows
      const local = row(items, 'branch', 'feat')
      const remote = row(items, 'remote', 'origin/feat')
      expect(local.verdict).toBe('delete')
      expect(local.why).toContain('origin/main')
      expect(remote.verdict).toBe('delete')
      expect(remote.evidence.landingCheck).toBe('squashed')
    })

    test('work merged only into an unpushed local main is not landed', () => {
      const { checkout } = makeOriginAndCheckout({ parent })
      const dir = checkout.dir
      sh(dir, ['checkout', '-q', '-b', 'feat', 'main'])
      commitFile(dir, 'a.txt', 'a\n', 'feat: a')
      sh(dir, ['checkout', '-q', 'main'])
      squashMerge(dir, 'feat')
      expect(branchRow(dir, 'feat').verdict).toBe('review')
    })

    test('a shallow clone is not trusted', () => {
      const { origin } = makeOriginAndCheckout({ parent })
      git(['checkout', '-q', '--detach'], origin.dir)
      const o = origin.dir
      sh(o, ['checkout', '-q', '-b', 'feat', 'main'])
      commitFile(o, 'a.txt', 'a\n', 'feat: a')
      sh(o, ['checkout', '-q', 'main'])
      squashMerge(o, 'feat')
      const shallow = join(parent, 'shallow')
      sh(parent, ['clone', '-q', '--depth', '1', '--no-single-branch', `file://${o}`, shallow])
      sh(shallow, ['checkout', '-q', '-b', 'feat', 'origin/feat'])
      sh(shallow, ['checkout', '-q', 'main'])
      expect(sh(shallow, ['rev-parse', '--is-shallow-repository'])).toBe('true')
      expect(branchRow(shallow, 'feat').verdict).toBe('review')
      expect(patchEquivalent(onto(shallow), 'feat', new Git(shallow))).toBeNull()
    })
  })
})

describe('the check changes nothing', () => {
  const snapshot = (dir: string) => ({
    refs: sh(dir, ['for-each-ref']),
    status: sh(dir, ['status', '--porcelain=v2', '--branch']),
    head: sh(dir, ['rev-parse', 'HEAD']),
    index: sh(dir, ['ls-files', '--stage']),
  })

  test('a failing check writes no ref and leaves status, index and HEAD as they were', () => {
    const dir = fresh('landing-readonly')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    sh(dir, ['checkout', '-q', 'feat'])
    commitFile(dir, 'c.txt', 'c\n', 'feat: c')
    sh(dir, ['checkout', '-q', 'main'])
    writeFileSync(join(dir, 'untracked.txt'), 'u\n')
    writeFileSync(join(dir, 'staged.txt'), 's\n')
    sh(dir, ['add', 'staged.txt'])
    const before = snapshot(dir)
    expect(patchEquivalent(onto(dir), 'feat', new Git(dir))).toBeNull()
    expect(snapshot(dir)).toEqual(before)
  })

  test('a passing squash check writes no ref either', () => {
    const dir = fresh('landing-readonly-pass')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    writeFileSync(join(dir, 'untracked.txt'), 'u\n')
    const before = snapshot(dir)
    expect(patchEquivalent(onto(dir), 'feat', new Git(dir))).toBe('squashed')
    expect(snapshot(dir)).toEqual(before)
  })

  test('it needs no git identity from the user', () => {
    const dir = fresh('landing-no-identity')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    // An identity git rejects: a commit made under it would fail.
    const noIdentity = new Git(dir, {
      env: {
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: '',
        GIT_AUTHOR_EMAIL: '',
        GIT_COMMITTER_NAME: '',
        GIT_COMMITTER_EMAIL: '',
      },
    })
    expect(() => noIdentity.commitTree('HEAD^{tree}', { message: 'needs an identity' })).toThrow()
    expect(patchEquivalent(onto(dir), 'feat', noIdentity)).toBe('squashed')
  })
})

describe('the probe is isolated from local git configuration', () => {
  test('replace refs are ignored, so a replaced commit cannot fake a landing', () => {
    const dir = fresh('landing-replace')
    branchOff(dir, 'feat', [['a.txt', 'a\n']])
    commitFile(dir, 'main.txt', 'main moved on\n', 'main: moves on')
    const repo = onto(dir)
    const git = new Git(dir, { env: { ...IDENTITY } })
    const unlanded = { check: null, unmatched: [], subjects: { matched: 0, total: 1 } }
    expect(assessLanding(repo, 'feat', git)).toMatchObject(unlanded)
    // Make `feat`'s commit read as main's tip: with replacements honoured, its
    // tree and parents would be main's and it would look merged.
    sh(dir, ['replace', '--force', sh(dir, ['rev-parse', 'feat']), sh(dir, ['rev-parse', 'main'])])
    expect(assessLanding(repo, 'feat', git)).toMatchObject(unlanded)
  })

  test('commit signing set in the configuration is not run and no ref appears', () => {
    const dir = fresh('landing-gpgsign')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    const refs = sh(dir, ['for-each-ref'])
    const signing = new Git(dir, {
      env: {
        ...IDENTITY,
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'commit.gpgsign',
        GIT_CONFIG_VALUE_0: 'true',
        GIT_CONFIG_KEY_1: 'gpg.program',
        GIT_CONFIG_VALUE_1: '/nonexistent/gpg',
      },
    })
    expect(assessLanding(onto(dir), 'feat', signing)).toEqual({
      check: 'squashed',
      confirmed: true,
    })
    expect(sh(dir, ['for-each-ref'])).toBe(refs)
  })
})

describe('failing closed', () => {
  let dir: string
  let repo: Onto

  beforeAll(() => {
    dir = fresh('landing-closed')
    branchOff(dir, 'feat', [
      ['a.txt', 'a\n'],
      ['b.txt', 'b\n'],
    ])
    squashMerge(dir, 'feat')
    repo = onto(dir)
  }, HOOK_TIMEOUT_MS)

  test('the fixture is landed when git behaves', () => {
    expect(patchEquivalent(repo, 'feat', new Git(dir, { env: { ...IDENTITY } }))).toBe('squashed')
  })

  test('any git call that fails ends in no evidence', () => {
    for (const verb of ['rev-parse', 'log', 'cherry', 'merge-base', 'commit-tree']) {
      const broken = interposed(dir, (argv) => (is(argv, verb) ? failure() : undefined))
      expect(patchEquivalent(repo, 'feat', broken), verb).toBeNull()
    }
  })

  test('every call failing ends in no evidence', () => {
    const broken = interposed(dir, () => failure())
    expect(assessLanding(repo, 'feat', broken)).toEqual({ check: null, unmatched: [] })
  })

  test('empty cherry output is no evidence', () => {
    const empty = interposed(dir, (argv) => (is(argv, 'cherry') ? printed('') : undefined))
    expect(patchEquivalent(repo, 'feat', empty)).toBeNull()
  })

  test('cherry output that cannot be read is no evidence', () => {
    for (const out of ['garbage\n', '- nothex\n', `x ${'a'.repeat(40)}\n`, '-\n']) {
      const odd = interposed(dir, (argv) => (is(argv, 'cherry') ? printed(out) : undefined))
      expect(patchEquivalent(repo, 'feat', odd), out).toBeNull()
    }
  })

  test('a cherry that claims a different commit is no evidence', () => {
    const wrong = interposed(dir, (argv) =>
      is(argv, 'cherry') ? printed(`- ${'a'.repeat(40)}\n`) : undefined,
    )
    expect(patchEquivalent(repo, 'feat', wrong)).toBeNull()
  })

  test('a missing merge base is no evidence', () => {
    const none = interposed(dir, (argv) =>
      is(argv, 'merge-base') ? { exitCode: 1, stdout: '', stderr: '' } : undefined,
    )
    expect(patchEquivalent(repo, 'feat', none)).toBeNull()
  })

  test('a commit-tree reply that is not a sha is no evidence', () => {
    const odd = interposed(dir, (argv) => (is(argv, 'commit-tree') ? printed('oops\n') : undefined))
    expect(patchEquivalent(repo, 'feat', odd)).toBeNull()
  })

  test('a repository that says it is shallow, or says nothing, is no evidence', () => {
    for (const out of ['true\n', '\n', '--is-shallow-repository\n']) {
      const odd = interposed(dir, (argv) =>
        is(argv, '--is-shallow-repository') ? printed(out) : undefined,
      )
      expect(patchEquivalent(repo, 'feat', odd), out).toBeNull()
    }
  })

  test('a tip or landed ref that does not resolve is no evidence', () => {
    const git = new Git(dir, { env: { ...IDENTITY } })
    expect(patchEquivalent(repo, 'no-such-branch', git)).toBeNull()
    expect(patchEquivalent({ ...repo, ref: 'no-such-main' }, 'feat', git)).toBeNull()
    expect(patchEquivalent(repo, '-x', git)).toBeNull()
  })

  test('a sweep over a failing check keeps the branch for a person', () => {
    const git = interposedRunner((argv) => (is(argv, 'cherry') ? failure() : undefined))
    const item = row(sweep(dir, { git }).rows, 'branch', 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.landing).toBeUndefined()
  })
})

describe('matched by subject when the patches changed', () => {
  /** Three commits with subjects specific enough to match. */
  const WORK: Array<[string, string, string]> = [
    ['parser.txt', 'parse\n', 'Add the parser module'],
    ['shared.txt', 'branch side\n', 'Teach the parser about comments'],
    ['docs.txt', 'docs\n', 'Document the parser options'],
  ]

  /** Commit `content` to `file` on the current branch with `sha`'s message and author: a commit whose patch changed. */
  function landEdited(dir: string, sha: string, file: string, content: string): void {
    writeFileSync(join(dir, file), content)
    sh(dir, ['add', '-A'])
    sh(dir, ['commit', '-q', '-C', sha])
  }

  /**
   * `feat` replayed onto a main that moved on, with the second commit's
   * conflict resolved by hand: its patch differs, its subject does not.
   */
  function rebasedWithConflict(prefix: string): string {
    const dir = fresh(prefix)
    commitFile(dir, 'shared.txt', 'base\n', 'Start the shared notes file')
    const shas = branchOff(dir, 'feat', WORK)
    commitFile(dir, 'shared.txt', 'main side\n', 'Rewrite the shared notes file')
    sh(dir, ['cherry-pick', shas[0]!])
    landEdited(dir, shas[1]!, 'shared.txt', 'main side\nbranch side\n')
    sh(dir, ['cherry-pick', shas[2]!])
    return dir
  }

  test('a branch rebased with a conflict resolved is delete with abandon-unmerged', () => {
    const dir = rebasedWithConflict('landing-subjects')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.why).toContain('subjects')
    expect(needsGrant(item)).toBe(true)
    expect(item.evidence.landing).toBeUndefined()
    expect(item.evidence.subjectsLanded).toEqual({
      matched: 3,
      total: 3,
      unmatched: [],
      changesPresent: true,
    })
  })

  test('a new commit that only shares a subject with one on main stays review', () => {
    for (const [file, subject] of [
      ['lock.txt', 'Update the lockfile'],
      ['version.txt', 'Bump version to 1.4'],
    ] as const) {
      const dir = fresh('landing-subjects-same-name')
      commitFile(dir, file, 'one\n', 'Start the tracked file')
      branchOff(dir, 'feat', [[file, 'three\n', subject]])
      commitFile(dir, file, 'two\n', subject)
      const item = branchRow(dir, 'feat')
      expect(item.verdict, subject).toBe('review')
      expect(item.evidence.subjectsLanded).toEqual({
        matched: 1,
        total: 1,
        unmatched: [],
        changesPresent: false,
      })
      expect(item.notes.join(' ')).toContain('not all of its changes were found there')
    }
  })

  test('a branch line that the conflict resolution dropped keeps the branch for review', () => {
    const dir = fresh('landing-subjects-dropped')
    commitFile(dir, 'shared.txt', 'base\n', 'Start the shared notes file')
    const shas = branchOff(dir, 'feat', WORK)
    commitFile(dir, 'shared.txt', 'main side\n', 'Rewrite the shared notes file')
    sh(dir, ['cherry-pick', shas[0]!])
    landEdited(dir, shas[1]!, 'shared.txt', 'main side only\n')
    sh(dir, ['cherry-pick', shas[2]!])
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toMatchObject({ matched: 3, changesPresent: false })
  })

  test('the mailmap makes two addresses of one person one author', () => {
    const dir = fresh('landing-subjects-mailmap')
    const [sha] = branchOff(dir, 'feat', [WORK[0]!])
    writeFileSync(join(dir, 'parser.txt'), 'parse, edited\n')
    sh(dir, ['add', '-A'])
    sh(dir, [
      'commit',
      '-q',
      '--author',
      'Old Name <old@example.com>',
      '-m',
      sh(dir, ['log', '-1', '--format=%s', sha!]),
    ])
    const author = sh(dir, ['log', '-1', '--format=%an <%ae>', sha!])
    writeFileSync(join(dir, '.mailmap'), `${author} Old Name <old@example.com>\n`)
    sh(dir, ['add', '.mailmap'])
    sh(dir, ['commit', '-q', '-m', 'Add a mailmap for old addresses'])
    expect(branchRow(dir, 'feat').evidence.subjectsLanded).toMatchObject({ matched: 1, total: 1 })
  })

  test('a commit whose subject is not on main keeps the branch for review, and is named', () => {
    const dir = fresh('landing-subjects-partial')
    const shas = branchOff(dir, 'feat', [
      ...WORK.slice(0, 2),
      ['cli.txt', 'cli\n', 'Wire the parser into the CLI'],
    ])
    commitFile(dir, 'main.txt', 'main moved on\n', 'Move main along a little')
    landEdited(dir, shas[0]!, 'parser.txt', 'parse, edited\n')
    landEdited(dir, shas[1]!, 'shared.txt', 'edited\n')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toEqual({
      matched: 2,
      total: 3,
      unmatched: [expect.stringContaining('Wire the parser into the CLI')],
    })
    expect(item.notes.join(' ')).toMatch(/2 of 3 commit subjects .*Wire the parser into the CLI/)
  })

  test('a wip commit never counts as matched', () => {
    const dir = fresh('landing-subjects-wip')
    const [sha] = branchOff(dir, 'feat', [['a.txt', 'a\n', 'wip: the parser module, half done']])
    landEdited(dir, sha!, 'a.txt', 'a, edited\n')
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toMatchObject({ matched: 0, total: 1 })
  })

  test('the same subject by another author does not match', () => {
    const dir = fresh('landing-subjects-author')
    branchOff(dir, 'feat', [WORK[0]!])
    writeFileSync(join(dir, 'parser.txt'), 'parse, by someone else\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['commit', '-q', '--author', 'Other <other@example.com>', '-m', WORK[0]![2]])
    expect(branchRow(dir, 'feat').verdict).toBe('review')
  })

  test('one landed commit matches one commit of the branch, not two', () => {
    const dir = fresh('landing-subjects-twice')
    const shas = branchOff(dir, 'feat', [
      ['a.txt', 'a\n', 'Tune the retry delays again'],
      ['b.txt', 'b\n', 'Tune the retry delays again'],
    ])
    landEdited(dir, shas[0]!, 'a.txt', 'a, edited\n')
    const landing = assessLanding(onto(dir), 'feat', new Git(dir))
    expect(landing).toMatchObject({ check: null, subjects: { matched: 1, total: 2 } })
  })

  test('generic subjects never match', () => {
    for (const subject of [
      'wip',
      'WIP on the parser module',
      'fixup! Add the parser module',
      'squash! Add the parser module',
      'amend! Add the parser module',
      "Merge branch 'main' into feat",
      'Fix typo',
      'Fix #12 crash',
      'feat: a.txt',
    ]) {
      expect(genericSubject(subject), subject).toBe(true)
    }
    for (const subject of ['Add the parser module', 'Merge-sort the results by date']) {
      expect(genericSubject(subject), subject).toBe(false)
    }
  })

  test('a branch the patch checks settle is judged as before, without the subject check', () => {
    const dir = fresh('landing-subjects-patch')
    branchOff(dir, 'feat', WORK)
    commitFile(dir, 'main.txt', 'main moved on\n', 'Move main along a little')
    rebaseMerge(dir, 'feat')
    const item = branchRow(dir, 'feat')
    expect(item.evidence.landingCheck).toBe('per-commit')
    expect(item.why).toContain('patch-equivalent')
    expect(item.evidence.subjectsLanded).toBeUndefined()
  })

  test('a clean worktree on such a branch is delete with abandon-unmerged', () => {
    const dir = rebasedWithConflict('landing-subjects-wt')
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('delete')
    expect(item.action).toBe('remove')
    expect(item.why).toContain('subjects')
    expect(needsGrant(item)).toBe(true)
    expect(item.evidence.subjectsLanded).toMatchObject({ matched: 3, total: 3 })
  })

  test('a dirty worktree on such a branch is still held back', () => {
    const dir = rebasedWithConflict('landing-subjects-wt-dirty')
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    writeFileSync(join(wt, 'scratch.txt'), 'uncommitted\n')
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('review')
    expect(item.notes.join(' ')).toContain('subject')
  })

  test('clean skips these rows unless abandon-unmerged is allowed', () => {
    const dir = rebasedWithConflict('landing-subjects-clean')
    const wt = join(dir, 'wt', 'feat')
    sh(dir, ['worktree', 'add', '-q', wt, 'feat'])
    const p = plan(sweepTargets([dir], { cwd: dir }))
    const ids = ['branch:feat', `worktree:${wt}`]
    const refused = check(p, { select: ids }, { cwd: dir })
    for (const id of ids) {
      expect(refused.dropped.find((d) => d.row === id)).toMatchObject({ reason: 'not-allowed' })
    }
    const allowed = check(
      p,
      { select: ids, allow: ids.map((id) => ({ risk: 'abandon-unmerged' as const, row: id })) },
      { cwd: dir },
    )
    expect(allowed.dropped).toEqual([])
    for (const id of ids) expect(allowed.steps.some((st) => st.row === id)).toBe(true)
  })
})

describe('the content behind a full subject match', () => {
  /** What a path holds: a plain file's text, or any mode with its text or, for a submodule, its commit. */
  type Entry = string | { mode: string; text?: string | Buffer; commit?: string }
  type Files = Record<string, Entry>

  const exec = (text: string): Entry => ({ mode: '100755', text })
  /** A PNG header, whose 0x89 is not UTF-8, and `last`. */
  const image = (last: number): Entry => ({
    mode: '100644',
    text: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, last]),
  })
  const link = (text: string): Entry => ({ mode: '120000', text })
  const pointer = (digit: string): Entry => ({ mode: '160000', commit: digit.repeat(40) })

  /**
   * A commit whose whole tree is `files`, made without the working tree, so it
   * can hold a submodule pointer or a name no file system here would take. A
   * path is as `update-index --index-info` reads it: `"\\377"` in quotes is a byte.
   */
  function commitTree(
    dir: string,
    files: Files,
    opts: { parent: string; subject: string; date?: string },
  ): string {
    const index = join(dir, '.git', 'fixture-index')
    const blob = join(dir, '.git', 'fixture-blob')
    rmSync(index, { force: true })
    const at = new Git(dir, {
      env: {
        ...IDENTITY,
        ...(opts.date === undefined ? {} : { GIT_AUTHOR_DATE: opts.date }),
        GIT_INDEX_FILE: index,
      },
    })
    const run = (args: string[], input?: string): string => at.rawChecked(args, { input }).stdout
    const lines = Object.entries(files).map(([path, entry]) => {
      const {
        mode,
        text = '',
        commit,
      } = typeof entry === 'string' ? { mode: '100644', text: entry, commit: undefined } : entry
      if (commit === undefined) writeFileSync(blob, text)
      const sha = commit ?? run(['hash-object', '-w', '--no-filters', blob]).trim()
      return `${mode} ${sha} 0\t${path}\n`
    })
    run(['update-index', '--index-info'], lines.join(''))
    const tree = run(['write-tree']).trim()
    return run(['commit-tree', tree, '-p', opts.parent, '-m', opts.subject]).trim()
  }

  /**
   * `feat` takes `base` to `tip` in one commit, and `main` takes it to `landed`
   * in a copy of that commit. The copy also adds a file, so no patch check
   * can settle the branch.
   */
  function fixture(base: Files, tip: Files, landed: Files, landedDate?: string): string {
    const dir = fresh('landing-content')
    const root = commitTree(dir, base, { parent: 'HEAD', subject: 'Start the project files' })
    const subject = 'Change the project files'
    sh(dir, ['branch', 'feat', commitTree(dir, tip, { parent: root, subject })])
    const main = commitTree(
      dir,
      { ...landed, 'also-landed.txt': 'more\n' },
      { parent: root, subject, ...(landedDate === undefined ? {} : { date: landedDate }) },
    )
    sh(dir, ['update-ref', 'refs/heads/main', main])
    return dir
  }

  /** The branch is held back, though each of its commits matched. */
  function expectHeld(dir: string): void {
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toMatchObject({ changesPresent: false })
  }

  /** The branch is `delete`, and only with the grant. */
  function expectLanded(dir: string): void {
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(needsGrant(item)).toBe(true)
    expect(item.evidence.landing).toBeUndefined()
    expect(item.evidence.subjectsLanded).toMatchObject({ changesPresent: true })
  }

  const held: Array<[string, Files, Files, Files]> = [
    [
      'a submodule moved to another commit than on main',
      { sub: pointer('1') },
      { sub: pointer('2') },
      { sub: pointer('3') },
    ],
    [
      'a submodule move that .gitmodules tells git diff to ignore',
      {
        '.gitmodules': '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n',
        sub: pointer('1'),
        'a.txt': 'one\n',
      },
      {
        '.gitmodules': '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n',
        sub: pointer('2'),
        'a.txt': 'two\n',
      },
      {
        '.gitmodules': '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n',
        sub: pointer('1'),
        'a.txt': 'two\n',
      },
    ],
    [
      'a script made executable while main did that to another',
      { 'deploy.sh': 'deploy\n', 'build.sh': 'build\n' },
      { 'deploy.sh': exec('deploy\n'), 'build.sh': 'build\n' },
      { 'deploy.sh': 'deploy\n', 'build.sh': exec('build\n') },
    ],
    [
      'a new script that is not executable on main',
      { 'a.txt': 'a\n' },
      { 'a.txt': 'a\n', 'run.sh': exec('run\n') },
      { 'a.txt': 'a\n', 'run.sh': 'run\n' },
    ],
    [
      'a name that is not UTF-8',
      { 'a.txt': 'a\n' },
      { 'a.txt': 'a\n', '"caf\\351.txt"': 'branch\n' },
      { 'a.txt': 'a\n', '"caf\\351.txt"': 'main\n' },
    ],
    [
      'two lines swapped while main still has the old order',
      { 'a.txt': 'lock\nread\nend\n' },
      { 'a.txt': 'read\nlock\nend\n' },
      { 'a.txt': 'lock\nread\nend\nmain\n' },
    ],
    ['an image that differs', { i: image(1) }, { i: image(2) }, { i: image(3) }],
    [
      'a symlink to another target than on main',
      { l: link('one') },
      { l: link('two') },
      { l: link('three') },
    ],
    [
      'a file that main has since deleted',
      { 'a.txt': 'a\nb\n' },
      { 'a.txt': 'a\n' },
      { 'b.txt': 'b\n' },
    ],
    [
      'a file the branch deletes and main keeps',
      { 'a.txt': 'a\n', 'b.txt': 'b\n' },
      { 'b.txt': 'b\n' },
      { 'a.txt': 'a\nmore\n', 'b.txt': 'b\n' },
    ],
  ]
  test.each(held)('%s keeps the branch for review', (_name, base, tip, landed) => {
    expectHeld(fixture(base, tip, landed))
  })

  const present: Array<[string, Files, Files, Files]> = [
    [
      'a submodule moved to the same commit',
      { sub: pointer('1') },
      { sub: pointer('2') },
      { sub: pointer('2') },
    ],
    ['the same image', { i: image(1) }, { i: image(2) }, { i: image(2) }],
    ['the same symlink', { l: link('one') }, { l: link('two') }, { l: link('two') }],
    [
      'a script made executable on both, edited on main',
      { 'deploy.sh': 'deploy\n' },
      { 'deploy.sh': exec('deploy\n') },
      { 'deploy.sh': exec('deploy\nmain\n') },
    ],
    [
      'the same lines in the same new order',
      { 'a.txt': 'lock\nread\nend\n' },
      { 'a.txt': 'read\nlock\nend\n' },
      { 'a.txt': 'read\nlock\nend\n' },
    ],
    [
      'a file deleted on both',
      { 'a.txt': 'a\n', 'b.txt': 'b\n' },
      { 'b.txt': 'b\n' },
      { 'b.txt': 'b\nmain\n' },
    ],
    [
      'an added line among lines main added',
      { 'a.txt': 'one\n' },
      { 'a.txt': 'one\nbranch\n' },
      { 'a.txt': 'zero\none\nmain\nbranch\n' },
    ],
    [
      'an unchanged file whose name is not UTF-8',
      { 'a.txt': 'one\n', '"caf\\351.txt"': 'x\n' },
      { 'a.txt': 'two\n', '"caf\\351.txt"': 'x\n' },
      { 'a.txt': 'two\n', '"caf\\351.txt"': 'x\n' },
    ],
  ]
  test.each(present)('%s counts as present', (_name, base, tip, landed) => {
    expectLanded(fixture(base, tip, landed))
  })

  test('the same line added elsewhere by a commit of another date does not match', () => {
    const base = { 't.py': 'def test_a():\n  a\ndef test_b():\n  b\n' }
    const tip = { 't.py': 'def test_a():\n  a\n@skip\ndef test_b():\n  b\n' }
    const landed = { 't.py': '@skip\ndef test_a():\n  a\ndef test_b():\n  b\n' }
    const item = branchRow(fixture(base, tip, landed, '2021-05-06T07:08:09+0000'), 'feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toMatchObject({ matched: 0, total: 1 })
  })

  test('a branch whose commits cancel out never counts', () => {
    const dir = fresh('landing-content-empty')
    const base = { 'a.txt': 'a\n' }
    let tip = commitTree(dir, base, { parent: 'HEAD', subject: 'Start the project files' })
    let main = tip
    for (const [subject, files] of [
      ['Try the new project layout', { ...base, 'b.txt': 'b\n' }],
      ['Go back to the old layout', base],
    ] as Array<[string, Files]>) {
      tip = commitTree(dir, files, { parent: tip, subject })
      main = commitTree(dir, { ...files, [`${subject}.txt`]: 'm\n' }, { parent: main, subject })
    }
    sh(dir, ['branch', 'feat', tip])
    sh(dir, ['update-ref', 'refs/heads/main', main])
    expectHeld(dir)
  })

  /**
   * `feat` and `main` with the commits `steps` names: each leaves the files
   * given first on `feat`, and those given second on `main`.
   */
  function branchOf(base: Files, steps: Array<[Files, Files]>): string {
    const dir = fresh('landing-content-steps')
    let tip = commitTree(dir, base, { parent: 'HEAD', subject: 'Start the project files' })
    let main = tip
    for (const [i, [own, landed]] of steps.entries()) {
      const subject = `Change the project files, part ${i + 1}`
      tip = commitTree(dir, own, { parent: tip, subject })
      main = commitTree(dir, { ...landed, 'also-landed.txt': `${i}\n` }, { parent: main, subject })
    }
    sh(dir, ['branch', 'feat', tip])
    sh(dir, ['update-ref', 'refs/heads/main', main])
    return dir
  }

  const conf = (retries: number, mode: string, rest = ''): Files => ({
    conf: `retries = ${retries}\nmode = ${mode}\n`,
    ...(rest === '' ? {} : { other: rest }),
  })

  test.each<[string, Files, Array<[Files, Files]>]>([
    [
      'a line',
      conf(1, 'a'),
      [
        [conf(5, 'b'), conf(5, 'b')],
        // Amended after it landed, to put `retries = 1` back.
        [conf(1, 'b', 'o\n'), conf(5, 'b', 'o\n')],
      ],
    ],
    [
      'a whole file',
      conf(1, 'a'),
      [
        [conf(5, 'b'), conf(5, 'b')],
        [conf(1, 'a', 'o\n'), conf(5, 'b', 'o\n')],
      ],
    ],
    [
      'a mode',
      { 'run.sh': 'run\n' },
      [
        [{ 'run.sh': exec('run\n') }, { 'run.sh': exec('run\n') }],
        [
          { 'run.sh': 'run\n', other: 'o\n' },
          { 'run.sh': exec('run\n'), other: 'o\n' },
        ],
      ],
    ],
  ])('an amend that puts %s back, and never landed, keeps the branch', (_name, base, steps) => {
    expectHeld(branchOf(base, steps))
  })

  test('a line one commit added and the next rewrote counts when both landed', () => {
    const [a, b] = [{ f: 'one\ntwo\n' }, { f: 'one\nthree\n' }]
    expectLanded(
      branchOf({ f: 'one\n' }, [
        [a, { f: 'main\none\ntwo\n' }],
        [b, { f: 'main\none\nthree\n' }],
      ]),
    )
  })

  test('a line main has only in another block is not the one the branch added', () => {
    const blocks = (b: string, c: string): Files => ({
      conf: `a:\n  enabled: true\nb:\n${b}  size: 1\nc:\n${c}  size: 2\n`,
    })
    const on = '  enabled: true\n'
    expectHeld(fixture(blocks('', ''), blocks(on, ''), blocks('', on)))
    // In its own block it counts, also beside one main added to another.
    expectLanded(fixture(blocks('', ''), blocks(on, ''), blocks(on, on)))
  })

  const text = (...lines: string[]): Files => ({ f: `${lines.join('\n')}\n` })

  const movedLines: Array<[string, Files, Files, Files]> = [
    [
      'a line moved while another is added',
      text('check', 'load', 'delete', 'done'),
      text('load', 'delete', 'check', 'done', 'log'),
      text('check', 'load', 'delete', 'done', 'log'),
    ],
    [
      'a move of a line that main has once more',
      text('a', 'on', 'b', 'c'),
      text('a', 'b', 'on', 'c', 'log'),
      text('a', 'on', 'b', 'c', 'log', 'on'),
    ],
    [
      'two values swapped between blocks while a line is added',
      text('staging', 'debug: true', 'production', 'debug: false'),
      text('staging', 'debug: false', 'production', 'debug: true', 'end'),
      text('staging', 'debug: true', 'production', 'debug: false', 'end'),
    ],
    [
      'a repeated line removed from another block',
      text('alpha', 'verify', 'port 1', 'beta', 'verify', 'port 2'),
      text('alpha', 'verify', 'port 1', 'beta', 'port 2'),
      text('alpha', 'port 1', 'beta', 'verify', 'port 2'),
    ],
    [
      'a repeated line removed from other blocks, more often',
      text('alpha', 'verify', 'beta', 'verify', 'gamma', 'verify'),
      text('alpha', 'verify', 'beta', 'gamma', 'verify'),
      text('alpha', 'beta', 'verify', 'gamma'),
    ],
    [
      'a line added at another place',
      text('alpha', 'port 1', 'beta', 'port 2'),
      text('alpha', 'verify', 'port 1', 'beta', 'port 2'),
      text('alpha', 'port 1', 'beta', 'verify', 'port 2'),
    ],
  ]
  test.each(movedLines)('%s keeps the branch for review', (_name, base, tip, landed) => {
    expectHeld(fixture(base, tip, landed))
  })

  test('a move that main has since undone keeps the branch for review', () => {
    const moved = text('load', 'check', 'done', 'log')
    const dir = fixture(text('check', 'load', 'done'), moved, moved)
    expectLanded(dir)
    const undone = commitTree(dir, text('check', 'load', 'done', 'log'), {
      parent: 'main',
      subject: 'Check before the load again',
    })
    sh(dir, ['update-ref', 'refs/heads/main', undone])
    expectHeld(dir)
  })

  // Landed work that the check cannot tell from unlanded work: the README lists these.
  const inDoubt: Array<[string, Files, Files, Files]> = [
    [
      'a removed brace of which main has fewer',
      text('a {', '}', 'b {', '}', 'c {', '}'),
      text('a {', '}', 'c {', '}'),
      text('a {', '}'),
    ],
    [
      'a line added to a file whose other lines main reordered',
      text('import a', 'import b', 'start'),
      text('import a', 'import b', 'start', 'stop'),
      text('import b', 'import a', 'start', 'stop'),
    ],
  ]
  test.each(inDoubt)('%s is left for a person', (_name, base, tip, landed) => {
    expectHeld(fixture(base, tip, landed))
  })

  test('a line moved the same way on main counts, beside a line main added', () => {
    expectLanded(
      fixture(
        text('check', 'load', 'done'),
        text('load', 'check', 'done', 'log'),
        text('main', 'load', 'check', 'done', 'log'),
      ),
    )
  })

  test('a branch of more commits than are compared is left for a person', () => {
    const steps = Array.from({ length: 51 }, (_, i): [Files, Files] => [
      { f: `${i}\n` },
      { f: `main\n${i}\n` },
    ])
    expectLanded(branchOf({ f: 'one\n' }, steps.slice(0, 50)))
    expectHeld(branchOf({ f: 'one\n' }, steps))
  })

  test('a line amended in keeps the branch for review though main has the same text elsewhere', () => {
    const base = { conf: 'A:\nB:\nC:\n', other: 'x\n' }
    const own = { conf: 'A:\nB:\n  on\nC:\n', other: 'y\n' }
    const dir = branchOf(base, [[own, { ...base, other: 'y\n' }]])
    const elsewhere = { conf: 'A:\nB:\nC:\n  on\n', other: 'y\n', 'also-landed.txt': '0\n' }
    const moved = commitTree(dir, elsewhere, { parent: 'main', subject: 'Turn on section C' })
    sh(dir, ['update-ref', 'refs/heads/main', moved])
    expectHeld(dir)
  })

  test('a removed line keeps the branch for review though main removed the same text elsewhere', () => {
    const base = { conf: 'A:\n  on\nB:\n  on\n', other: 'x\n' }
    const own = { conf: 'A:\n  on\nB:\n', other: 'y\n' }
    const dir = branchOf(base, [[own, { ...base, other: 'y\n' }]])
    const elsewhere = { conf: 'A:\nB:\n  on\n', other: 'y\n', 'also-landed.txt': '0\n' }
    const moved = commitTree(dir, elsewhere, { parent: 'main', subject: 'Turn off section A' })
    sh(dir, ['update-ref', 'refs/heads/main', moved])
    expectHeld(dir)
  })

  test('work landed and then reverted keeps the branch for review', () => {
    const dir = fixture({ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }, { 'a.txt': 'two\n' })
    expectLanded(dir)
    const reverted = commitTree(
      dir,
      { 'a.txt': 'one\n' },
      { parent: 'main', subject: 'Revert "Change the project files"' },
    )
    sh(dir, ['update-ref', 'refs/heads/main', reverted])
    expectHeld(dir)
  })

  test('a file whose content is missing from the object store on both sides is not present', () => {
    const dir = fixture({ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }, { 'a.txt': 'two\nmain\n' })
    expectLanded(dir)
    for (const ref of ['main', 'feat']) {
      const sha = sh(dir, ['rev-parse', `${ref}:a.txt`])
      rmSync(join(dir, '.git', 'objects', sha.slice(0, 2), sha.slice(2)))
    }
    expectHeld(dir)
  })

  test('a tree that cannot be read, or reads as nothing, keeps the branch for review', () => {
    const dir = fixture({ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }, { 'a.txt': 'two\n' })
    for (const answer of [failure(), printed('')]) {
      for (const verb of ['ls-tree', 'diff']) {
        // An empty `diff` alone is a real answer: the trees still name the change.
        if (verb === 'diff' && answer.exitCode === 0) continue
        const git = interposedRunner((argv) => (is(argv, verb) ? answer : undefined))
        const item = branchRow(dir, 'feat', { git })
        expect(item.verdict, verb).toBe('review')
        expect(item.evidence.subjectsLanded?.changesPresent, verb).not.toBe(true)
      }
    }
  })

  test('a host that passes its own git runner gets the same answer', () => {
    const dir = fixture({ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }, { 'a.txt': 'two\nmain\n' })
    const git = interposedRunner(() => undefined)
    expect(branchRow(dir, 'feat', { git }).verdict).toBe('delete')
    const broken = interposedRunner((argv) => (is(argv, 'cat-file') ? failure() : undefined))
    expect(branchRow(dir, 'feat', { git: broken }).verdict).toBe('review')
  })

  test('the number of git calls does not grow with the files changed', () => {
    const calls = [2, 40].map((count) => {
      const files = (text: string): Files =>
        Object.fromEntries(
          Array.from({ length: count }, (_, i) => [`${i}.txt`, `${i}\n${text}`] as const),
        )
      const dir = fixture(files('one\n'), files('two\n'), files('two\nmain\n'))
      const repo = onto(dir)
      let ran = 0
      const text = spawnRunner('git', { absolutePathOnly: true })
      const bytes = spawnRunnerBytes('git', { absolutePathOnly: true })
      const git = new Git(dir, {
        env: { ...IDENTITY },
        runner: { run: (argv, opts) => (ran++, text.run(argv, opts)) },
        bytesRunner: { run: (argv, opts) => (ran++, bytes.run(argv, opts)) },
      })
      expect(assessLanding(repo, 'feat', git)).toMatchObject({ subjects: { changesPresent: true } })
      return ran
    })
    expect(calls[1]).toBe(calls[0])
  })

  test('a remote branch records the counts and compares no files', () => {
    const dir = fixture({ 'a.txt': 'one\n' }, { 'a.txt': 'two\n' }, { 'a.txt': 'two\n' })
    sh(dir, ['remote', 'add', 'origin', dir])
    sh(dir, ['fetch', '-q', 'origin'])
    sh(dir, ['remote', 'set-head', 'origin', 'main'])
    const item = row(sweep(dir, { ...withRemote, offline: true }).rows, 'remote', 'origin/feat')
    expect(item.verdict).toBe('review')
    expect(item.evidence.subjectsLanded).toEqual({ matched: 1, total: 1, unmatched: [] })
  })
})

describe('real rebases and cherry-picks keep the author date', () => {
  /** `feat` with two commits, each written at its own time, and a main that conflicts with the first. */
  function conflicting(prefix: string): string {
    const dir = fresh(prefix)
    commitFile(dir, 'shared.txt', 'base\n', 'Start the shared notes file')
    sh(dir, ['checkout', '-q', '-b', 'feat'])
    for (const [i, [file, text, subject]] of [
      ['shared.txt', 'branch side\n', 'Teach the parser about comments'],
      ['docs.txt', 'docs\n', 'Document the parser options'],
    ].entries()) {
      writeFileSync(join(dir, file!), text!)
      const date = `2021-0${i + 1}-02T03:04:05+0100`
      const at = new Git(dir, { env: { ...IDENTITY, GIT_AUTHOR_DATE: date } })
      at.rawChecked(['add', '-A'])
      at.rawChecked(['commit', '-q', '-m', subject!])
    }
    sh(dir, ['checkout', '-q', 'main'])
    commitFile(dir, 'shared.txt', 'main side\n', 'Rewrite the shared notes file')
    return dir
  }

  function expectDeleteWithGrant(dir: string): void {
    const item = branchRow(dir, 'feat')
    expect(item.verdict).toBe('delete')
    expect(item.why).toContain('author date')
    expect(needsGrant(item)).toBe(true)
    expect(item.evidence.landing).toBeUndefined()
    expect(item.evidence.subjectsLanded).toMatchObject({ matched: 2, changesPresent: true })
  }

  test('a rebase with a conflict resolved is delete with abandon-unmerged', () => {
    const dir = conflicting('landing-real-rebase')
    sh(dir, ['checkout', '-q', '-b', 'copy', 'feat'])
    expect(git(['rebase', 'main'], dir)).toBe('')
    writeFileSync(join(dir, 'shared.txt'), 'main side\nbranch side\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['-c', 'core.editor=true', 'rebase', '--continue'])
    sh(dir, ['checkout', '-q', 'main'])
    sh(dir, ['merge', '-q', '--ff-only', 'copy'])
    sh(dir, ['branch', '-q', '-D', 'copy'])
    expectDeleteWithGrant(dir)

    // The same commits in a worktree with no branch.
    const wt = join(dir, 'wt', 'detached')
    sh(dir, ['worktree', 'add', '-q', '--detach', wt, 'feat'])
    const young = row(sweep(dir).rows, 'worktree', wt)
    expect(young.verdict).toBe('review')
    expect(needsGrant(young)).toBe(true)
    expect(young.notes.join('\n')).toContain(
      'Detached with every commit matched by subject on main, but its HEAD moved 0 days ago',
    )
    settleHead(wt)
    const item = row(sweep(dir).rows, 'worktree', wt)
    expect(item.verdict).toBe('delete')
    expect(item.why).toMatch(/author date.*, and HEAD has not moved for \d+ days$/)
    expect(needsGrant(item)).toBe(true)
    // What only its git dir holds comes before the match.
    git(['cherry-pick', 'HEAD~1'], wt)
    settleHead(wt)
    const busy = row(sweep(dir).rows, 'worktree', wt)
    expect(busy.verdict).toBe('review')
    expect(busy.evidence.operations).toEqual(['cherry-pick'])
  })

  test('a cherry-pick edited afterwards is delete with abandon-unmerged', () => {
    const dir = conflicting('landing-real-pick')
    expect(git(['cherry-pick', 'feat~1'], dir)).toBe('')
    writeFileSync(join(dir, 'shared.txt'), 'main side\nbranch side\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['-c', 'core.editor=true', 'cherry-pick', '--continue'])
    sh(dir, ['cherry-pick', 'feat'])
    writeFileSync(join(dir, 'docs.txt'), 'docs\nand a line more\n')
    sh(dir, ['add', '-A'])
    sh(dir, ['commit', '-q', '--amend', '--no-edit'])
    expectDeleteWithGrant(dir)
  })
})
