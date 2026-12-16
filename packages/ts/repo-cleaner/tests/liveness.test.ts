/**
 * Process liveness: a lock held by a dead process no longer blocks a
 * worktree, and a live process working inside one does.
 *
 * The engine is tested with a fake {@link ProcessProbe}; the default probe is
 * tested against canned `ps` and `lsof` output in the macOS and Linux shapes.
 * Worktrees are real, on disk.
 */

import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'
import { processIdentity } from '@osdlc/file-lock'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { sh } from './helpers.ts'
import { check, run, type Preview } from '../src/clean.ts'
import { plan as planOf, type Plan } from '../src/plan.ts'
import {
  appOf,
  ARGS_MAX,
  defaultProcessProbe,
  describeHolder,
  isIdleHolder,
  isIdleShell,
  isVagueCommand,
  startMs,
  parseLockOwner,
  parseLsofCwd,
  type ProcessHolder,
  type ProcessProbe,
} from '../src/processes.ts'
import type { Receipt } from '../src/receipt.ts'
import { sweep } from '../src/sweep.ts'
import type { WorktreeRow } from '../src/types.ts'

const STARTED = '2026-01-01T00:00:00Z'
const LOCK = `claude agent agent-x (pid 99999 start ${STARTED})`

interface FakeProbe extends ProcessProbe {
  aliveCalls: Array<[number, string | undefined]>
}

/** A probe answering from tables. `alive` may be a function to change its mind between calls. */
function fakeProbe(
  opts: {
    alive?: boolean | ((call: number, pid: number, startedAt?: string) => boolean)
    holders?: ProcessHolder[]
  } = {},
): FakeProbe {
  const aliveCalls: Array<[number, string | undefined]> = []
  const alive = opts.alive ?? false
  return {
    aliveCalls,
    alive(pid, startedAt) {
      aliveCalls.push([pid, startedAt])
      return typeof alive === 'function' ? alive(aliveCalls.length, pid, startedAt) : alive
    },
    holders: () => opts.holders ?? [],
  }
}

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

interface Fixture {
  root: string
  worktree: string
  /** A `gh` that reports the worktree's branch as merged at its tip. */
  gh: CommandRunner
}

/** A `gh` that answers `pr list` with one merged PR and fails everything else. */
function mergedGh(branch: string, oid: string): CommandRunner {
  const rows = [
    {
      number: 1,
      state: 'MERGED',
      headRefName: branch,
      headRefOid: oid,
      baseRefName: 'main',
      isCrossRepository: false,
      mergedAt: '2020-01-02T00:00:00Z',
      title: 'PR 1',
      url: 'https://example.invalid/pull/1',
    },
  ]
  return {
    run(argv) {
      const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
      if (argv[0] === '--version' || argv[0] === 'auth') return ok()
      if (argv[0] === 'pr' && argv[1] === 'list') return ok(JSON.stringify(rows))
      return { exitCode: 1, stdout: '', stderr: 'not canned' }
    },
  }
}

/** A worktree `wt-a` on `wt-branch` with a merged PR at its tip: clean and landed. */
function buildFixture(): Fixture {
  const pair = makeBareAndWorker()
  cleanups.push(pair.cleanup)
  const root = pair.worker.dir
  sh(root, ['commit', '--allow-empty', '-m', 'initial'])
  sh(root, ['push', '-q', '-u', 'origin', 'main'])
  const worktree = join(pair.parent, 'wt-a')
  sh(root, ['worktree', 'add', '-q', '-b', 'wt-branch', worktree, 'main'])
  const gh = mergedGh('wt-branch', sh(worktree, ['rev-parse', 'HEAD']))
  return { root, worktree: realpathSync(worktree), gh }
}

/**
 * The worktree's row. `remote` (offline) so the canned `gh` is asked for the
 * merged PR that makes the clean worktree a `delete` row.
 */
function worktreeItem(fx: Fixture, probe: ProcessProbe): WorktreeRow {
  const swept = sweep([fx.root], {
    remotes: [''],
    offline: true,
    provider: 'github',
    gh: fx.gh,
    cwd: fx.root,
    probe,
  })
  const repo = swept.repos[0]!
  expect(repo.error).toBeNull()
  const item = repo.rows.find(
    (r): r is WorktreeRow => r.kind === 'worktree' && r.name === fx.worktree,
  )
  expect(item).toBeDefined()
  expect(item!.id).toBe(`worktree:${fx.worktree}`)
  return item!
}

const lock = (fx: Fixture, reason: string): void => {
  sh(fx.root, ['worktree', 'lock', '--reason', reason, fx.worktree])
}

describe('lock owner', () => {
  test('AC-1: a lock whose owner is dead is stale and does not block', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const probe = fakeProbe({ alive: false })
    const item = worktreeItem(fx, probe)
    expect(item.verdict).toBe('delete')
    expect(item.action).toBe('remove')
    expect(item.evidence.staleLock).toBe(true)
    expect(item.blockers).toEqual([])
    expect(item.evidence.lockOwner).toEqual({ pid: 99999, startedAt: STARTED })
    // The row shows the unlock before the remove that would otherwise refuse.
    expect(item.commands).toHaveLength(2)
    expect(item.commands[0]).toContain('worktree unlock')
    expect(item.commands[1]).toContain('worktree remove')
    expect(probe.aliveCalls).toEqual([[99999, STARTED]])
  })

  test('AC-2: a lock whose owner is alive still blocks', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const item = worktreeItem(fx, fakeProbe({ alive: true }))
    expect(item.verdict).toBe('blocked')
    expect(item.blockers).toEqual(['locked-worktree'])
    expect(item.evidence.staleLock).toBeUndefined()
    expect(item.action).toBeNull()
  })

  test('AC-3: a free-form lock reason with no pid token still blocks', () => {
    const fx = buildFixture()
    lock(fx, 'keep this one, the build is running')
    const probe = fakeProbe({ alive: false })
    const item = worktreeItem(fx, probe)
    expect(item.blockers).toEqual(['locked-worktree'])
    expect(probe.aliveCalls).toEqual([])
  })

  test('a lock with no reason at all still blocks', () => {
    const fx = buildFixture()
    sh(fx.root, ['worktree', 'lock', fx.worktree])
    const item = worktreeItem(fx, fakeProbe({ alive: false }))
    expect(item.blockers).toEqual(['locked-worktree'])
  })

  test('a stale lock does not hide other evidence: an unpushed commit still needs a grant', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    sh(fx.worktree, ['commit', '--allow-empty', '-m', 'unpushed'])
    const item = worktreeItem(fx, fakeProbe({ alive: false }))
    expect(item.evidence.staleLock).toBe(true)
    expect(item.verdict).toBe('review')
    expect(item.risks).toContain('abandon-unmerged')
  })
})

