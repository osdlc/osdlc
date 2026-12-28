/**
 * `archive`: unlanded work is pushed to the remote before `run` deletes it.
 *
 * Fixture: a worker with a bare `origin`, `main` pushed with one tracked file,
 * a clean worktree `wt-a` on `wt-branch` at main, and `unmerged`, a branch with
 * one commit main lacks.
 */

import { afterEach, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { interposedRunner, sh } from './helpers.ts'
import type { Approval } from '../src/approval.ts'
import { check, run, type RunOptions } from '../src/clean.ts'
import { coverageOf, leftOutReason, mayContribute, pushArchive } from '../src/archive.ts'
import { plan, type Plan } from '../src/plan.ts'
import type { Receipt } from '../src/receipt.ts'
import { sweep } from '../src/sweep.ts'
import { RepoCleanerError, type Row } from '../src/types.ts'
import { Git } from '@osdlc/typed-git'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

interface Fixture {
  root: string
  bare: string
  worktree: string
  parent: string
}

function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  writeFileSync(join(root, 'tracked.txt'), 'one\n')
  sh(root, ['add', 'tracked.txt'])
  sh(root, ['commit', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  sh(root, ['checkout', '-q', '-b', 'unmerged'])
  sh(root, ['commit', '--allow-empty', '-m', 'wip: unmerged'])
  sh(root, ['checkout', '-q', 'main'])
  const worktree = join(pair.parent, 'wt-a')
  sh(root, ['worktree', 'add', '-q', '-b', 'wt-branch', worktree, 'main'])
  return { root, bare: pair.bare.dir, worktree: realpathSync(worktree), parent: pair.parent }
}

const wt = (path: string) => `worktree:${path}` as const

function makePlan(root: string): Plan {
  return plan(sweep([root], { remotes: [''], offline: true, provider: 'none', cwd: root }))
}

const NOW = () => new Date('2026-11-19T10:00:00Z')

function apply(
  fx: Fixture,
  p: Plan,
  approval: Approval,
  opts: RunOptions = {},
): { receipt: Receipt; steps: string[] } {
  const archive = {}
  const preview = check(p, approval, { cwd: fx.root, archive })
  const receipt = run(preview, { cwd: fx.root, now: NOW, ...opts })
  return { receipt, steps: preview.steps.map((s) => s.action) }
}

const archiveBranches = (fx: Fixture): string[] =>
  sh(fx.bare, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/archive'])
    .split('\n')
    .filter(Boolean)

function dirty(fx: Fixture): void {
  writeFileSync(join(fx.worktree, 'tracked.txt'), 'one\nchanged\n')
  writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
}

describe('archive before delete', () => {
  test('a dirty worktree is snapshotted, pushed and then removed', () => {
    const fx = buildFixture()
    dirty(fx)
    const p = makePlan(fx.root)
    const row = wt(fx.worktree)
    const approval = { select: [row], allow: ['discard-archived' as const] }

    // Without the archive risk the row stays: it needs discard-archived.
    const refused = check(p, { select: [row] }, { cwd: fx.root, archive: {} })
    expect(refused.dropped).toMatchObject([
      { reason: 'not-allowed', detail: 'needs discard-archived' },
    ])

    const statusBefore = sh(fx.worktree, ['status', '--porcelain'])
    const indexBefore = sh(fx.worktree, ['ls-files', '-s'])
    const seen: string[] = []
    const { receipt, steps } = apply(fx, p, approval, {
      onStep: (_i, _n, step) => {
        if (step.action !== 'remove-worktree') return
        // Until its own remove step, the worktree's index and files are as they were.
        seen.push(sh(fx.worktree, ['status', '--porcelain']), sh(fx.worktree, ['ls-files', '-s']))
      },
    })
    expect(steps).toEqual(['archive', 'remove-worktree'])
    expect(receipt.status).toBe('complete')
    expect(seen).toEqual([statusBefore, indexBefore])
    expect(existsSync(fx.worktree)).toBe(false)

    const step = receipt.steps[0]!
    expect(step.archive?.ref).toBe(
      'refs/heads/archive/' + `${fx.root.split('/').pop()}-local-2026-11-19`,
    )
    const branch = step.archive!.ref
    expect(sh(fx.bare, ['rev-parse', branch])).toBe(step.archive!.sha)
    // The archive commit's tree is the remote default branch's.
    expect(sh(fx.bare, ['rev-parse', `${branch}^{tree}`])).toBe(
      sh(fx.bare, ['rev-parse', 'main^{tree}']),
    )
    expect(sh(fx.bare, ['rev-parse', `${branch}^1`])).toBe(sh(fx.bare, ['rev-parse', 'main']))
    // Its second parent holds both files.
    expect(step.archive!.parents.map((x) => [x.parent, x.rows])).toEqual([[2, [row]]])
    expect(sh(fx.bare, ['show', `${branch}^2:tracked.txt`])).toBe('one\nchanged')
    expect(sh(fx.bare, ['show', `${branch}^2:new.txt`])).toBe('new')
    expect(sh(fx.bare, ['log', '-1', '--format=%B', branch])).toContain(
      `parent 2: ${step.archive!.parents[0]!.sha}`,
    )
  })

  test('a staged change its file no longer shows is refused beside another change too', () => {
    const fx = buildFixture()
    // Staged, then put back in the file: only the index has it.
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'staged only\n')
    sh(fx.worktree, ['add', 'tracked.txt'])
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'one\n')
    writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
    const p = makePlan(fx.root)
    const row = wt(fx.worktree)

    const { receipt } = apply(fx, p, { select: [row], allow: ['discard-archived'] })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]).toMatchObject({ action: 'archive', result: 'failed' })
    expect(receipt.steps[0]!.error).toContain('staged changes the files no longer show')
    expect(existsSync(fx.worktree)).toBe(true)
    expect(archiveBranches(fx)).toEqual([])

    // Allowed to lose it by name, the rest is archived and the worktree goes.
    const { receipt: allowed } = apply(fx, p, {
      select: [row],
      allow: ['discard-archived', 'discard-changes'],
    })
    expect(allowed.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
  })

  test('a staged change whose file was then deleted is refused', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'staged only\n')
    sh(fx.worktree, ['add', 'tracked.txt'])
    rmSync(join(fx.worktree, 'tracked.txt'))
    const p = makePlan(fx.root)
    const { receipt } = apply(fx, p, { select: [wt(fx.worktree)], allow: ['discard-archived'] })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.error).toContain('staged changes the files no longer show')
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a staged file an ignore rule matches is refused beside another change', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, '.gitignore'), '*.log\n')
    writeFileSync(join(fx.worktree, 'kept.log'), 'only here\n')
    sh(fx.worktree, ['add', '-f', 'kept.log'])
    const stage = (): Receipt =>
      apply(fx, makePlan(fx.root), { select: [wt(fx.worktree)], allow: ['discard-archived'] })
        .receipt
    expect(stage().steps[0]!.error).toContain('or an ignore rule matches')
    // Renamed to an ignored name: the snapshot would hold only the deletion.
    sh(fx.worktree, ['rm', '-q', '--cached', 'kept.log'])
    sh(fx.worktree, ['mv', 'tracked.txt', 'tracked.log'])
    expect(stage().steps[0]!.error).toContain('or an ignore rule matches')
    expect(existsSync(fx.worktree)).toBe(true)
    // The same with `git add -N`, which stages only the name.
    sh(fx.worktree, ['reset', '-q', '--hard'])
    writeFileSync(join(fx.worktree, '.gitignore'), '*.log\n')
    writeFileSync(join(fx.worktree, 'kept.log'), 'only here\n')
    sh(fx.worktree, ['add', '-N', '-f', 'kept.log'])
    expect(stage().steps[0]!.error).toContain('or an ignore rule matches')
    // And moved to an ignored name with it.
    sh(fx.worktree, ['rm', '-q', '--cached', 'kept.log'])
    renameSync(join(fx.worktree, 'tracked.txt'), join(fx.worktree, 'tracked.log'))
    sh(fx.worktree, ['add', '-N', '-f', 'tracked.log'])
    expect(sh(fx.worktree, ['status', '--porcelain'])).toContain('R tracked.txt -> tracked.log')
    expect(stage().steps[0]!.error).toContain('or an ignore rule matches')
    sh(fx.worktree, ['reset', '-q', '--hard'])
    // A staged deletion is held, also of a file that is still there.
    sh(fx.worktree, ['rm', '-q', '--cached', 'tracked.txt'])
    writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
    const row = wt(fx.worktree)
    expect(
      pushArchive(
        new Git(fx.root),
        'origin',
        'origin/main',
        [
          {
            id: row,
            row: sweep([fx.root], { cwd: fx.root }).repos[0]!.rows.find((r) => r.id === row)!,
            discardAllowed: false,
          },
        ],
        {},
        NOW(),
      ).record?.parents,
    ).toHaveLength(1)
    sh(fx.worktree, ['reset', '-q', '--hard'])
    sh(fx.worktree, ['rm', '-q', 'tracked.txt'])
    expect(stage().status).toBe('complete')
  })

  test('a repository in the place of a tracked file blocks, and is not archived as a reference', () => {
    const fx = buildFixture()
    const inner = join(fx.worktree, 'tracked.txt')
    rmSync(inner)
    sh(fx.root, ['init', '-q', inner])
    sh(inner, ['commit', '-q', '--allow-empty', '-m', 'only here'])
    expect(sh(fx.worktree, ['status', '--porcelain'])).toContain('T tracked.txt')
    const row = wt(fx.worktree)
    const preview = check(
      makePlan(fx.root),
      { pick: [row], allow: ['discard-archived', 'discard-changes'] },
      { cwd: fx.root, archive: {} },
    )
    expect(preview.steps).toEqual([])
    expect(preview.dropped.find((d) => d.row === row)).toMatchObject({
      reason: 'blocked',
      detail: 'blocked: nested-repository',
    })
  })

  test('a worktree whose HEAD names no commit is not archived, so its risks stay', () => {
    const fx = buildFixture()
    const row = wt(fx.worktree)
    sh(fx.worktree, ['commit', '-q', '--allow-empty', '-m', 'wip'])
    writeFileSync(join(fx.worktree, 'new.txt'), 'new\n')
    // A branch with no commit yet, and one deleted under the worktree.
    for (const args of [
      ['symbolic-ref', 'HEAD', 'refs/heads/fresh'],
      ['update-ref', '-d', 'refs/heads/wt-branch'],
    ]) {
      if (args[0] === 'update-ref')
        sh(fx.worktree, ['symbolic-ref', 'HEAD', 'refs/heads/wt-branch'])
      sh(args[0] === 'update-ref' ? fx.root : fx.worktree, args)
      const p = makePlan(fx.root)
      const preview = check(
        p,
        { select: [row], allow: ['discard-archived'] },
        { cwd: fx.root, archive: {} },
      )
      expect(preview.steps).toEqual([])
      expect(preview.dropped).toMatchObject([
        { reason: 'not-allowed', detail: 'needs abandon-unmerged, discard-changes' },
      ])
    }
    // Both allowed by name, it goes, with nothing to archive.
    const { receipt } = apply(fx, makePlan(fx.root), {
      select: [row],
      allow: ['abandon-unmerged', 'discard-changes'],
    })
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
    expect(archiveBranches(fx)).toEqual([])
  })

  test('a worktree whose HEAD is lost after the check stops the archive', () => {
    const fx = buildFixture()
    sh(fx.worktree, ['commit', '-q', '--allow-empty', '-m', 'wip'])
    const p = makePlan(fx.root)
    const row = p.repos[0]!.rows.find((r) => r.id === wt(fx.worktree))!
    expect(row.risks).toEqual(['abandon-unmerged'])
    const swept = sweep([fx.root], { cwd: fx.root })
    const live = swept.repos[0]!.rows.find((r) => r.id === row.id)!
    sh(fx.root, ['update-ref', '-d', 'refs/heads/wt-branch'])
    expect(() =>
      pushArchive(
        new Git(fx.root),
        'origin',
        'origin/main',
        [{ id: live.id, row: live, discardAllowed: false }],
        {},
        NOW(),
      ),
    ).toThrow('no longer names a commit')
    expect(archiveBranches(fx)).toEqual([])
  })

  test('a repository whose folder name starts with a dot gets a valid archive branch', () => {
    const fx = buildFixture()
    const root = join(fx.parent, '.dotfiles..old')
    sh(fx.parent, ['clone', '-q', fx.bare, root])
    sh(root, ['checkout', '-q', '-b', 'unmerged'])
    sh(root, ['commit', '--allow-empty', '-m', 'wip: unmerged'])
    sh(root, ['checkout', '-q', 'main'])

    const at = { ...fx, root: realpathSync(root) }
    const { receipt } = apply(at, makePlan(at.root), {
      select: ['branch:unmerged'],
      allow: ['discard-archived'],
    })
    expect(receipt.steps.map((s) => s.error)).toEqual([null, null])
    expect(archiveBranches(fx)).toEqual(['archive/dotfiles.old-local-2026-11-19'])
  })

  test('a secret-shaped file is left out, so the row needs discard-changes as well', () => {
    const fx = buildFixture()
    dirty(fx)
    writeFileSync(join(fx.worktree, '.env.local'), 'TOKEN=1\n')
    const p = makePlan(fx.root)
    const row = wt(fx.worktree)

    const only = check(
      p,
      { select: [row], allow: ['discard-archived'] },
      { cwd: fx.root, archive: {} },
    )
    expect(only.dropped).toMatchObject([{ reason: 'not-allowed', detail: 'needs discard-changes' }])
    expect(only.steps).toEqual([])

    const { receipt } = apply(fx, p, { select: [row], allow: ['discard-changes'] })
    expect(receipt.status).toBe('complete')
    const archive = receipt.steps[0]!.archive!
    expect(archive.parents[0]!.leftOut).toEqual([{ path: '.env.local', reason: 'secret' }])
    expect(sh(fx.bare, ['ls-tree', '-r', '--name-only', `${archive.ref}^2`]).split('\n')).toEqual([
      'new.txt',
      'tracked.txt',
    ])
    expect(sh(fx.bare, ['log', '-1', '--format=%B', archive.ref])).toContain(
      'left out (secret): .env.local',
    )
  })

  test('a change made after the archive stops the remove', () => {
    const fx = buildFixture()
    dirty(fx)
    const { receipt } = apply(
      fx,
      makePlan(fx.root),
      { select: [wt(fx.worktree)], allow: ['discard-archived'] },
      {
        onStepDone: (_i, _n, step) => {
          if (step.action === 'archive') writeFileSync(join(fx.worktree, 'late.txt'), 'late\n')
        },
      },
    )
    expect(receipt.status).toBe('failed')
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['archive', 'ok'],
      ['remove-worktree', 'failed'],
    ])
    expect(receipt.steps[1]!.error).toContain('changed since it was archived')
    expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
  })

  test.each(['late.txt', '.env.late'])(
    'a file saved while the size is measured stops the remove (%s)',
    (name) => {
      const fx = buildFixture()
      dirty(fx)
      const late = join(fx.worktree, name)
      const { receipt } = apply(
        fx,
        makePlan(fx.root),
        { select: [wt(fx.worktree)], allow: ['discard-archived'] },
        {
          du: {
            run: (argv) => {
              writeFileSync(late, 'late\n')
              return { exitCode: 0, stdout: `4\t${argv.at(-1)!}\n`, stderr: '' }
            },
          },
        },
      )
      expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
        ['archive', 'ok'],
        ['remove-worktree', 'failed'],
      ])
      expect(receipt.steps[1]!.error).toContain('changed since it was archived')
      expect(readFileSync(late, 'utf-8')).toBe('late\n')
    },
  )

  test('a file saved while the other checks run stops the remove', () => {
    const fx = buildFixture()
    dirty(fx)
    const late = join(fx.worktree, 'late.txt')
    let archived = false
    const { receipt } = apply(
      fx,
      makePlan(fx.root),
      { select: [wt(fx.worktree)], allow: ['discard-archived'] },
      {
        onStepDone: () => (archived = true),
        git: interposedRunner((argv) => {
          // Asked when the files and the submodules have been looked at.
          if (archived && argv.includes('symbolic-ref')) writeFileSync(late, 'late\n')
          return undefined
        }),
      },
    )
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['archive', 'ok'],
      ['remove-worktree', 'failed'],
    ])
    expect(receipt.steps[1]!.error).toContain('changed since it was archived')
    expect(existsSync(late)).toBe(true)
  })

  test.each(['undone in the file', 'deleted', 'ignored'])(
    'a change staged after the archive and then %s stops the remove',
    (how) => {
      const fx = buildFixture()
      dirty(fx)
      if (how === 'ignored') {
        writeFileSync(join(fx.root, '.git', 'info', 'exclude'), 'late.txt\n')
      }
      const file = join(fx.worktree, how === 'undone in the file' ? 'tracked.txt' : 'late.txt')
      const { receipt } = apply(
        fx,
        makePlan(fx.root),
        { select: [wt(fx.worktree)], allow: ['discard-archived'] },
        {
          onStepDone: (_i, _n, step) => {
            if (step.action !== 'archive') return
            const was = existsSync(file) ? readFileSync(file) : null
            writeFileSync(file, 'late\n')
            sh(fx.worktree, ['add', '-f', file])
            if (was !== null) writeFileSync(file, was)
            else if (how === 'deleted') rmSync(file)
          },
        },
      )
      expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
        ['archive', 'ok'],
        ['remove-worktree', 'failed'],
      ])
      expect(receipt.steps[1]!.error).toContain('changed since it was archived')
    },
  )

  test('a left-out file that is gone since the archive does not stop the remove', () => {
    const fx = buildFixture()
    dirty(fx)
    const left = join(fx.worktree, '.env.local')
    writeFileSync(left, 'TOKEN=1\n')
    const { receipt } = apply(
      fx,
      makePlan(fx.root),
      { select: [wt(fx.worktree)], allow: ['discard-changes'] },
      {
        onStepDone: (_i, _n, step) => {
          if (step.action === 'archive') rmSync(left)
        },
      },
    )
    expect(receipt.status).toBe('complete')
  })

  test('a change made after an archive that had nothing to hold stops the remove', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, '.env.local'), 'TOKEN=1\n')
    const { receipt } = apply(
      fx,
      makePlan(fx.root),
      { select: [wt(fx.worktree)], allow: ['discard-changes'] },
      {
        onStepDone: (_i, _n, step) => {
          if (step.action === 'archive') writeFileSync(join(fx.worktree, 'late.txt'), 'late\n')
        },
      },
    )
    expect(receipt.steps.map((s) => [s.action, s.result, s.verification ?? null])).toEqual([
      ['archive', 'ok', 'nothing to archive'],
      ['remove-worktree', 'failed', null],
    ])
    expect(receipt.steps[1]!.error).toContain('changed since it was archived')
    expect(existsSync(join(fx.worktree, 'late.txt'))).toBe(true)
  })

  test('a staged change its working file no longer shows is not held, so it needs discard-changes', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'staged\n')
    sh(fx.worktree, ['add', 'tracked.txt'])
    writeFileSync(join(fx.worktree, 'tracked.txt'), 'one\n')
    const p = makePlan(fx.root)
    const row = wt(fx.worktree)
    const { receipt } = apply(fx, p, { select: [row], allow: ['discard-archived'] })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]).toMatchObject({ action: 'archive', result: 'failed' })
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('an unlanded branch is archived, then deleted', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    const tip = sh(fx.root, ['rev-parse', 'unmerged'])
    const { receipt, steps } = apply(fx, p, {
      select: ['branch:unmerged'],
      allow: ['discard-archived'],
    })
    expect(steps).toEqual(['archive', 'delete-branch'])
    expect(receipt.status).toBe('complete')
    expect(sh(fx.bare, ['rev-parse', `${receipt.steps[0]!.archive!.ref}^2`])).toBe(tip)
    expect(sh(fx.root, ['branch', '--list', 'unmerged'])).toBe('')
  })

  test('a refused push leaves every row in place and fails at the archive step', () => {
    const fx = buildFixture()
    dirty(fx)
    const hook = join(fx.bare, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    const { receipt } = apply(fx, makePlan(fx.root), {
      select: [wt(fx.worktree), 'branch:unmerged'],
      allow: ['discard-archived'],
    })
    expect(receipt.status).toBe('failed')
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['archive', 'failed'],
      ['remove-worktree', 'skipped'],
      ['delete-branch', 'skipped'],
    ])
    expect(existsSync(fx.worktree)).toBe(true)
    expect(sh(fx.root, ['branch', '--list', 'unmerged'])).toContain('unmerged')
    expect(archiveBranches(fx)).toEqual([])
  })

  test('two runs on one day push two distinct archive branches', () => {
    const fx = buildFixture()
    const first = apply(fx, makePlan(fx.root), {
      select: ['branch:unmerged'],
      allow: ['discard-archived'],
    })
    sh(fx.root, ['branch', 'unmerged-2', 'main'])
    sh(fx.root, ['checkout', '-q', 'unmerged-2'])
    sh(fx.root, ['commit', '--allow-empty', '-m', 'wip: second'])
    sh(fx.root, ['checkout', '-q', 'main'])
    const second = apply(fx, makePlan(fx.root), {
      select: ['branch:unmerged-2'],
      allow: ['discard-archived'],
    })
    const refs = [first, second].map((r) => r.receipt.steps[0]!.archive!.ref)
    expect(new Set(refs).size).toBe(2)
    expect(archiveBranches(fx)).toHaveLength(2)
  })

  test('discard-archived without archive is refused, and no archive means no archive step', () => {
    const fx = buildFixture()
    const p = makePlan(fx.root)
    expect(() =>
      check(p, { select: ['branch:unmerged'], allow: ['discard-archived'] }, { cwd: fx.root }),
    ).toThrow(RepoCleanerError)
    const plain = check(
      p,
      { select: ['branch:unmerged'], allow: ['abandon-unmerged'] },
      { cwd: fx.root },
    )
    expect(plain.steps.map((s) => s.action)).toEqual(['delete-branch'])
  })

  test('abandon-unmerged named for a row still allows it, and the archive is made anyway', () => {
    const fx = buildFixture()
    const { receipt, steps } = apply(fx, makePlan(fx.root), {
      select: ['branch:unmerged'],
      allow: ['abandon-unmerged'],
    })
    expect(steps).toEqual(['archive', 'delete-branch'])
    expect(receipt.status).toBe('complete')
  })
})

