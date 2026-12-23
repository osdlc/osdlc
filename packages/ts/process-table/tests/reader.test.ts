/**
 * `readProcessTable` over fake commands and files: what is parsed out of `ps`, `lsof` and
 * `/proc`, what is left out, and what a failure reads as.
 */
import { join } from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import type { CommandResult, CommandRunner } from '@osdlc/command-seam'

import {
  commandWords,
  lsofCwdArgv,
  psDetailsArgv,
  psFirstArgArgv,
  psProcessTableArgv,
  readProcessTable,
  type ProcessTableOptions,
} from '../src/index.ts'

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
/** When every fake process started, as `ps` prints it under `TZ=UTC`. */
const LSTART = 'Sun Dec  6 07:05:09 2026'

/** One process of the fake macOS machine. */
interface Proc {
  pid: number
  ppid: number
  /** `ttys001`, or absent for a process with no terminal. */
  tty?: string
  command: string
  /** What `ps -E` prints after the command line. Absent: no environment shown. */
  env?: string
  cwd?: string
  /** Its exact first argument, when that holds a space. */
  first?: string
  /** The command line the second read sees, when the process replaced itself. */
  later?: string
}

/** A macOS machine: `ps` and `lsof` answer from `procs`. */
function mac(procs: Proc[]): ProcessTableOptions & { calls: string[][]; envs: unknown[] } {
  const calls: string[][] = []
  const envs: unknown[] = []
  const of = (list: string): Proc[] => {
    const pids = list.split(',').map(Number)
    return procs.filter((p) => pids.includes(p.pid))
  }
  const ps: CommandRunner = {
    run(argv, o) {
      calls.push(['ps', ...argv])
      envs.push(o.env)
      if (argv[0] === '-A') {
        return ok(
          procs.map((p) => `${String(p.pid).padStart(5)} ${p.ppid} ${p.command}`).join('\n'),
        )
      }
      const asked = of(argv.at(-1)!)
      if (argv.includes('pid=,tty=,comm=')) {
        return ok(
          asked
            .map(
              (p) => `${p.pid} ${(p.tty ?? '??').padEnd(8)} ${p.first ?? p.command.split(' ')[0]}`,
            )
            .join('\n'),
        )
      }
      return ok(
        asked
          .map(
            (p) =>
              `${p.pid} ${(p.tty ?? '??').padEnd(8)} ${LSTART}     ${p.later ?? p.command}${p.env ?? ''}`,
          )
          .join('\n'),
      )
    },
  }
  const lsof: CommandRunner = {
    run(argv, o) {
      calls.push(['lsof', ...argv])
      envs.push(o.env)
      return ok(
        of(argv[4]!)
          .filter((p) => p.cwd !== undefined)
          .map((p) => `p${p.pid}\nfcwd\nn${p.cwd}`)
          .join('\n'),
      )
    },
  }
  return { platform: 'darwin', ps, lsof, calls, envs }
}