describe('parseLockOwner', () => {
  test.each([
    ['claude agent agent-x (pid 99999 start 2026-01-01)', { pid: 99999, startedAt: '2026-01-01' }],
    [
      'agent (pid 42 start Sat Oct 25 18:22:19 2026) extra',
      { pid: 42, startedAt: 'Sat Oct 25 18:22:19 2026' },
    ],
    ['pid 7', { pid: 7 }],
    ['held by pid 7 start 1761416539', { pid: 7, startedAt: '1761416539' }],
    ['runner (pid 12)', { pid: 12 }],
  ])('%s', (reason, owner) => {
    expect(parseLockOwner(reason)).toEqual(owner)
  })

  test.each([[null], [''], ['no owner here'], ['rapid 12'], ['pid abc'], ['pid 0']])(
    'no owner in %s',
    (reason) => {
      expect(parseLockOwner(reason)).toBeNull()
    },
  )
})

describe('live processes', () => {
  test('AC-5: a live non-shell holder blocks an unlocked, clean, landed worktree', () => {
    const fx = buildFixture()
    const item = worktreeItem(fx, fakeProbe({ holders: [{ pid: 4242, command: 'node' }] }))
    expect(item.verdict).toBe('blocked')
    expect(item.blockers).toEqual(['live-process'])
    expect(item.evidence.liveProcesses).toEqual([{ pid: 4242, command: 'node' }])
    expect(item.action).toBeNull()
    expect(item.notes[0]).toContain('node (pid 4242)')
  })

  test('AC-5: only shells do not block, and are listed in idleShells', () => {
    const fx = buildFixture()
    const shells = [
      { pid: 10, command: 'zsh', hasChildren: false },
      { pid: 11, command: '-bash', hasChildren: false },
    ]
    const item = worktreeItem(fx, fakeProbe({ holders: shells }))
    expect(item.verdict).toBe('delete')
    expect(item.blockers).toEqual([])
    expect(item.evidence.idleShells).toEqual(shells)
  })

  test('a shell beside a real process: the process blocks and both are listed', () => {
    const fx = buildFixture()
    const item = worktreeItem(
      fx,
      fakeProbe({
        holders: [
          { pid: 10, command: 'fish', hasChildren: false },
          { pid: 11, command: 'claude' },
        ],
      }),
    )
    expect(item.blockers).toEqual(['live-process'])
    expect(item.evidence.idleShells).toEqual([{ pid: 10, command: 'fish', hasChildren: false }])
  })

  test('a live process blocks a stale-locked worktree too', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const item = worktreeItem(
      fx,
      fakeProbe({ alive: false, holders: [{ pid: 4242, command: 'node' }] }),
    )
    expect(item.evidence.staleLock).toBe(true)
    expect(item.blockers).toEqual(['live-process'])
  })

  test('a shell with child processes, or with unknown children, blocks', () => {
    const fx = buildFixture()
    const item = worktreeItem(
      fx,
      fakeProbe({
        holders: [
          { pid: 10, command: 'bash', hasChildren: true },
          { pid: 11, command: 'zsh' },
        ],
      }),
    )
    expect(item.blockers).toEqual(['live-process'])
    expect(item.evidence.idleShells).toBeUndefined()
  })

  test('a probe that cannot read the process table blocks the worktree', () => {
    const fx = buildFixture()
    const probe: ProcessProbe = {
      alive: () => false,
      holders: () => {
        throw new Error('lsof did not run')
      },
    }
    const item = worktreeItem(fx, probe)
    expect(item.evidence.processProbeError).toBe('lsof did not run')
    expect(item.blockers).toEqual(['process-probe-failed'])
    expect(item.verdict).toBe('blocked')
    expect(item.action).toBeNull()
  })

  test('isIdleShell', () => {
    for (const name of ['sh', 'bash', 'zsh', 'fish', '-zsh']) expect(isIdleShell(name)).toBe(true)
    for (const name of ['node', 'bashful', 'claude', 'vim']) expect(isIdleShell(name)).toBe(false)
  })
})

