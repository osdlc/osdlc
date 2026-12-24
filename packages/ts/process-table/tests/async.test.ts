/**
 * `readProcessTableAsync`: the same results as `readProcessTable` from the same sources, an
 * event loop that keeps running, and a signal that stops the reads.
 */
import { setTimeout as delay } from 'node:timers/promises'

import { asAsync, type AsyncCommandRunner, type CommandRunner } from '@osdlc/command-seam'
import { describe, expect, test } from 'vitest'

import {
  lsofCwdArgv,
  psDetailsArgv,
  psFirstArgArgv,
  psProcessTableArgv,
  readProcessTable,
  readProcessTableAsync,
  type ProcessTableOptions,
} from '../src/index.ts'

const LSTART = 'Sun Dec  6 07:05:09 2026'

/** Sync options as async ones, over the same fakes. */
const asyncly = ({ ps, lsof, ...rest }: ProcessTableOptions) => ({
  ...rest,
  ...(ps && { ps: asAsync(ps) }),
  ...(lsof && { lsof: asAsync(lsof) }),
})

/** A macOS machine with one process of each kind, and every call made to it. */
function mac() {
  const calls: unknown[] = []
  const answer = (tool: string, of: (argv: string[]) => string): CommandRunner => ({
    run(argv, { cwd, env, timeoutMs }) {
      calls.push([tool, argv, cwd, env, timeoutMs])
      // Nonzero, as when one pid of several has gone. The table call alone must succeed.
      return { exitCode: argv[0] === '-A' ? 0 : 1, stdout: of(argv), stderr: '' }
    },
  })
  const options: ProcessTableOptions = {
    platform: 'darwin',
    timeoutMs: 60_000,
    ps: answer('ps', (argv) => {
      if (argv[0] === '-A') return '  501 1 /My App/tool --x a\n  502 1 sh run.sh\n'
      if (argv.includes('pid=,tty=,comm=')) return '501 ttys001 /My App/tool\n502 ?? node\n'
      return `501 ttys001 ${LSTART} /My App/tool --x a HOME=/Users/é\n502 ?? ${LSTART} node x\n`
    }),
    lsof: answer('lsof', () => 'p501\nfcwd\nn/work/é\n'),
  }
  return { options, calls }
}

/** A Linux machine of `count` processes, from pid 1. */
function linux(count: number, onRead: () => void = () => {}): ProcessTableOptions {
  const pids = Array.from({ length: count }, (_, i) => i + 1)
  return {
    platform: 'linux',
    ps: {
      run: () => ({
        exitCode: 0,
        stdout: pids.map((pid) => `${pid} 1 pts/3 node a b`).join('\n'),
        stderr: '',
      }),
    },
    readText(path) {
      onRead()
      if (path === '/proc/stat') return 'btime 1800000000\n'
      if (path.endsWith('/cmdline')) return 'node\0a b\0'
      if (path.endsWith('/environ')) return 'HOME=/home/me\0'
      return `1 (node) S ${'0 '.repeat(18)}5000 1`
    },
    readLink: (path) => `/work${path}`,
  }
}

describe('the same results as the sync read', () => {
  test('on macOS, from the same commands', async () => {
    const pids = [501, 502, 999]
    const sync = mac()
    const expected = readProcessTable(sync.options)!
    const other = mac()
    const table = (await readProcessTableAsync(asyncly(other.options)))!

    expect([...table.rows]).toEqual([...expected.rows])
    expect([...(await table.argv(pids))]).toEqual([...expected.argv(pids)])
    expect([...(await table.details(pids))]).toEqual([...expected.details(pids)])
    expect([...(await table.cwds(pids))]).toEqual([...expected.cwds(pids)])

    expect((await table.details(pids)).get(501)?.env).toEqual({ HOME: '/Users/é' })
    expect(expected.details(pids).size).toBe(1)
    expect(other.calls).toEqual(sync.calls)
    expect(other.calls.map((call) => (call as unknown[])[1])).toEqual([
      psProcessTableArgv('darwin'),
      psFirstArgArgv(pids),
      psDetailsArgv(pids),
      lsofCwdArgv(pids),
      psDetailsArgv(pids),
    ])
  })

  test('on Linux', async () => {
    const pids = [1, 2, 999]
    const expected = readProcessTable(linux(2))!
    const table = (await readProcessTableAsync(asyncly(linux(2))))!
    expect([...table.rows]).toEqual([...expected.rows])
    expect([...(await table.argv(pids))]).toEqual([...expected.argv(pids)])
    expect([...(await table.details(pids))]).toEqual([...expected.details(pids)])
    expect([...(await table.cwds(pids))]).toEqual([...expected.cwds(pids)])
    expect((await table.details(pids)).size).toBe(2)
  })

  test('null when ps fails, throws, or is cut short, and on Windows', async () => {
    const read = (ps: AsyncCommandRunner) => readProcessTableAsync({ platform: 'darwin', ps })
    const stdout = '1 0 x\n'
    expect(await read({ run: async () => ({ exitCode: 1, stdout, stderr: '' }) })).toBeNull()
    expect(
      await read({
        run: async () => ({ exitCode: 0, stdout, stderr: '', outputIncomplete: true }),
      }),
    ).toBeNull()
    expect(await read({ run: () => Promise.reject(new Error('gone')) })).toBeNull()
    expect(
      await read({
        run: () => {
          throw new Error('gone')
        },
      }),
    ).toBeNull()
    expect(await readProcessTableAsync({ platform: 'win32' })).toBeNull()
  })

  test('a later command that fails gives nothing, and asking about no process runs none', async () => {
    let calls = 0
    const table = (await readProcessTableAsync({
      platform: 'darwin',
      ps: {
        run: async () => {
          if (calls++ > 0) throw new Error('gone')
          return { exitCode: 0, stdout: '501 1 node', stderr: '' }
        },
      },
      lsof: {
        run: async () => ({
          exitCode: 1,
          stdout: 'p501\nn/cut',
          stderr: '',
          neverExited: true,
          reason: 'timeout',
        }),
      },
    }))!
    expect((await table.argv([])).size + (await table.details([])).size).toBe(0)
    expect(calls).toBe(1)
    expect((await table.argv([501])).size).toBe(0)
    expect((await table.details([501])).size).toBe(0)
    expect((await table.cwds([501])).size).toBe(0)
  })
})