describe('mayContribute', () => {
  test('a worktree whose directory is gone holds nothing an archive can push', () => {
    const risks = ['abandon-unmerged', 'discard-changes']
    expect(mayContribute({ kind: 'worktree', risks, evidence: { onDisk: false } })).toBe(false)
    expect(mayContribute({ kind: 'worktree', risks, evidence: { onDisk: true } })).toBe(true)
    expect(mayContribute({ kind: 'branch', risks: ['abandon-unmerged'], evidence: {} })).toBe(true)
    expect(mayContribute({ kind: 'branch', risks: [], evidence: {} })).toBe(false)
  })
})

describe('what the archive covers', () => {
  const worktreeRow = (evidence: Record<string, unknown>, risks: string[]): Row =>
    ({
      kind: 'worktree',
      id: 'worktree:/w',
      name: '/w',
      risks,
      evidence: { onDisk: true, ...evidence },
    }) as unknown as Row
  const git = () => ({ statusEntries: () => [] }) as unknown as Git

  test('submodule work keeps abandon-unmerged and discard-changes', () => {
    const sub = {
      path: 's',
      populated: true,
      head: null,
      recorded: null,
      unpushedCommits: 1,
      stashes: 0,
    }
    const row = worktreeRow({ submodules: [{ ...sub, dirtyFiles: 2 }] }, [
      'abandon-unmerged',
      'discard-changes',
    ])
    expect(coverageOf(row, {}, git).covers).toEqual([])
    const plain = worktreeRow({}, ['abandon-unmerged', 'discard-changes'])
    expect(coverageOf(plain, {}, git).covers).toEqual(['abandon-unmerged', 'discard-changes'])
  })

  test('a worktree whose directory is gone is not covered', () => {
    expect(
      coverageOf(worktreeRow({ onDisk: false }, ['abandon-unmerged']), {}, git).covers,
    ).toEqual([])
  })

  test('secret-shaped names, globs and size caps leave a file out', () => {
    for (const name of [
      '.env',
      '.env.local',
      'a/server.pem',
      'k.key',
      'id_rsa',
      'id_ed25519.pub',
    ]) {
      expect(leftOutReason(name, '/nowhere', {})).toBe('secret')
    }
    expect(leftOutReason('notes.txt', '/nowhere', {})).toBeNull()
    expect(leftOutReason('a/b.log', '/nowhere', { exclude: ['*.log'] })).toBe('excluded')
    expect(leftOutReason('a/b.log', '/nowhere', { exclude: ['b/*.log'] })).toBeNull()
    expect(leftOutReason('a/b.log', '/nowhere', { exclude: ['a/**'] })).toBe('excluded')
    expect(leftOutReason('a/x/b', '/nowhere', { exclude: ['a/**/b'] })).toBe('excluded')
    expect(leftOutReason('a/xb', '/nowhere', { exclude: ['a/**/b'] })).toBeNull()
    expect(leftOutReason('secrets/p.txt', '/nowhere', { exclude: ['secrets'] })).toBe('excluded')
    expect(leftOutReason('.NPMRC', '/nowhere', {})).toBe('secret')
  })

  test('a file over the size cap is left out of the snapshot', () => {
    const fx = buildFixture()
    writeFileSync(join(fx.worktree, 'big.bin'), 'x'.repeat(100))
    const swept = sweep([fx.root], { remotes: [''], offline: true, provider: 'none', cwd: fx.root })
    const live = swept.repos[0]!.rows.find((r) => r.id === wt(fx.worktree))!
    const cover = coverageOf(live, { maxFileBytes: 10 }, (p) => new Git(p))
    expect(cover.leftOut).toEqual([{ path: 'big.bin', reason: 'too-large' }])
    expect(cover.covers).toEqual([])
  })
})