describe('the table', () => {
  test('every process with its parent and command line, in table order', () => {
    const opts = mac([
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 500, ppid: 1, command: '-zsh' },
      { pid: 501, ppid: 500, command: 'node  server.js --port 8080' },
    ])
    const table = readProcessTable(opts)!
    expect([...table.rows.values()]).toEqual([
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 500, ppid: 1, command: '-zsh' },
      { pid: 501, ppid: 500, command: 'node  server.js --port 8080' },
    ])
    expect(opts.calls).toEqual([['ps', ...psProcessTableArgv('darwin')]])
    // Under a UTF-8 locale (in the C locale macOS writes a non-ASCII byte as `M-x`) and in
    // UTC, which the start time is read in.
    expect(opts.envs).toEqual([{ LC_ALL: 'en_US.UTF-8', TZ: 'UTC' }])
  })

  test('null when ps fails or is not there, and on Windows', () => {
    const failing: CommandRunner = { run: () => ({ exitCode: 1, stdout: '', stderr: 'no' }) }
    expect(readProcessTable({ platform: 'darwin', ps: failing })).toBeNull()
    const throwing: CommandRunner = {
      run: () => {
        throw new Error('spawn ps ENOENT')
      },
    }
    expect(readProcessTable({ platform: 'linux', ps: throwing })).toBeNull()
    const never: CommandRunner = {
      run: () => ({ exitCode: 0, stdout: '1 0 x', stderr: '', neverExited: true }),
    }
    expect(readProcessTable({ platform: 'darwin', ps: never })).toBeNull()
    // Output cut short at the runner's cap is not the whole table.
    const cut: CommandRunner = {
      run: () => ({ exitCode: 0, stdout: '1 0 x\n2 1', stderr: '', outputIncomplete: true }),
    }
    expect(readProcessTable({ platform: 'darwin', ps: cut })).toBeNull()
    expect(readProcessTable({ platform: 'win32' })).toBeNull()
  })

  test('asking about no process runs nothing', () => {
    const opts = mac([{ pid: 1, ppid: 0, command: '/sbin/launchd' }])
    const table = readProcessTable(opts)!
    expect(table.argv([]).size).toBe(0)
    expect(table.details([]).size).toBe(0)
    expect(table.cwds([]).size).toBe(0)
    expect(opts.calls).toHaveLength(1)
  })

  test('commandWords splits a command line as ps printed it', () => {
    expect(commandWords('  node  server.js\t--port 8080 ')).toEqual([
      'node',
      'server.js',
      '--port',
      '8080',
    ])
    expect(commandWords('')).toEqual([])
    // `ps` prints a no-break space as it is, and never puts one between two arguments.
    expect(commandWords('open Screenshot\u202fPM.png a\u00a0b')).toEqual([
      'open',
      'Screenshot\u202fPM.png',
      'a\u00a0b',
    ])
  })

  test('every command runs in the temporary folder, or in / when that is not there', () => {
    const cwds: Array<string | undefined> = []
    const runner = (stdout: string): CommandRunner => ({
      run(_argv, o) {
        cwds.push(o.cwd)
        return ok(stdout)
      },
    })
    const read = () =>
      readProcessTable({ platform: 'darwin', ps: runner('  501 1 node'), lsof: runner('') })!.cwds([
        501,
      ])
    const folder = import.meta.dirname
    try {
      vi.stubEnv('TMPDIR', folder)
      read()
      vi.stubEnv('TMPDIR', join(folder, 'missing'))
      read()
      // A file is no folder to run in, even one that can be run.
      vi.stubEnv('TMPDIR', process.execPath)
      read()
    } finally {
      vi.unstubAllEnvs()
    }
    expect(cwds).toEqual([folder, folder, '/', '/', '/', '/'])
  })
})

