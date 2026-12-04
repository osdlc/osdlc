import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, test } from 'vitest'

import {
  type HeldLock,
  holderGone,
  processIdentity,
  processStartedAt,
  type PsRunner,
  sameProcess,
} from '../src/index.ts'

import { DEAD_PID } from './helpers.ts'

const roots: string[] = []
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

const BOOT_ID = '0b9a2c6e-5f4d-4e3b-9a1c-7d8e6f5a4b3c'

/** A fake `/proc`: `btime` in `/proc/stat`, a boot id, and one `stat` line per pid. */
function fakeProc(
  bootSeconds: number,
  stats: Record<number, string>,
  bootId: string | null = BOOT_ID,
  selfPid = process.pid,
): string {
  const root = mkdtempSync(join(tmpdir(), 'file-lock-proc-'))
  roots.push(root)
  writeFileSync(join(root, 'stat'), `cpu  1 2 3\nbtime ${bootSeconds}\nprocesses 9\n`)
  // `self` names this process, as in its own pid namespace.
  symlinkSync(String(selfPid), join(root, 'self'))
  mkdirSync(join(root, 'sys', 'kernel', 'random'), { recursive: true })
  if (bootId !== null)
    writeFileSync(join(root, 'sys', 'kernel', 'random', 'boot_id'), `${bootId}\n`)
  for (const [pid, line] of Object.entries(stats)) {
    mkdirSync(join(root, pid))
    writeFileSync(join(root, pid, 'stat'), line)
  }
  return root
}

/** A `/proc/<pid>/stat` line whose start time, field 22, is `ticks`. */
function statLine(pid: number, comm: string, ticks: number): string {
  // 19 fields (3-21) put ticks at field 22, then a few more.
  const middle = Array.from({ length: 19 }, (_, i) => (i === 0 ? 'S' : String(i)))
  return `${pid} (${comm}) ${middle.join(' ')} ${ticks} 1000 2000 3000\n`
}

/** A fake `ps` that records each call and prints `out`. */
function fakePs(
  out: string | null,
): PsRunner & { calls: [readonly string[], Record<string, string>][] } {
  const calls: [readonly string[], Record<string, string>][] = []
  const run: PsRunner = (args, env) => {
    calls.push([args, { ...env }])
    return out
  }
  return Object.assign(run, { calls })
}

const BOOT = 1_762_000_000 // 2025-11-01T12:26:40Z

describe('processStartedAt', () => {
  test('reads this process from the platform, close to its real start', () => {
    if (process.platform === 'win32') return
    const started = processStartedAt(process.pid)
    expect(started).not.toBeNull()
    const expected = Date.now() - process.uptime() * 1000
    expect(Math.abs(started! - expected)).toBeLessThan(5000)
    expect(started! % 1000).toBe(0)
  })

  test('on Linux, is boot time plus the start ticks, without running ps', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    const root = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) })
    const started = processStartedAt(42, { platform: 'linux', procRoot: root, ps })
    expect(started).toBe((BOOT + 123) * 1000)
    expect(ps.calls).toEqual([])
  })

  test('reads a command name that holds spaces and parentheses', () => {
    const root = fakeProc(BOOT, { 7: statLine(7, 'bash 2) (x', 500) })
    expect(processStartedAt(7, { platform: 'linux', procRoot: root })).toBe((BOOT + 5) * 1000)
  })

  test('on Linux, a pid with no /proc entry is gone', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    const root = fakeProc(BOOT, {})
    expect(processStartedAt(99, { platform: 'linux', procRoot: root, ps })).toBeNull()
    expect(ps.calls).toEqual([])
  })

  test('on Linux, a stat file that cannot be read falls back to ps', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    const root = fakeProc(BOOT, {})
    // Reading a directory fails with EISDIR, as EACCES under hidepid would.
    mkdirSync(join(root, '42', 'stat'), { recursive: true })
    expect(processStartedAt(42, { platform: 'linux', procRoot: root, ps })).toBe(
      Date.UTC(2026, 10, 1, 1, 30, 0),
    )
    expect(ps.calls).toHaveLength(1)
  })

  test('on Linux, a /proc it cannot parse falls back to ps', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    const root = fakeProc(BOOT, { 42: 'garbage\n' })
    expect(processStartedAt(42, { platform: 'linux', procRoot: root, ps })).toBe(
      Date.UTC(2026, 10, 1, 1, 30, 0),
    )
  })

  test('elsewhere, runs ps in UTC and the C locale and reads it as UTC', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    expect(processStartedAt(42, { platform: 'darwin', ps })).toBe(Date.UTC(2026, 10, 1, 1, 30, 0))
    expect(ps.calls).toEqual([[['-o', 'lstart=', '-p', '42'], { LC_ALL: 'C', TZ: 'UTC0' }]])
  })

  test('a ps that fails, or prints another locale, gives no start time', () => {
    expect(processStartedAt(42, { platform: 'darwin', ps: fakePs(null) })).toBeNull()
    expect(
      processStartedAt(42, { platform: 'darwin', ps: fakePs('So  1 Nov 01:30:00 2026') }),
    ).toBeNull()
  })

  test('the default ps, in UTC and the C locale, agrees with /proc on this machine', () => {
    if (process.platform !== 'linux') return
    // ps inherits this process's zone and language unless the call sets its own.
    const saved = { TZ: process.env['TZ'], LC_ALL: process.env['LC_ALL'] }
    process.env['TZ'] = 'America/New_York'
    process.env['LC_ALL'] = 'de_DE.UTF-8'
    try {
      expect(processStartedAt(process.pid, { platform: 'darwin' })).toBe(
        processStartedAt(process.pid),
      )
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    expect(processStartedAt(DEAD_PID, { platform: 'darwin' })).toBeNull()
  })

  test('Windows gives no start time and runs nothing', () => {
    const ps = fakePs('Sun Nov  1 01:30:00 2026\n')
    expect(processStartedAt(42, { platform: 'win32', ps })).toBeNull()
    expect(ps.calls).toEqual([])
  })

  test('a pid that is not a positive integer has no start time', () => {
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(processStartedAt(pid)).toBeNull()
  })
})