describe('run', () => {
  function makePlan(fx: Fixture, probe: ProcessProbe): Plan {
    return planOf(
      sweep([fx.root], {
        remotes: [''],
        offline: true,
        provider: 'github',
        gh: fx.gh,
        cwd: fx.root,
        probe,
      }),
    )
  }

  const pick = (fx: Fixture): string => `worktree:${fx.worktree}`

  function preview(fx: Fixture, plan: Plan, probe: ProcessProbe): Preview {
    return check(plan, { select: [pick(fx)] }, { cwd: fx.root, gh: fx.gh, probe })
  }

  function apply(fx: Fixture, plan: Plan, probe: ProcessProbe): Receipt {
    return run(preview(fx, plan, probe), {
      cwd: fx.root,
      receiptPath: join(fx.root, '.receipts', 'test.json'),
      source: 'plan.json',
      gh: fx.gh,
      probe,
    })
  }

  const locked = (fx: Fixture): boolean =>
    sh(fx.root, ['worktree', 'list', '--porcelain']).includes('\nlocked')

  test('AC-6: unlocks, removes and verifies a stale-locked worktree', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const probe = fakeProbe({ alive: false })
    const receipt = apply(fx, makePlan(fx, probe), probe)
    expect(receipt.version).toBe(3)
    expect(receipt.plan).toBe('plan.json')
    expect(receipt.dropped).toEqual([])
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['unlock-worktree', 'ok'],
      ['remove-worktree', 'ok'],
    ])
    expect(receipt.steps[0]!.verification).toBe('lock owner dead, unlocked')
    expect(receipt.steps.slice(0, 2).map((s) => s.row)).toEqual([pick(fx), pick(fx)])
    expect(receipt.status).toBe('complete')
    expect(existsSync(fx.worktree)).toBe(false)
    expect(JSON.parse(readFileSync(join(fx.root, '.receipts', 'test.json'), 'utf-8')).status).toBe(
      'complete',
    )
  })

  test('AC-6: a dry run lists the unlock and touches nothing', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const probe = fakeProbe({ alive: false })
    const shown = preview(fx, makePlan(fx, probe), probe)
    expect(shown.dropped).toEqual([])
    expect(shown.steps.map((s) => [s.action, s.result])).toEqual([
      ['unlock-worktree', 'would-run'],
      ['remove-worktree', 'would-run'],
    ])
    expect(locked(fx)).toBe(true)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('AC-6: if the owner is alive at run time the row is dropped and nothing is touched', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const plan = makePlan(fx, fakeProbe({ alive: false }))
    expect(plan.repos[0]!.rows.map((r) => r.id)).toContain(pick(fx))
    const receipt = apply(fx, plan, fakeProbe({ alive: true }))
    expect(receipt.steps).toEqual([])
    expect(receipt.dropped.map((d) => [d.reason, d.detail])).toEqual([
      ['blocked', 'blocked: locked-worktree'],
    ])
    expect(locked(fx)).toBe(true)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('AC-6: an owner that returns between the re-sweep and the unlock keeps its lock', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const plan = makePlan(fx, fakeProbe({ alive: false }))
    // Dead for the re-sweeps (the check's, then the run's), alive for the
    // check just before the unlock.
    const probe = fakeProbe({ alive: (call) => call > 2 })
    const receipt = apply(fx, plan, probe)
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.action).toBe('unlock-worktree')
    expect(receipt.steps[0]!.result).toBe('failed')
    expect(receipt.steps[0]!.error).toContain('pid 99999 is alive')
    expect(probe.aliveCalls).toHaveLength(3)
    expect(locked(fx)).toBe(true)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a failed unlock skips the remove and the delete of the branch the worktree held', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const plan = makePlan(fx, fakeProbe({ alive: false }))
    const probe = fakeProbe({ alive: (call) => call > 2 })
    const receipt = run(
      check(plan, { select: [pick(fx), 'branch:wt-branch'] }, { cwd: fx.root, gh: fx.gh, probe }),
      {
        cwd: fx.root,
        receiptPath: join(fx.root, '.receipts', 'test.json'),
        source: 'plan.json',
        gh: fx.gh,
        probe,
      },
    )
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['unlock-worktree', 'failed'],
      ['remove-worktree', 'skipped'],
      ['delete-branch', 'skipped'],
    ])
    expect(receipt.steps[1]!.error).toContain(`unlock-worktree of ${pick(fx)}`)
    expect(receipt.steps[2]!.error).toContain(`unlock-worktree of ${pick(fx)}`)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a process that appears after the sweep stops the remove', () => {
    const fx = buildFixture()
    const plan = makePlan(fx, fakeProbe())
    const seen: Array<boolean | undefined> = []
    const probe: ProcessProbe = {
      alive: () => false,
      holders: (_path, o) => {
        seen.push(o?.fresh)
        // Quiet for the re-sweeps, busy when asked afresh before the remove.
        return o?.fresh === true ? [{ pid: 4242, command: 'node' }] : []
      },
    }
    const receipt = apply(fx, plan, probe)
    expect(receipt.status).toBe('failed')
    expect(receipt.steps[0]!.action).toBe('remove-worktree')
    expect(receipt.steps[0]!.error).toContain('node (pid 4242)')
    expect(seen).toContain(true)
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a process table that cannot be read before the remove stops it', () => {
    const fx = buildFixture()
    const plan = makePlan(fx, fakeProbe())
    const probe: ProcessProbe = {
      alive: () => false,
      holders: (_path, o) => {
        if (o?.fresh === true) throw new Error('lsof timed out')
        return []
      },
    }
    const receipt = apply(fx, plan, probe)
    expect(receipt.steps[0]!.result).toBe('failed')
    expect(receipt.steps[0]!.error).toContain('lsof timed out')
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a remove that fails after the unlock says the lock stays cleared', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const plan = makePlan(fx, fakeProbe({ alive: false }))
    // Busy only for the check before the remove (the unlock step checks first).
    let fresh = 0
    const probe: ProcessProbe = {
      alive: () => false,
      holders: (_path, o) =>
        o?.fresh === true && ++fresh > 1 ? [{ pid: 7, command: 'node' }] : [],
    }
    const receipt = apply(fx, plan, probe)
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['unlock-worktree', 'ok'],
      ['remove-worktree', 'failed'],
    ])
    expect(receipt.steps[1]!.error).toContain('not restored')
    expect(locked(fx)).toBe(false)
  })

  test('a lock taken after planning drops the row', () => {
    const fx = buildFixture()
    const probe = fakeProbe({ alive: false })
    const plan = makePlan(fx, probe)
    lock(fx, LOCK)
    const receipt = apply(fx, plan, probe)
    expect(receipt.dropped.map((d) => [d.row, d.reason])).toEqual([[pick(fx), 'changed']])
    expect(existsSync(fx.worktree)).toBe(true)
  })

  test('a stale-locked worktree whose directory is gone is unlocked, then pruned', () => {
    const fx = buildFixture()
    lock(fx, LOCK)
    const probe = fakeProbe({ alive: false })
    rmSync(fx.worktree, { recursive: true, force: true })
    const receipt = apply(fx, makePlan(fx, probe), probe)
    expect(receipt.steps.map((s) => [s.action, s.result])).toEqual([
      ['unlock-worktree', 'ok'],
      ['prune-worktrees', 'ok'],
    ])
    expect(sh(fx.root, ['worktree', 'list', '--porcelain'])).not.toContain(fx.worktree)
  })

  test('an unlocked worktree has no unlock step', () => {
    const fx = buildFixture()
    const probe = fakeProbe()
    const receipt = apply(fx, makePlan(fx, probe), probe)
    expect(receipt.steps.map((s) => s.action)).toEqual(['remove-worktree'])
  })
})

/** A fake runner that answers one argv with a canned result. */
function canned(answer: (argv: string[]) => Partial<CommandResult>): CommandRunner & {
  calls: string[][]
} {
  const calls: string[][] = []
  return {
    calls,
    run(argv) {
      calls.push(argv)
      return { exitCode: 0, stdout: '', stderr: '', ...answer(argv) }
    },
  }
}

