/**
 * `readProcessTable` against this machine: its own process, and one child started with a
 * known folder, environment and arguments. macOS and Linux; needs `ps`, and `lsof` on macOS.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { readProcessTable } from '../src/index.ts'

const supported = process.platform === 'darwin' || process.platform === 'linux'

test.skipIf(supported)('null where the table is not read', () => {
  expect(readProcessTable()).toBeNull()
})

describe.skipIf(!supported)('this machine', () => {
  // A space and a non-ASCII letter in each: what a joined, C-locale read gets wrong.
  const NOTE = 'two words é'
  const SCRIPT = 'setInterval(() => {}, 1000)'
  let dir: string
  let child: ChildProcess
  let before: number

  beforeAll(async () => {
    // The system reports the folder with links resolved (`/private/var/…` on macOS).
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'process table é ')))
    before = Date.now()
    child = spawn(process.execPath, ['-e', SCRIPT, 'an argument'], {
      cwd: dir,
      env: { PATH: process.env['PATH'] ?? '', PROCESS_TABLE_LIVE: NOTE },
      stdio: 'ignore',
    })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  })

  afterAll(() => {
    child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })

  test('the table has this process and its child', () => {
    const table = readProcessTable()!
    expect(table.rows.get(process.pid)?.ppid).toBe(process.ppid)
    const row = table.rows.get(child.pid!)
    expect(row?.ppid).toBe(process.pid)
    expect(row?.command).toContain('an argument')
  })

  test('details: the start time and the environment of the child', () => {
    const table = readProcessTable()!
    const details = table.details([child.pid!]).get(child.pid!)
    expect(details).toBeDefined()
    // To the second on macOS; on Linux counted from a boot time in whole seconds.
    expect(details!.startedMs).toBeGreaterThan(before - 2_000)
    expect(details!.startedMs).toBeLessThan(Date.now() + 2_000)
    expect(details!.env?.['PROCESS_TABLE_LIVE']).toBe(NOTE)
    expect(details!.tty === null || details!.tty.startsWith('/dev/')).toBe(true)
  })

  test('cwds: the folder the child runs in', () => {
    const table = readProcessTable()!
    expect(table.cwds([child.pid!]).get(child.pid!)).toBe(dir)
  })

  test('argv: the program whole, and every argument where the system keeps them apart', () => {
    const table = readProcessTable()!
    const argv = table.argv([child.pid!]).get(child.pid!)
    expect(argv?.first).toBe(process.execPath)
    if (process.platform === 'linux') {
      expect(argv?.argv).toEqual([process.execPath, '-e', SCRIPT, 'an argument'])
      expect(argv?.words).toEqual(argv?.argv)
    } else {
      expect(argv?.argv).toBeNull()
      // The argument that holds a space comes back as two words.
      expect(argv?.words.slice(-2)).toEqual(['an', 'argument'])
    }
  })

  test('the table is read when TMPDIR names a folder that is not there', () => {
    const before = process.env['TMPDIR']
    process.env['TMPDIR'] = join(dir, 'missing')
    try {
      expect(readProcessTable()?.rows.has(process.pid)).toBe(true)
      // `lsof` on macOS too.
      expect(readProcessTable()?.cwds([child.pid!]).get(child.pid!)).toBe(dir)
    } finally {
      if (before === undefined) delete process.env['TMPDIR']
      else process.env['TMPDIR'] = before
    }
  })

  // Run and seen on Linux alone, so it is asked there alone.
  test.runIf(process.platform === 'linux')('the ps that read the table is in it', () => {
    const rows = [...readProcessTable()!.rows.values()]
    const ps = rows.filter((row) => row.ppid === process.pid && row.command.startsWith('ps '))
    expect(ps.length).toBeGreaterThan(0)
  })

  test.runIf(process.platform === 'linux')('a deleted working folder is marked', async () => {
    const gone = realpathSync(mkdtempSync(join(tmpdir(), 'process-table-gone-')))
    const inside = spawn(process.execPath, ['-e', SCRIPT], { cwd: gone, stdio: 'ignore' })
    try {
      await new Promise<void>((resolve, reject) => {
        inside.once('spawn', resolve)
        inside.once('error', reject)
      })
      rmSync(gone, { recursive: true })
      expect(readProcessTable()!.cwds([inside.pid!]).get(inside.pid!)).toBe(`${gone} (deleted)`)
    } finally {
      inside.kill('SIGKILL')
      rmSync(gone, { recursive: true, force: true })
    }
  })

  test('a process that has gone is left out', () => {
    const table = readProcessTable()!
    // Above any pid either system gives out (99,998 on macOS, 4,194,304 on Linux).
    const gone = 2 ** 30
    expect(table.details([gone]).size).toBe(0)
    expect(table.argv([gone]).size).toBe(0)
    expect(table.cwds([gone]).size).toBe(0)
  })
})