describe('sameProcess', () => {
  const STARTED = Date.parse('2026-11-01T08:30:00Z')
  const live = { alive: () => true, startedAt: () => STARTED }

  test('a dead pid is never the same process', () => {
    expect(sameProcess(DEAD_PID, '2026-11-01T08:30:00Z')).toBe(false)
    expect(sameProcess(42, STARTED, { ...live, alive: () => false })).toBe(false)
  })

  test('a process that started more than two seconds after the recorded instant is a reused pid', () => {
    expect(sameProcess(42, '2026-11-01T08:30:00Z', live)).toBe(true)
    expect(sameProcess(42, '2026-11-01T09:29:58.500+01:00', live)).toBe(true)
    expect(sameProcess(42, '2026-11-01T08:29:57Z', live)).toBe(false)
    expect(sameProcess(42, '2026-11-01T07:30:00Z', live)).toBe(false)
  })

  test('a process that started before the recorded instant is the holder: a reuser starts later', () => {
    // A writer that recorded when it took the lock, an hour into its run, keeps it.
    expect(sameProcess(42, '2026-11-01T09:30:00Z', live)).toBe(true)
  })

  test('toleranceMs widens the margin after an instant; the default stays two seconds', () => {
    const minutes = (n: number) => n * 60_000
    const wide = { ...live, toleranceMs: minutes(10) }
    // The default: two seconds, at the boundary and past it.
    expect(sameProcess(42, STARTED - 2000, live)).toBe(true)
    expect(sameProcess(42, STARTED - 2001, live)).toBe(false)
    expect(sameProcess(42, STARTED - 2000, { ...live, toleranceMs: undefined })).toBe(true)
    expect(sameProcess(42, STARTED - 2001, { ...live, toleranceMs: undefined })).toBe(false)
    // Ten minutes: a start within it matches, one beyond it does not.
    expect(sameProcess(42, STARTED - minutes(5), wide)).toBe(true)
    expect(sameProcess(42, STARTED - minutes(10), wide)).toBe(true)
    expect(sameProcess(42, STARTED - minutes(10) - 1, wide)).toBe(false)
    expect(sameProcess(42, `start:${STARTED - minutes(10)}`, wide)).toBe(true)
    expect(sameProcess(42, new Date(STARTED - minutes(11)).toISOString(), wide)).toBe(false)
  })

  test('a toleranceMs that is not a finite number of 0 or more is refused', () => {
    for (const toleranceMs of [
      Number.NaN,
      -1,
      -Infinity,
      Infinity,
      '600000' as unknown as number,
    ]) {
      expect(() => sameProcess(42, STARTED, { ...live, toleranceMs })).toThrow(RangeError)
      // Even for a dead pid: the option is wrong whatever the answer.
      expect(() => sameProcess(42, STARTED, { alive: () => false, toleranceMs })).toThrow(
        RangeError,
      )
    }
    expect(sameProcess(42, STARTED, { ...live, toleranceMs: 0 })).toBe(true)
    expect(sameProcess(42, STARTED - 1, { ...live, toleranceMs: 0 })).toBe(false)
  })

  test('toleranceMs does not widen the match of zoneless ps text', () => {
    // Seven minutes off every zone offset: a ten-minute tolerance would match it.
    const wide = { ...live, toleranceMs: 10 * 60_000 }
    expect(sameProcess(42, 'Sun Nov  1 08:37:00 2026', wide)).toBe(false)
    expect(sameProcess(42, 'Sun Nov  1 00:30:00 2026', wide)).toBe(true)
  })

  test('epoch seconds and ms match, as numbers or text', () => {
    for (const recorded of [STARTED, STARTED / 1000, String(STARTED), String(STARTED / 1000)]) {
      expect(sameProcess(42, recorded, live)).toBe(true)
    }
    expect(sameProcess(42, STARTED / 1000 - 3600, live)).toBe(false)
  })

  test('zoneless ps text matches in any real time zone, so its writer need not be known', () => {
    // 08:30Z as a UTC, a Los Angeles (UTC-8) and a Kathmandu (UTC+5:45) process printed it.
    for (const text of [
      'Sun Nov  1 08:30:00 2026',
      'Sun Nov  1 00:30:00 2026',
      'Sun Nov  1 14:15:00 2026',
    ]) {
      expect(sameProcess(42, text, live)).toBe(true)
    }
    // Seven minutes off is no zone's offset, and twenty hours is past any.
    expect(sameProcess(42, 'Sun Nov  1 08:37:00 2026', live)).toBe(false)
    expect(sameProcess(42, 'Mon Nov  2 04:30:00 2026', live)).toBe(false)
  })

  test('the repeated hour of a daylight-saving fall-back cannot make a live owner look gone', () => {
    // 01:30 local on 2026-11-01 in New York is either 05:30Z or 06:30Z; both are zone offsets.
    const started = { alive: () => true, startedAt: () => Date.UTC(2026, 10, 1, 6, 30, 0) }
    expect(sameProcess(42, 'Sun Nov  1 01:30:00 2026', started)).toBe(true)
  })

  test('when either start time cannot be read, the owner cannot be ruled out', () => {
    for (const recorded of ['2026-11-01', 'So  1 Nov 01:30:00 2026', 'soon', '', 0, -5]) {
      expect(sameProcess(42, recorded, live)).toBe(true)
    }
    expect(sameProcess(42, '2026-11-01T09:30:00Z', { ...live, startedAt: () => null })).toBe(true)
  })

  test('this process matches its own start time, as an instant and as local ps text', () => {
    if (process.platform === 'win32') return
    const started = processStartedAt(process.pid)!
    expect(sameProcess(process.pid, new Date(started).toISOString())).toBe(true)
    expect(sameProcess(process.pid, started - 3_600_000)).toBe(false)
    const local = new Date(started)
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][local.getDay()]
    const month = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][local.getMonth()]
    const two = (n: number): string => String(n).padStart(2, '0')
    const text = `${day} ${month} ${String(local.getDate()).padStart(2, ' ')} ${two(local.getHours())}:${two(local.getMinutes())}:${two(local.getSeconds())} ${local.getFullYear()}`
    expect(sameProcess(process.pid, text)).toBe(true)
  })
})