/** `ps -o lstart= -p <pid>` prints the start time, or nothing and exit 1 for a gone pid. */
function fakePs(table: Record<number, string>): CommandRunner & { calls: string[][] } {
  return canned((argv) => {
    const started = table[Number(argv[argv.length - 1])]
    return started === undefined ? { exitCode: 1 } : { stdout: started }
  })
}

/**
 * A `ps` that prints `table` for the whole table (`-A`), and for a list of
 * pids on macOS (`-o pid=,tty=,comm=`) each one's program from `programs`.
 */
function fakeTable(
  table: string,
  programs: Record<number, string> = {},
): CommandRunner & { calls: string[][] } {
  return canned((argv) => {
    if (argv.includes('-A')) return { stdout: table }
    const pids = (argv[argv.length - 1] ?? '').split(',').map(Number)
    return {
      stdout: pids
        .flatMap((pid) => (pid in programs ? [`${pid} ?? ${programs[pid]}`] : []))
        .join('\n'),
    }
  })
}

/** The holders of LSOF_MACOS and LSOF_LINUX, none with a child. */
const noChildren = fakeTable(
  [
    '    1     0 /sbin/launchd',
    ' 2001     1 zsh',
    ' 2002     1 node',
    ' 2003     1 node',
    ' 3001     1 bash',
    ' 3002     1 claude',
    ' 3003     1 vim',
    ' 3004     1 node',
    '',
  ].join('\n'),
)

// Output of `ps -o lstart= -p N`. macOS pads nothing; procps on Linux pads a
// one-digit day with a space and ends the line with a newline.
const PS_MACOS = 'Sat Oct 25 18:22:19 2026\n'
const PS_LINUX = 'Mon Oct  5 09:01:02 2026\n'

// Output of `lsof -n -P -a -d cwd -Fpcn`.
const LSOF_MACOS = [
  'p501',
  'claunchd',
  'n/',
  'p2001',
  'czsh',
  'n/private/var/folders/ab/T/work/wt-a',
  'p2002',
  'cnode',
  'n/private/var/folders/ab/T/work/wt-a/packages/app',
  'p2003',
  'cnode',
  'n/private/var/folders/ab/T/work/wt-ab',
  '',
].join('\n')

const LSOF_LINUX = [
  'p1',
  'csystemd',
  'n/',
  'p3001',
  'cbash',
  'n/home/u/work/wt-a',
  'p3002',
  'cclaude',
  'n/home/u/work/wt-a/src',
  'p3003',
  'cvim',
  'n/home/u/work/wt-a (deleted)',
  '',
].join('\n')