describe('the event loop', () => {
  /** Takes `ms`, as a read of `/proc` on a busy machine can. */
  const busy = (ms: number) => () => {
    const until = performance.now() + ms
    while (performance.now() < until);
  }

  test('runs between slices of a long read of /proc', async () => {
    const table = (await readProcessTableAsync(asyncly(linux(20, busy(2)))))!
    let turns = 0
    const timer = setInterval(() => turns++, 1)
    const pids = [...table.rows.keys()]
    const read = table.details(pids)
    // The list is the caller's, to change while the read goes on.
    pids.length = 0
    expect((await read).size).toBe(20)
    clearInterval(timer)
    expect(turns).toBeGreaterThan(2)
  })

  test('runs as often when many reads go on at once', async () => {
    // The turns of the event loop in which a file was read.
    const readIn = new Set<number>()
    let turn = 0
    const wait = busy(2)
    const options = linux(30, () => {
      readIn.add(turn)
      wait()
    })
    const table = (await readProcessTableAsync(asyncly(options)))!
    let reading = true
    const count = (): void => {
      turn++
      if (reading) setImmediate(count)
    }
    setImmediate(count)
    const all = await Promise.all([...table.rows.keys()].map((pid) => table.argv([pid])))
    reading = false
    expect(all.map((known) => known.size)).toEqual(all.map(() => 1))
    // 60 ms of reads. With a slice for each they would all run in one turn.
    expect(readIn.size).toBeGreaterThan(3)
  })

  test('a short read does not wait for a long one that started before it', async () => {
    const table = (await readProcessTableAsync(asyncly(linux(50, busy(1)))))!
    const done: string[] = []
    await Promise.all([
      table.details([...table.rows.keys()]).then(() => done.push('long')),
      table.cwds([1]).then(() => done.push('short')),
    ])
    expect(done).toEqual(['short', 'long'])
  })

  test.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
    'runs while the real ps does',
    async () => {
      let turns = 0
      const timer = setInterval(() => turns++, 1)
      const table = await readProcessTableAsync()
      clearInterval(timer)
      expect(table?.rows.get(process.pid)?.ppid).toBe(process.ppid)
      expect(turns).toBeGreaterThan(0)
    },
  )
})

describe('the signal', () => {
  test('one that has fired runs nothing', async () => {
    const { options, calls } = mac()
    expect(
      await readProcessTableAsync({ ...asyncly(options), signal: AbortSignal.abort() }),
    ).toBeNull()
    expect(calls).toEqual([])
  })

  test('reaches the running command, and what it printed is not used', async () => {
    const stop = new AbortController()
    const seen: Array<AbortSignal | undefined> = []
    const { options, calls } = mac()
    const { ps, lsof } = asyncly(options)
    const table = (await readProcessTableAsync({
      platform: 'darwin',
      ps,
      // It does not heed the signal, and answers after it.
      lsof: {
        async run(argv, o) {
          seen.push(o.signal)
          await delay(20)
          return lsof!.run(argv, o)
        },
      },
      signal: stop.signal,
    }))!
    const cwds = table.cwds([501])
    stop.abort()
    expect((await cwds).size).toBe(0)
    expect(seen).toEqual([stop.signal])
    // Nor does a later call run anything.
    const before = calls.length
    expect((await table.details([501])).size).toBe(0)
    expect(calls).toHaveLength(before)
  })

  test('stops a read of /proc, which keeps what it had', async () => {
    const stop = new AbortController()
    let reads = 0
    const options = linux(1_000, () => {
      reads++
      if (reads === 3) stop.abort()
      const until = performance.now() + 1
      while (performance.now() < until);
    })
    const table = (await readProcessTableAsync({ ...asyncly(options), signal: stop.signal }))!
    const known = await table.argv([...table.rows.keys()])
    expect(known.size).toBe(reads)
    expect(known.size).toBeGreaterThanOrEqual(3)
    expect(known.size).toBeLessThan(1_000)
  })
})