describe('processIdentity', () => {
  test('on Linux, the boot id and start ticks, which no clock change moves', () => {
    const root = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) })
    expect(processIdentity(42, { platform: 'linux', procRoot: root })).toBe(
      `linux:${BOOT_ID}:12345`,
    )
    // The wall clock jumps forward an hour: boot time moves, the identity does not.
    const later = fakeProc(BOOT + 3600, { 42: statLine(42, 'node', 12_345) })
    expect(processIdentity(42, { platform: 'linux', procRoot: later })).toBe(
      `linux:${BOOT_ID}:12345`,
    )
    expect(processIdentity(99, { platform: 'linux', procRoot: root })).toBeNull()
  })

  test('a /proc for another pid namespace answers nothing, and ps is not asked', () => {
    // ps reads the same /proc, so it would describe the same foreign process.
    const ps = fakePs('Sun Nov  1 08:30:00 2026\n')
    const foreign = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) }, BOOT_ID, 1)
    const options = { platform: 'linux' as const, procRoot: foreign, ps }
    expect(processIdentity(42, options)).toBeNull()
    expect(processStartedAt(42, options)).toBeNull()
    expect(sameProcess(42, `linux:${BOOT_ID}:1`, { ...options, alive: () => true })).toBe(true)
    expect(ps.calls).toEqual([])
  })

  test('without a boot id, the identity falls back to the start time', () => {
    const root = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) }, null)
    expect(processIdentity(42, { platform: 'linux', procRoot: root })).toBe(
      `start:${(BOOT + 123) * 1000}`,
    )
  })

  test('elsewhere, the start time from ps', () => {
    const ps = fakePs('Sun Nov  1 08:30:00 2026\n')
    expect(processIdentity(42, { platform: 'darwin', ps })).toBe(
      `start:${Date.UTC(2026, 10, 1, 8, 30, 0)}`,
    )
    expect(processIdentity(42, { platform: 'win32', ps })).toBeNull()
  })

  test('this process matches its own identity', () => {
    if (process.platform === 'win32') return
    const me = processIdentity(process.pid)
    expect(me).not.toBeNull()
    expect(sameProcess(process.pid, me!)).toBe(true)
    if (process.platform === 'linux') expect(me).toMatch(/^linux:[0-9a-f-]{36}:\d+$/)
  })

  test('against a Linux identity: another boot, or a later start, is another process', () => {
    const root = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) })
    const options = { platform: 'linux' as const, procRoot: root, alive: () => true }
    expect(sameProcess(42, `linux:${BOOT_ID}:12345`, options)).toBe(true)
    // Started 3 s after the recorded holder: a reused pid.
    expect(sameProcess(42, `linux:${BOOT_ID}:12045`, options)).toBe(false)
    // Started one tick after the recorded holder: a reused pid, with no margin.
    expect(sameProcess(42, `linux:${BOOT_ID}:12344`, options)).toBe(false)
    // Started earlier than recorded: no reuser does, so it is the holder.
    expect(sameProcess(42, `linux:${BOOT_ID}:20000`, options)).toBe(true)
    // The holder's boot ended; whatever has pid 42 now is someone else.
    expect(sameProcess(42, 'linux:11111111-2222-3333-4444-555555555555:12345', options)).toBe(false)
  })

  test('toleranceMs does not change the check of a Linux identity', () => {
    const root = fakeProc(BOOT, { 42: statLine(42, 'node', 12_345) })
    const options = {
      platform: 'linux' as const,
      procRoot: root,
      alive: () => true,
      toleranceMs: 10 * 60_000,
    }
    expect(sameProcess(42, `linux:${BOOT_ID}:12345`, options)).toBe(true)
    // One tick, or 3 s, after the recorded holder is still a reused pid.
    expect(sameProcess(42, `linux:${BOOT_ID}:12344`, options)).toBe(false)
    expect(sameProcess(42, `linux:${BOOT_ID}:12045`, options)).toBe(false)
  })

  test('a Linux identity cannot be checked off Linux, so it rules nothing out', () => {
    expect(sameProcess(42, `linux:${BOOT_ID}:1`, { platform: 'darwin', alive: () => true })).toBe(
      true,
    )
  })
})