describe('default probe: ps', () => {
  test.each([
    ['macOS', PS_MACOS, 'Sat Oct 25 18:22:19 2026'],
    ['Linux', PS_LINUX, 'Mon Oct 5 09:01:02 2026'],
  ])('%s: a live pid whose start time matches is alive', (_name, out, claimed) => {
    const ps = fakePs({ 321: out })
    const probe = defaultProcessProbe({ ps })
    expect(probe.alive(321)).toBe(true)
    expect(probe.alive(321, claimed)).toBe(true)
    expect(ps.calls[0]).toEqual(['-o', 'lstart=', '-p', '321'])
  })

  test('AC-4: a live pid whose start time differs from the lock counts as dead', () => {
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_MACOS }) })
    expect(probe.alive(321, 'Sat Oct 25 08:10:00 2026')).toBe(false)
    expect(probe.alive(321, '2026-01-01T00:00:00Z')).toBe(false)
  })

  test('an ISO time at or after the start is the owner; one that started 2 s later is not', () => {
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_MACOS }) })
    const base = Date.parse('Sat Oct 25 18:22:19 2026 UTC')
    const iso = (offsetS: number): string => new Date(base + offsetS * 1000).toISOString()
    expect(probe.alive(321, iso(0))).toBe(true)
    expect(probe.alive(321, iso(-1))).toBe(true)
    // A writer that recorded when it took the lock, after it started, keeps it.
    expect(probe.alive(321, iso(3))).toBe(true)
    expect(probe.alive(321, iso(3600))).toBe(true)
    // The process started after the time recorded: a reused pid.
    expect(probe.alive(321, iso(-3))).toBe(false)
    expect(probe.alive(321, String(base / 1000 - 3))).toBe(false)
    expect(probe.alive(321, String(base + 1000))).toBe(true)
  })

  test('a start time that is not precise to the second cannot rule the owner out', () => {
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_MACOS }) })
    for (const vague of [
      '2026-01-01',
      '2026',
      '12345',
      'Oct 25',
      'Oct 25 2026',
      '1761416',
      '2026-01',
      // No zone: Date.parse would read local time and shift a UTC writer's value.
      '2026-01-01T00:00:00',
      '2026-01-01 00:00:00',
    ]) {
      expect(startMs(vague), vague).toBeNaN()
      expect(probe.alive(321, vague), vague).toBe(true)
    }
  })

  test('a date-only start keeps the lock a blocker', () => {
    const fx = buildFixture()
    lock(fx, 'agent (pid 99999 start 2026-01-01)')
    // The real probe over a ps that knows the pid, started on some other day.
    const probe = defaultProcessProbe({
      ps: fakePs({ 99999: PS_MACOS }),
      lsof: canned(() => ({ stdout: '' })),
    })
    const item = worktreeItem(fx, probe)
    expect(item.blockers).toEqual(['locked-worktree'])
    expect(item.evidence.staleLock).toBeUndefined()
  })

  test.skipIf(process.platform !== 'linux')(
    "a lock that records file-lock's Linux process identity is checked against /proc",
    () => {
      const probe = defaultProcessProbe()
      const identity = processIdentity(process.pid)
      expect(identity).toMatch(/^linux:/)
      expect(probe.alive(process.pid, identity!)).toBe(true)
      // An identity whose start is earlier than this process's: it started later, a reused pid.
      const [, boot, ticks] = /^linux:(.+):(\d+)$/.exec(identity!)!
      expect(probe.alive(process.pid, `linux:${boot}:${Number(ticks) - 1000}`)).toBe(false)
      // Another boot: the owner ended at a reboot.
      expect(probe.alive(process.pid, `linux:00000000-0000-0000-0000-000000000000:${ticks}`)).toBe(
        false,
      )
    },
  )

  test('a start time given as epoch seconds is compared as one', () => {
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_MACOS }) })
    const epoch = String(Date.parse('Sat Oct 25 18:22:19 2026 UTC') / 1000)
    expect(probe.alive(321, epoch)).toBe(true)
    expect(probe.alive(321, String(Number(epoch) - 3600))).toBe(false)
  })

  test('the ps call is pinned to UTC and the C locale', () => {
    const calls: Array<Record<string, unknown>> = []
    const ps = canned(() => ({ stdout: PS_MACOS }))
    const spy: CommandRunner = {
      ...ps,
      run: (argv, o) => {
        calls.push({ ...o })
        return ps.run(argv, o)
      },
    }
    defaultProcessProbe({ ps: spy }).alive(321, '2026-10-25T18:22:19Z')
    expect(calls[0]?.['env']).toEqual({ TZ: 'UTC', LC_ALL: 'C' })
  })

  test('lstart is read as UTC whatever the zone of the process', () => {
    // 2026-11-01 01:30 happens twice in America/New_York; read as UTC it is one instant.
    const probe = defaultProcessProbe({ ps: fakePs({ 321: 'Sun Nov  1 01:30:00 2026\n' }) })
    expect(startMs('Sun Nov  1 01:30:00 2026')).toBe(Date.UTC(2026, 10, 1, 1, 30, 0))
    expect(probe.alive(321, '2026-11-01T01:30:00Z')).toBe(true)
    // Read as New York time it would be 05:30Z or 06:30Z, and a lock that
    // recorded 01:30Z would look older than its owner: a live owner, gone.
    expect(probe.alive(321, '2026-11-01T01:29:00Z')).toBe(false)
  })

  test('lstart text a lock recorded in another zone still matches the same process', () => {
    // The process started 18:22:19 UTC; writers in Chicago (UTC-5) and Kolkata
    // (UTC+5:30) would record 13:22:19 and 23:52:19.
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_MACOS }) })
    expect(probe.alive(321, 'Sat Oct 25 13:22:19 2026')).toBe(true)
    expect(probe.alive(321, 'Sat Oct 25 23:52:19 2026')).toBe(true)
    // Not a zone offset from the real start: a reused pid.
    expect(probe.alive(321, 'Sat Oct 25 13:40:00 2026')).toBe(false)
    // No zone is UTC-13 or UTC-14, so text that far behind is a reused pid.
    expect(probe.alive(321, 'Sat Oct 25 05:22:19 2026')).toBe(false)
  })

  test('a dead pid is answered without spawning ps', () => {
    const ps = fakePs({ 321: PS_MACOS })
    const probe = defaultProcessProbe({ ps, pidExists: () => false })
    expect(probe.alive(321)).toBe(false)
    expect(ps.calls).toEqual([])
  })

  test('a pid the kill probe cannot place falls through to ps', () => {
    const ps = fakePs({ 321: PS_MACOS })
    expect(defaultProcessProbe({ ps, pidExists: () => undefined }).alive(321)).toBe(true)
    expect(ps.calls).toHaveLength(1)
  })

  test('the default probe answers a dead pid from process.kill, with no ps', () => {
    // Above Linux's PID_MAX_LIMIT (2^22) and macOS's 99998, so kill gives ESRCH.
    expect(defaultProcessProbe().alive(2 ** 22 + 12345)).toBe(false)
  })

  describe('the default pid check', () => {
    const killError = (code: string): never => {
      throw Object.assign(new Error(code), { code })
    }

    test('EPERM means the pid exists, so a live owner of another user is kept', () => {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => killError('EPERM'))
      try {
        // EPERM is not "gone": ps is still asked, and it finds this process.
        expect(defaultProcessProbe().alive(process.pid)).toBe(true)
        expect(kill).toHaveBeenCalledWith(process.pid, 0)
      } finally {
        kill.mockRestore()
      }
    })

    test('ESRCH from a pid that ps would find still answers gone', () => {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => killError('ESRCH'))
      try {
        expect(defaultProcessProbe().alive(process.pid)).toBe(false)
      } finally {
        kill.mockRestore()
      }
    })

    test('any other error leaves the answer to ps', () => {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => killError('EINVAL'))
      try {
        // Unknown from kill, so the real ps is asked and finds this process.
        expect(defaultProcessProbe().alive(process.pid)).toBe(true)
        expect(kill).toHaveBeenCalledWith(process.pid, 0)
      } finally {
        kill.mockRestore()
      }
    })

    test('pid 0, a negative pid and a non-integer never reach process.kill', () => {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
      try {
        const probe = defaultProcessProbe()
        for (const pid of [0, -1, 1.5]) probe.alive(pid)
        expect(kill).not.toHaveBeenCalled()
      } finally {
        kill.mockRestore()
      }
    })
  })

  test('a start time that cannot be read as a time cannot rule the owner out', () => {
    const probe = defaultProcessProbe({ ps: fakePs({ 321: PS_LINUX }) })
    expect(probe.alive(321, 'sometime last week')).toBe(true)
  })

  test('a pid ps does not know is dead', () => {
    const probe = defaultProcessProbe({ ps: fakePs({}) })
    expect(probe.alive(99999)).toBe(false)
    expect(probe.alive(99999, '2026-01-01')).toBe(false)
  })

  test('only exit 1 with no output is a missing pid; any other failure is alive', () => {
    const ps = (r: Partial<CommandResult>) => defaultProcessProbe({ ps: canned(() => r) })
    expect(ps({ exitCode: 1 }).alive(321)).toBe(false)
    expect(ps({ exitCode: 1, stderr: 'ps: Operation not permitted' }).alive(321)).toBe(true)
    expect(ps({ exitCode: 2 }).alive(321)).toBe(true)
    expect(ps({ exitCode: 127, stderr: 'usage: ps' }).alive(321)).toBe(true)
    expect(ps({ exitCode: 0, stdout: '' }).alive(321)).toBe(true)
  })

  test('a ps that cannot run cannot rule the owner out', () => {
    const ps = canned(() => ({ neverExited: true, reason: 'spawn', error: 'ENOENT' }))
    expect(defaultProcessProbe({ ps }).alive(321)).toBe(true)
  })
})

