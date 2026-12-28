/**
 * `listHarnessProcessesAsync`: the listing `listHarnessProcesses` gives, from the same commands,
 * with an event loop that keeps running, and a signal that stops the reads.
 */
import { setTimeout as delay } from 'node:timers/promises'

import { asAsync, spawnRunnerAsync, type AsyncCommandRunner } from '@osdlc/command-seam'
import { describe, expect, test } from 'vitest'

import type { Host } from '../src/contract.ts'
import { listHarnessProcessesAsync } from '../src/processes.ts'
import { harnessProcessesAsync, readSections } from './conformance.ts'

const LSTART = 'Sun Dec  6 07:05:09 2026'

/** A macOS machine with one claude. `calls` is the first argument of each command run. */
function machine() {
  const calls: string[] = []
  const answer = (of: (argv: string[]) => string): AsyncCommandRunner =>
    asAsync({
      run(argv) {
        calls.push(argv[0]!)
        return { exitCode: 0, stdout: of(argv), stderr: '' }
      },
    })
  return {
    calls,
    opts: {
      platform: 'darwin' as const,
      ps: answer((argv) =>
        argv[0] === '-A' ? '  501     1 claude\n' : `501 ttys001 ${LSTART} claude HOME=/h\n`,
      ),
      lsof: answer(() => 'p501\nfcwd\nn/work\n'),
      readText: () => null,
    },
  }
}

const NOTHING_KNOWN = { processes: [], complete: false, hosts: {} }

describe('listHarnessProcessesAsync', () => {
  const file = [...readSections().values()].find((f) => f.name === 'list_harness_processes')
  const cases = file?.suite.sections['list_harness_processes']?.cases ?? []

  test('the suite has cases to run', () => {
    expect(cases.length).toBeGreaterThan(0)
  })

  // Every case the sync call and the Rust crate answer, the commands run included.
  for (const c of cases) {
    test(`as the sync call: ${c.name}`, async () => {
      expect(await harnessProcessesAsync(c.input)).toEqual(c.expect)
    })
  }

  test('the event loop runs while a command does', async () => {
    const { opts } = machine()
    let ticks = 0
    const timer = setInterval(() => ticks++, 5)
    try {
      const { processes } = await listHarnessProcessesAsync({
        ...opts,
        lsof: {
          async run(argv, o) {
            // A real child process that takes its time.
            await spawnRunnerAsync(process.execPath).run(['-e', 'setTimeout(() => {}, 200)'], o)
            return opts.lsof.run(argv, o)
          },
        },
      })
      expect(processes.map((p) => [p.pid, p.cwd])).toEqual([[501, '/work']])
      expect(ticks).toBeGreaterThan(5)
    } finally {
      clearInterval(timer)
    }
  })

  test('an aborted signal stops the running command, and nothing is listed as known', async () => {
    const { opts } = machine()
    const stop = new AbortController()
    const began = performance.now()
    const listing = await listHarnessProcessesAsync({
      ...opts,
      lsof: {
        run(_argv, o) {
          setTimeout(() => stop.abort(), 50)
          return spawnRunnerAsync(process.execPath).run(['-e', 'setTimeout(() => {}, 30_000)'], o)
        },
      },
      signal: stop.signal,
    })
    expect(listing).toEqual(NOTHING_KNOWN)
    expect(performance.now() - began).toBeLessThan(10_000)
  })

  test('aborted during the table read: nothing more is run', async () => {
    const { opts, calls } = machine()
    const stop = new AbortController()
    const listing = listHarnessProcessesAsync({
      ...opts,
      ps: {
        // It does not heed the signal, and answers after it.
        async run(argv, o) {
          await delay(10)
          return opts.ps.run(argv, o)
        },
      },
      signal: stop.signal,
    })
    stop.abort()
    expect(await listing).toEqual(NOTHING_KNOWN)
    expect(calls).toEqual(['-A'])
  })

  test('with a signal already aborted, no command is run and no host is asked', async () => {
    const { opts, calls } = machine()
    let asked = 0
    const host = {
      name: 'mine',
      available: () => true,
      list: () => {
        asked++
        return { sessions: [], complete: true }
      },
    } as unknown as Host
    expect(
      await listHarnessProcessesAsync({ ...opts, hosts: [host], signal: AbortSignal.abort() }),
    ).toEqual(NOTHING_KNOWN)
    expect([asked, calls]).toEqual([0, []])
  })
})