describe('on macOS', () => {
  const HOME = ' HOME=/Users/me'

  test('details: the terminal, the start time and the environment', () => {
    const opts = mac([
      {
        pid: 501,
        ppid: 1,
        tty: 'ttys001',
        command: 'node server.js',
        env: `${HOME} NOTE=work item/42 é TERM=xterm HOME=/second`,
      },
      // Text on the command line that looks like a variable is not the environment.
      { pid: 502, ppid: 1, command: 'node --name NOTE=fake', env: HOME },
      // Another user's process: `ps` shows no environment.
      { pid: 503, ppid: 1, tty: 'ttys003', command: 'node' },
      // It replaced itself with another program between the two reads: nothing is trusted.
      { pid: 504, ppid: 1, tty: 'ttys004', command: 'sh run.sh', later: 'node x.js', env: HOME },
    ])
    const table = readProcessTable(opts)!
    const details = table.details([501, 502, 503, 504, 999])
    expect([...details]).toEqual([
      [
        501,
        {
          tty: '/dev/ttys001',
          startedMs: Date.parse(`${LSTART} UTC`),
          // A value runs to the next ` NAME=`, and the first value of a name is kept.
          env: { HOME: '/Users/me', NOTE: 'work item/42 é', TERM: 'xterm' },
        },
      ],
      [502, { tty: null, startedMs: Date.parse(`${LSTART} UTC`), env: { HOME: '/Users/me' } }],
      [503, { tty: '/dev/ttys003', startedMs: Date.parse(`${LSTART} UTC`), env: null }],
    ])
    expect(opts.calls[1]).toEqual(['ps', ...psDetailsArgv([501, 502, 503, 504, 999])])
  })

  test('details: any name is kept, and only a space before a name ends a value', () => {
    const opts = mac([
      {
        pid: 501,
        ppid: 1,
        command: 'node',
        env: ' constructor=a __proto__=b NOTE=x\u00a0Y=z toString=c toString=d LAST=e\u00a0  ',
      },
    ])
    const env = readProcessTable(opts)!.details([501]).get(501)?.env
    expect(Object.entries(env!)).toEqual([
      ['constructor', 'a'],
      ['__proto__', 'b'],
      ['NOTE', 'x\u00a0Y=z'],
      ['toString', 'c'],
      ['LAST', 'e\u00a0'],
    ])
  })

  test('a program whose name only starts the same is another program', () => {
    const opts = mac([
      { pid: 501, ppid: 1, command: 'nodemon x.js', first: 'node' },
      { pid: 502, ppid: 1, command: 'node', later: 'nodemon x.js', env: HOME },
    ])
    const table = readProcessTable(opts)!
    expect(table.argv([501]).size).toBe(0)
    expect(table.details([502]).size).toBe(0)
  })

  test('argv: the first argument whole, and the rest as words', () => {
    const app = '/Users/me/Library/Application Support/App/bin/tool'
    const opts = mac([
      { pid: 501, ppid: 1, tty: 'ttys001', command: `${app} --flag a b`, first: app },
      { pid: 502, ppid: 1, command: 'node server.js' },
    ])
    const table = readProcessTable(opts)!
    expect([...table.argv([501, 502, 999])]).toEqual([
      // The rest is the row's command line after the program, split at spaces.
      [501, { first: app, argv: null, words: [app, '--flag', 'a', 'b'], tty: '/dev/ttys001' }],
      [502, { first: 'node', argv: null, words: ['node', 'server.js'], tty: null }],
    ])
    expect(opts.calls[1]).toEqual(['ps', ...psFirstArgArgv([501, 502, 999])])
  })

  test('a no-break space that starts the program name, and a line separator, are kept', () => {
    const opts = mac([
      { pid: 501, ppid: 1, command: '\u00a0tool x', first: '\u00a0tool', env: HOME },
      { pid: 502, ppid: 1, command: 'node a\u2028b', env: `${HOME}\u2029x` },
    ])
    const table = readProcessTable(opts)!
    expect([...table.rows.values()].map((row) => row.command)).toEqual([
      '\u00a0tool x',
      'node a\u2028b',
    ])
    expect([...table.argv([501, 502]).values()].map((known) => known.words)).toEqual([
      ['\u00a0tool', 'x'],
      ['node', 'a\u2028b'],
    ])
    expect(table.details([501, 502]).get(501)?.env).toEqual({ HOME: '/Users/me' })
    expect(table.details([501, 502]).get(502)?.env).toEqual({ HOME: '/Users/me\u2029x' })
  })

  test('details: a long run of spaces in a value is read in no time', () => {
    const value = `a${' '.repeat(200_000)}b`
    const opts = mac([{ pid: 501, ppid: 1, command: 'node', env: ` X=${value} Y=1  ` }])
    const table = readProcessTable(opts)!
    const from = performance.now()
    expect(table.details([501]).get(501)?.env).toEqual({ X: value, Y: '1' })
    // A guard: `/ +$/`, the short way to trim the end, takes many seconds here.
    expect(performance.now() - from).toBeLessThan(2_000)
  })

  test('argv: a process whose first argument is empty is left out', () => {
    const opts = mac([{ pid: 501, ppid: 1, command: '--flag x', first: '' }])
    expect(readProcessTable(opts)!.argv([501]).size).toBe(0)
  })

  test('argv: a process that replaced itself since the table was read is left out', () => {
    const opts = mac([{ pid: 501, ppid: 1, command: 'sh run.sh', first: '/usr/bin/node' }])
    expect(readProcessTable(opts)!.argv([501]).size).toBe(0)
  })

  test('cwds: from lsof, under the same locale', () => {
    const opts = mac([
      { pid: 501, ppid: 1, command: 'node', cwd: '/work/projet é' },
      { pid: 502, ppid: 1, command: 'node' },
    ])
    const table = readProcessTable(opts)!
    expect([...table.cwds([501, 502])]).toEqual([[501, '/work/projet é']])
    expect(opts.calls[1]).toEqual(['lsof', ...lsofCwdArgv([501, 502])])
    expect(opts.envs[1]).toEqual({ LC_ALL: 'en_US.UTF-8', TZ: 'UTC' })
  })

  test('a start time that is not in the format is null, and each call gets the timeout', () => {
    const timeouts: Array<number | undefined> = []
    const ps: CommandRunner = {
      run(argv, o) {
        timeouts.push(o.timeoutMs)
        return ok(
          argv[0] === '-A'
            ? '  501 1 node\n  502 1 node'
            : `501 ttys001  Dim Déc  6 07:05:09 2026     node\n502 ttys002  ${LSTART}     node`,
        )
      },
    }
    const lsof: CommandRunner = {
      run(_argv, o) {
        timeouts.push(o.timeoutMs)
        return ok('')
      },
    }
    const table = readProcessTable({ platform: 'darwin', ps, lsof, timeoutMs: 60_000 })!
    const details = table.details([501, 502])
    expect(details.get(501)).toBeUndefined()
    expect(details.get(502)?.startedMs).toBe(Date.UTC(2026, 11, 6, 7, 5, 9))
    table.cwds([501])
    expect(timeouts).toEqual([60_000, 60_000, 60_000])

    const other: CommandRunner = {
      run: (argv) =>
        ok(argv[0] === '-A' ? '  501 1 node' : '501 ttys001  Sun Foo  6 07:05:09 2026     node'),
    }
    // A month it does not know: the process is there, its start is not known.
    expect(readProcessTable({ platform: 'darwin', ps: other })!.details([501]).get(501)).toEqual({
      tty: '/dev/ttys001',
      startedMs: null,
      env: null,
    })
    expect(timeouts).toHaveLength(3)
  })

  test('a command that fails or throws on a later read gives nothing, and does not throw', () => {
    let first = true
    const ps: CommandRunner = {
      run() {
        if (!first) throw new Error('gone')
        first = false
        return ok('  501 1 node')
      },
    }
    const lsof: CommandRunner = { run: () => ({ exitCode: 1, stdout: '', stderr: 'no' }) }
    const table = readProcessTable({ platform: 'darwin', ps, lsof })!
    expect(table.details([501]).size).toBe(0)
    expect(table.argv([501]).size).toBe(0)
    expect(table.cwds([501]).size).toBe(0)
  })
})