describe('default probe: lsof', () => {
  test('parseLsofCwd reads one record per process', () => {
    expect(parseLsofCwd(LSOF_LINUX).map((r) => [r.pid, r.command, r.cwd])).toEqual([
      [1, 'systemd', '/'],
      [3001, 'bash', '/home/u/work/wt-a'],
      [3002, 'claude', '/home/u/work/wt-a/src'],
      [3003, 'vim', '/home/u/work/wt-a (deleted)'],
    ])
  })

  test('macOS: processes at or below the path, and not a sibling that shares its prefix', () => {
    const lsof = canned(() => ({ stdout: LSOF_MACOS }))
    const probe = defaultProcessProbe({ lsof, ps: noChildren })
    expect(probe.holders('/private/var/folders/ab/T/work/wt-a')).toEqual([
      { pid: 2001, command: 'zsh', args: 'zsh', hasChildren: false },
      { pid: 2002, command: 'node', args: 'node', hasChildren: false },
    ])
    expect(lsof.calls[0]).toEqual(['-n', '-P', '-a', '-d', 'cwd', '-Fpcn'])
  })

  test('Linux: processes at or below the path', () => {
    const probe = defaultProcessProbe({
      lsof: canned(() => ({ stdout: LSOF_LINUX })),
      ps: noChildren,
    })
    expect(probe.holders('/home/u/work/wt-a')).toEqual([
      { pid: 3001, command: 'bash', args: 'bash', hasChildren: false },
      { pid: 3002, command: 'claude', args: 'claude', hasChildren: false },
      { pid: 3003, command: 'vim', args: 'vim', hasChildren: false },
    ])
  })

  test('Linux: a process still in a removed directory, listed as `<path> (deleted)`', () => {
    const stdout = [
      ['p3003', 'cvim', 'n/gone/wt (deleted)'],
      ['p3004', 'cnode', 'n/gone/wt/src (deleted)'],
    ]
      .flat()
      .join('\n')
    const lsof = canned(() => ({ stdout }))
    const probe = defaultProcessProbe({ lsof, ps: noChildren })
    expect(probe.holders('/gone/wt').map((h) => h.pid)).toEqual([3003, 3004])
    expect(probe.holders('/gone/wt/src').map((h) => h.pid)).toEqual([3004])
    expect(probe.holders('/gone/w')).toEqual([])
  })

  test('a removed directory reached through a link, and one made again at its path', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-deleted-')))
    try {
      mkdirSync(join(base, 'data', 'dev', 'again'), { recursive: true })
      symlinkSync(join(base, 'data', 'dev'), join(base, 'link'))
      const stdout = [
        ['p3003', 'cnode', `n${join(base, 'data', 'dev', 'wt')} (deleted)`],
        ['p3004', 'cvim', `n${join(base, 'data', 'dev', 'again')} (deleted)`],
      ]
        .flat()
        .join('\n')
      const probe = defaultProcessProbe({ lsof: canned(() => ({ stdout })), ps: noChildren })
      expect(probe.holders(join(base, 'link', 'wt')).map((h) => h.pid)).toEqual([3003])
      // vim sits in the removed directory, not in the one made since.
      expect(probe.holders(join(base, 'data', 'dev', 'again'))).toEqual([])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test('lsof exits 1 with partial output when it cannot read some processes; the rest count', () => {
    const lsof = canned(() => ({ exitCode: 1, stdout: LSOF_LINUX, stderr: 'lsof: WARNING: ...' }))
    expect(defaultProcessProbe({ lsof, ps: noChildren }).holders('/home/u/work/wt-a')).toHaveLength(
      3,
    )
  })

  test('one lsof run answers every path in a sweep', () => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    const probe = defaultProcessProbe({ lsof, ps: noChildren })
    probe.holders('/home/u/work/wt-a')
    probe.holders('/home/u/work/wt-b')
    expect(lsof.calls).toHaveLength(1)
    probe.holders('/home/u/work/wt-a', { fresh: true })
    expect(lsof.calls).toHaveLength(2)
  })

  test('ps runs only once a path has holders, and once per lsof read', () => {
    const ps = fakeTable('    1     0 /sbin/launchd\n 3001     1 bash\n', {})
    const probe = defaultProcessProbe({ lsof: canned(() => ({ stdout: LSOF_LINUX })), ps })
    expect(probe.holders('/home/u/work/wt-b')).toEqual([])
    expect(ps.calls).toEqual([])
    probe.holders('/home/u/work/wt-a')
    probe.holders('/home/u/work/wt-a/src')
    expect(ps.calls.filter((argv) => argv.includes('-A'))).toHaveLength(1)
    probe.holders('/home/u/work/wt-a', { fresh: true })
    expect(ps.calls.filter((argv) => argv.includes('-A'))).toHaveLength(2)
  })

  test('lsof exiting 1 with no listing is an error, not an empty table', () => {
    const lsof = canned(() => ({ exitCode: 1, stdout: '', stderr: 'lsof: permission denied' }))
    expect(() => defaultProcessProbe({ lsof }).holders('/x')).toThrow('lsof failed')
  })

  test('a shell with a child process is marked as having children', () => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    // pid 3001 (bash) is the parent of 4000.
    const ps = fakeTable('  1 0 /sbin/launchd\n3001 1 bash\n3002 1 claude\n4000 3001 sleep 60\n')
    expect(defaultProcessProbe({ lsof, ps }).holders('/home/u/work/wt-a')).toEqual([
      { pid: 3001, command: 'bash', args: 'bash', hasChildren: true },
      { pid: 3002, command: 'claude', args: 'claude', hasChildren: false },
      // Gone from the table by the time `ps` ran: its children are unknown.
      { pid: 3003, command: 'vim' },
    ])
    // One `ps` for the whole table.
    expect(ps.calls[0]).toEqual(['-A', '-ww', '-o', 'pid=,ppid=,args='])
  })

  test('a shell the table does not list has unknown children, so it is not idle', () => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    const ps = fakeTable('  1 0 /sbin/launchd\n3002 1 claude\n')
    const [bash] = defaultProcessProbe({ lsof, ps }).holders('/home/u/work/wt-a')
    expect(bash).toEqual({ pid: 3001, command: 'bash' })
    expect(isIdleHolder(bash!)).toBe(false)
  })

  test.each([
    ['prints nothing', { stdout: '' }],
    ['prints lines not in the format', { stdout: 'PID PPID COMMAND\nnonsense\n' }],
  ])('a ps that exits 0 but %s is an unreadable table, not an empty one', (_name, r) => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    const ps = canned(() => r)
    expect(() => defaultProcessProbe({ lsof, ps }).holders('/home/u/work/wt-a')).toThrow(
      'ps failed (exit 0): no process listed',
    )
  })

  test('Linux: the table is read in the procps shape, with the terminal column', () => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    const ps = fakeTable(
      [
        '    1     0 ?        /sbin/init',
        '  700     1 ?        tmux: server (/tmp/tmux-1000/default)',
        ' 3001   700 pts/3    -bash',
        ' 3002  3001 pts/3    /usr/bin/node /home/u/.local/bin/claude --resume',
        ' 3003     1 ?        vim',
        '',
      ].join('\n'),
    )
    const probe = defaultProcessProbe({ lsof, ps, platform: 'linux' })
    expect(probe.holders('/home/u/work/wt-a')).toEqual([
      { pid: 3001, command: 'bash', args: '-bash', app: 'tmux', hasChildren: true },
      {
        pid: 3002,
        command: 'claude',
        args: '/usr/bin/node /home/u/.local/bin/claude --resume',
        app: 'tmux',
        hasChildren: false,
      },
      { pid: 3003, command: 'vim', args: 'vim', hasChildren: false },
    ])
    // On Linux the program is the first word: no second `ps` for paths.
    expect(ps.calls).toEqual([['-A', '-ww', '-o', 'pid=,ppid=,tty=,args=']])
  })

  test('a shell holder with an unreadable process tree is an error that says why', () => {
    const lsof = canned(() => ({ stdout: LSOF_LINUX }))
    const ps = canned(() => ({ exitCode: 1, stderr: 'ps: nope' }))
    expect(() => defaultProcessProbe({ lsof, ps }).holders('/home/u/work/wt-a')).toThrow(
      'ps failed (exit 1): ps: nope',
    )
    const missing = canned(() => ({ neverExited: true, reason: 'spawn', error: 'spawn ps ENOENT' }))
    expect(() => defaultProcessProbe({ lsof, ps: missing }).holders('/home/u/work/wt-a')).toThrow(
      'ps did not run: spawn ps ENOENT',
    )
  })

  test('an lsof that cannot run is an error, not an empty answer', () => {
    const lsof = canned(() => ({ neverExited: true, reason: 'spawn', error: 'ENOENT' }))
    expect(() => defaultProcessProbe({ lsof }).holders('/x')).toThrow('lsof did not run')
  })
})