describe('holderGone with recorded start times', () => {
  type Owner = { pid?: number; startedAt?: string }
  const held = (content: Owner): HeldLock<Owner> => ({
    content,
    mtimeMs: 0,
    raw: JSON.stringify(content),
  })
  const STARTED = Date.UTC(2026, 10, 1, 8, 30, 0)
  const rule = holderGone<Owner>((c) => [{ pid: c.pid!, startedAt: c.startedAt }], {
    alive: () => true,
    startedAt: () => STARTED,
  })

  test('a live pid that started after the recorded holder is a reused pid: the lock is stale', () => {
    expect(rule(held({ pid: 42, startedAt: '2026-11-01T08:30:00Z' }))).toBe(false)
    expect(rule(held({ pid: 42, startedAt: '2026-11-01T06:00:00Z' }))).toBe(true)
  })

  test('toleranceMs passes through to sameProcess', () => {
    const recorded = '2026-11-01T08:25:00Z'
    expect(rule(held({ pid: 42, startedAt: recorded }))).toBe(true)
    const wide = holderGone<Owner>((c) => [{ pid: c.pid!, startedAt: c.startedAt }], {
      alive: () => true,
      startedAt: () => STARTED,
      toleranceMs: 10 * 60_000,
    })
    expect(wide(held({ pid: 42, startedAt: recorded }))).toBe(false)
    expect(wide(held({ pid: 42, startedAt: '2026-11-01T08:19:59Z' }))).toBe(true)
  })

  test('a toleranceMs that is not a finite number of 0 or more is refused when the rule is built', () => {
    for (const toleranceMs of [Number.NaN, -5000]) {
      expect(() => holderGone<Owner>((c) => [c.pid], { toleranceMs })).toThrow(RangeError)
    }
  })

  test('a holder recorded without a start time is judged on liveness alone', () => {
    expect(rule(held({ pid: 42 }))).toBe(false)
  })

  test('an entry with no numeric pid names no holder', () => {
    const loose = holderGone<Owner>(() => [{ pid: 'x' as unknown as number }, null, 'y'])
    expect(loose(held({}))).toBe(true)
  })
})