describe('on Linux', () => {
  const cmdline = (...argv: string[]) => [...argv, ''].join('\0')
  /** `/proc/<pid>/stat` with `ticks` as its 22nd field and a name that holds a space and a bracket. */
  const stat = (pid: number, ticks: number) =>
    `${pid} (no de) x) S 500 ${pid} ${pid} 34817 ${pid} 4194304 ${'0 '.repeat(10)}1 0 ${ticks} 1024 1`
  const linux = (table: string[], files: Record<string, string>, links = {}) => {
    const calls: string[][] = []
    const opts: ProcessTableOptions = {
      platform: 'linux',
      ps: {
        run: (argv) => {
          calls.push(argv)
          return ok(table.join('\n'))
        },
      },
      readText: (path) => files[path] ?? null,
      readLink: (path) => (links as Record<string, string>)[path] ?? null,
    }
    return { opts, calls }
  }

  test('the terminal comes with the table, and the rest from /proc with no other command', () => {
    const { opts, calls } = linux(
      [
        '  501   500 pts/3    node server.js a b',
        '  502     1 ?        node',
        '  503     1 pts/4    /home/me/my tools/tool',
      ],
      {
        '/proc/stat': 'cpu  1 2 3\nbtime 1800000000\nprocesses 9\n',
        '/proc/501/stat': stat(501, 5_000),
        '/proc/501/environ': ['HOME=/home/me', 'NOTE=a b=c é', 'EMPTY=', ''].join('\0'),
        '/proc/501/cmdline': cmdline('node', 'server.js', 'a b'),
        // Another user's process: its `stat` can be read, its environment cannot.
        '/proc/502/stat': 'not in the format',
        '/proc/503/cmdline': cmdline('/home/me/my tools/tool'),
      },
      { '/proc/501/cwd': '/work/a' },
    )
    const table = readProcessTable(opts)!
    expect([...table.rows.values()]).toEqual([
      { pid: 501, ppid: 500, command: 'node server.js a b' },
      { pid: 502, ppid: 1, command: 'node' },
      { pid: 503, ppid: 1, command: '/home/me/my tools/tool' },
    ])
    expect([...table.details([501, 502, 503])]).toEqual([
      [
        501,
        {
          tty: '/dev/pts/3',
          // 5,000 ticks of a hundredth of a second after boot.
          startedMs: 1_800_000_050_000,
          // Entries are NUL-separated, so a value is exact whatever it holds.
          env: { HOME: '/home/me', NOTE: 'a b=c é', EMPTY: '' },
        },
      ],
      [502, { tty: null, startedMs: null, env: null }],
      // 503 has no `stat`: it has gone, and is left out.
    ])
    expect([...table.argv([501, 502, 503])]).toEqual([
      // Every argument, with the one that holds a space whole.
      [
        501,
        {
          first: 'node',
          argv: ['node', 'server.js', 'a b'],
          words: ['node', 'server.js', 'a b'],
          tty: '/dev/pts/3',
        },
      ],
      [
        503,
        {
          first: '/home/me/my tools/tool',
          argv: ['/home/me/my tools/tool'],
          words: ['/home/me/my tools/tool'],
          tty: '/dev/pts/4',
        },
      ],
    ])
    expect([...table.cwds([501, 502])]).toEqual([[501, '/work/a']])
    expect(calls).toEqual([psProcessTableArgv('linux')])
  })

  test('a pid that is now another program, or that the table did not have, is left out', () => {
    const { opts } = linux(['  501   500 pts/3    node server.js'], {
      // The pid went to another process after the table was read.
      '/proc/501/cmdline': cmdline('/usr/bin/python3', 'job.py'),
      '/proc/501/stat': stat(501, 5_000),
      '/proc/501/environ': 'HOME=/home/other\0',
      // A process that started after the table was read.
      '/proc/777/cmdline': cmdline('node'),
      '/proc/777/stat': stat(777, 6_000),
    })
    const table = readProcessTable(opts)!
    expect(table.argv([501, 777]).size).toBe(0)
    expect(table.details([501, 777]).size).toBe(0)
  })

  test('a no-break space that starts the program name is part of it', () => {
    const { opts } = linux(['  501   500 ?        \u00a0tool x'], {
      '/proc/501/cmdline': cmdline('\u00a0tool', 'x'),
    })
    const table = readProcessTable(opts)!
    expect(table.rows.get(501)?.command).toBe('\u00a0tool x')
    expect(table.argv([501]).get(501)?.first).toBe('\u00a0tool')
  })

  test('a program whose name only starts the same is another program', () => {
    const { opts } = linux(['  501   500 ?        nodemon x.js', '  502   500 ?        node'], {
      '/proc/501/cmdline': cmdline('node', 'x.js'),
      '/proc/501/stat': stat(501, 5_000),
      '/proc/502/cmdline': cmdline('node'),
      '/proc/502/stat': stat(502, 5_000),
    })
    const table = readProcessTable(opts)!
    expect([...table.argv([501, 502]).keys()]).toEqual([502])
    expect([...table.details([501, 502]).keys()]).toEqual([502])
  })

  test('a process that exited, and that its parent has not collected, is left out', () => {
    const { opts } = linux(
      [
        '  501   500 ?        node',
        '  502   500 ?        [node] <defunct>',
        '    2     0 ?        [kthreadd]',
      ],
      Object.fromEntries(
        // All that is left of one, and all there is of a kernel thread, is its `stat`.
        [501, 502, 2].flatMap((pid) => [
          [`/proc/${pid}/cmdline`, ''],
          [`/proc/${pid}/stat`, stat(pid, 5_000)],
        ]),
      ),
    )
    const table = readProcessTable(opts)!
    // The row of the other two shows that they have no command line, so it still holds.
    expect([...table.details([501, 502, 2]).keys()]).toEqual([502, 2])
    expect(table.argv([501, 502, 2]).size).toBe(0)
  })

  test('the first of two values for a name is kept, as on macOS', () => {
    const { opts } = linux(['  501   500 ?        node'], {
      '/proc/501/cmdline': cmdline('node'),
      '/proc/501/stat': stat(501, 5_000),
      '/proc/501/environ': 'X=first\0X=second\0__proto__=p\0',
    })
    const env = readProcessTable(opts)!.details([501]).get(501)?.env
    expect(Object.entries(env!)).toEqual([
      ['X', 'first'],
      ['__proto__', 'p'],
    ])
  })
})