describe('naming a holder', () => {
  // A sweep on macOS: Claude Code names itself by its version, a node server
  // runs a script, and an editor's helper process has a name of its own.
  const LSOF = [
    ['p2001', 'czsh', 'n/work/wt-a'],
    ['p2002', 'c2.1.337', 'n/work/wt-a'],
    ['p2003', 'cnode', 'n/work/wt-a/web'],
    ['p2004', 'cCode Helper (Plu', 'n/work/wt-a'],
    ['p2005', 'cvim', 'n/work/wt-a'],
    [''],
  ]
    .flat()
    .join('\n')
  const PS = [
    '    1     0 /sbin/launchd',
    '  600     1 /Applications/iTerm.app/Contents/MacOS/iTerm2',
    '  601   600 /usr/bin/login -fpl me /bin/zsh -fp',
    ' 2001   601 -zsh',
    ' 2002  2001 claude --resume',
    ' 2003  2001 node /work/wt-a/web/server.js --port 3000',
    '  900     1 /Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    ' 2004   900 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) --type=utility',
    ' 2005    77 vim notes.md',
    '',
  ].join('\n')

  // `ps -o comm=` on macOS: each program's path whole, spaces and all.
  const PROGRAMS: Record<number, string> = {
    600: '/Applications/iTerm.app/Contents/MacOS/iTerm2',
    601: '/usr/bin/login',
    2001: '-zsh',
    2002: 'claude',
    2003: 'node',
    900: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    2004: '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)',
    2005: 'vim',
  }

  test('each holder carries its command line and the app it runs in', () => {
    const probe = defaultProcessProbe({
      lsof: canned(() => ({ stdout: LSOF })),
      ps: fakeTable(PS, PROGRAMS),
    })
    const holders = probe.holders('/work/wt-a')
    expect(holders.map((h) => [h.pid, h.args, h.app])).toEqual([
      [2001, '-zsh', 'iTerm'],
      [2002, 'claude --resume', 'iTerm'],
      [2003, 'node /work/wt-a/web/server.js --port 3000', 'iTerm'],
      [
        2004,
        '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) --type=utility'.slice(
          0,
          ARGS_MAX - 1,
        ) + '…',
        'Visual Studio Code',
      ],
      // Its parent is not in the table: no app.
      [2005, 'vim notes.md', undefined],
    ])
    expect(holders.map(describeHolder)).toEqual([
      '-zsh (pid 2001, in iTerm)',
      'claude --resume (pid 2002, in iTerm)',
      'node /work/wt-a/web/server.js --port 3000 (pid 2003, in iTerm)',
      'Code Helper (Plu (pid 2004, in Visual Studio Code)',
      'vim (pid 2005)',
    ])
  })

  test('the note and the JSON row name each process by its command line and app', () => {
    const fx = buildFixture()
    const lsof = canned(() => ({
      stdout: [
        'p2002',
        'c2.1.337',
        `n${fx.worktree}`,
        'p2003',
        'cnode',
        `n${fx.worktree}`,
        '',
      ].join('\n'),
    }))
    const probe = defaultProcessProbe({ lsof, ps: fakeTable(PS, PROGRAMS) })
    const item = worktreeItem(fx, probe)
    expect(item.blockers).toEqual(['live-process'])
    expect(item.notes[0]).toBe(
      'Running in the worktree: claude --resume (pid 2002, in iTerm), node /work/wt-a/web/server.js --port 3000 (pid 2003, in iTerm); stop them or wait for them to finish.',
    )
    const row = JSON.parse(JSON.stringify(item)) as WorktreeRow
    expect(row.evidence.liveProcesses).toEqual([
      { pid: 2002, command: '2.1.337', args: 'claude --resume', app: 'iTerm', hasChildren: false },
      {
        pid: 2003,
        command: 'node',
        args: 'node /work/wt-a/web/server.js --port 3000',
        app: 'iTerm',
        hasChildren: false,
      },
    ])
  })

  test('where the table cannot be read, a holder is named by its lsof name, as before', () => {
    const fx = buildFixture()
    const lsof = canned(() => ({ stdout: ['p2002', 'c2.1.337', `n${fx.worktree}`, ''].join('\n') }))
    const ps = canned(() => ({ exitCode: 1, stderr: 'ps: not permitted' }))
    const item = worktreeItem(fx, defaultProcessProbe({ lsof, ps }))
    expect(item.evidence.liveProcesses).toEqual([{ pid: 2002, command: '2.1.337' }])
    expect(item.notes[0]).toContain('Running in the worktree: 2.1.337 (pid 2002);')
  })

  test('a vague name is a version string, an interpreter or a shell', () => {
    for (const name of [
      '2.1.337',
      'v22.1.0',
      'node',
      'python3',
      'python3.12',
      '-zsh',
      'bash',
      'ruby',
    ]) {
      expect(isVagueCommand(name), name).toBe(true)
    }
    for (const name of ['vim', 'claude', 'Code Helper (Plu', 'cargo', 'nodemon', '2fa']) {
      expect(isVagueCommand(name), name).toBe(false)
    }
  })

  test('without the program paths, an app is read from the first word alone', () => {
    // `ps -o comm=` gave nothing: a path that holds a space is not read past it.
    const probe = defaultProcessProbe({ lsof: canned(() => ({ stdout: LSOF })), ps: fakeTable(PS) })
    expect(probe.holders('/work/wt-a').map((h) => [h.pid, h.app])).toEqual([
      [2001, 'iTerm'],
      [2002, 'iTerm'],
      [2003, 'iTerm'],
      [2004, undefined],
      [2005, undefined],
    ])
  })

  test('a long command line is cut whole characters at a time, and controls become ?', () => {
    const fx = '/work/wt-a'
    // The emoji is two UTF-16 units across the cut.
    const long = `node ${'x'.repeat(ARGS_MAX - 7)}😀 tail`
    const ps = fakeTable(` 1 0 /sbin/launchd\n 7 1 ${long}\n 8 1 node a\u001b[31mb\u202ec\n`)
    const lsof = canned(() => ({
      stdout: ['p7', 'cnode', `n${fx}`, 'p8', 'cnode', `n${fx}`, ''].join('\n'),
    }))
    const [cut, controls] = defaultProcessProbe({ lsof, ps }).holders(fx)
    expect(cut!.args).toBe(`node ${'x'.repeat(ARGS_MAX - 7)}😀…`)
    expect([...cut!.args!]).toHaveLength(ARGS_MAX)
    expect(controls!.args).toBe('node a?[31mb?c')
  })

  test('a specific name is kept even when the command line was read', () => {
    expect(describeHolder({ pid: 5, command: 'vim', args: 'vim notes.md', app: 'kitty' })).toBe(
      'vim (pid 5, in kitty)',
    )
    expect(describeHolder({ pid: 5, command: 'node', args: '' })).toBe('node (pid 5)')
  })

  test('the app is the nearest one up the chain, and the chain ends at pid 1 or a loop', () => {
    const rows = new Map(
      [
        { pid: 1, ppid: 0, command: '/Applications/Fake.app/Contents/MacOS/Fake' },
        { pid: 10, ppid: 1, command: 'tmux new -s work' },
        { pid: 11, ppid: 10, command: '-zsh' },
        { pid: 12, ppid: 11, command: 'node x.js' },
        { pid: 20, ppid: 21, command: 'a' },
        { pid: 21, ppid: 20, command: 'b' },
        { pid: 30, ppid: 1, command: 'node y.js' },
        { pid: 40, ppid: 1, command: 'SCREEN -S work' },
        { pid: 41, ppid: 40, command: 'bash' },
      ].map((r) => [r.pid, r]),
    )
    expect(appOf(12, rows)).toBe('tmux')
    expect(appOf(20, rows)).toBeUndefined()
    expect(appOf(99, rows)).toBeUndefined()
    // The walk stops before pid 1, though pid 1 here is an app.
    expect(appOf(30, rows)).toBeUndefined()
    // GNU screen names its server `SCREEN`.
    expect(appOf(41, rows)).toBe('screen')
  })

  test('only the program path names an app, not an argument that holds a bundle path', () => {
    const rows = new Map(
      [
        { pid: 10, ppid: 1, command: '/Applications/iTerm.app/Contents/MacOS/iTerm2' },
        { pid: 11, ppid: 10, command: '/bin/zsh /Applications/Foo.app/Contents/Resources/run.sh' },
        { pid: 12, ppid: 11, command: 'node x.js' },
      ].map((r) => [r.pid, r]),
    )
    expect(appOf(11, rows)).toBe('iTerm')
    expect(appOf(12, rows)).toBe('iTerm')
    // Even where the program path is known whole.
    expect(appOf(12, rows, new Map([[11, '/bin/zsh']]))).toBe('iTerm')
  })

  test("an app's own program is not in it; a helper in its bundle is", () => {
    const rows = new Map(
      [
        { pid: 10, ppid: 1, command: '/Applications/Cursor.app/Contents/MacOS/Cursor' },
        {
          pid: 11,
          ppid: 10,
          command:
            '/Applications/Cursor.app/Contents/Frameworks/Cursor Helper.app/Contents/MacOS/Cursor Helper',
        },
        { pid: 20, ppid: 1, command: 'kitty' },
        { pid: 21, ppid: 20, command: 'kitty +kitten ssh' },
      ].map((r) => [r.pid, r]),
    )
    const programs = new Map([[11, rows.get(11)!.command]])
    expect(appOf(10, rows, programs)).toBeUndefined()
    expect(appOf(11, rows, programs)).toBe('Cursor')
    expect(appOf(21, rows)).toBeUndefined()
  })
})

describe('no raw child_process', () => {
  test('AC-7: nothing in src spawns a process except through the command seam', () => {
    const src = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src')
    for (const name of readdirSync(src).filter((f) => f.endsWith('.ts'))) {
      expect(readFileSync(join(src, name), 'utf-8'), name).not.toMatch(/child_process/)
    }
  })
})
