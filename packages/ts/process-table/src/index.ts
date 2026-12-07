/**
 * `readProcessTable`: one read of the operating system's process table, and of what the system
 * knows about single processes: the terminal, the start time, the environment, the working
 * folder and the exact arguments.
 *
 * It only reads. On Linux everything but the table comes from `/proc`; on macOS from `ps` and
 * `lsof`. Windows is not read. See `docs/planning/research/prior-art.md` for what each source
 * gives and what no source gives.
 */

import { readFileSync, readlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'

import { resolveRunner, runFailed, type CommandRunner } from '@osdlc/command-seam'

/** Options for {@link readProcessTable}. All but `timeoutMs` are for tests. */
export interface ProcessTableOptions {
  /** How long one `ps` or `lsof` call may take before it is stopped. Default 15 seconds. */
  timeoutMs?: number | undefined
  /** Default `process.platform`. */
  platform?: NodeJS.Platform | undefined
  /** Runs `ps`. */
  ps?: CommandRunner | undefined
  /** Runs `lsof` (macOS: the working folder of each process). */
  lsof?: CommandRunner | undefined
  /** Reads a text file, or null when it cannot be read. Default `readFileSync`. */
  readText?: ((path: string) => string | null) | undefined
  /** Reads a symbolic link, or null. Default `readlinkSync` (Linux: `/proc/<pid>/cwd`). */
  readLink?: ((path: string) => string | null) | undefined
}

/** One process of the table. */
export interface ProcessRow {
  pid: number
  /** The process that started it. */
  ppid: number
  /**
   * The command line as `ps` prints it: the arguments joined by spaces. An argument that held
   * a space cannot be told from two; {@link ProcessTable.argv} says what is known exactly.
   */
  command: string
}

/** What is known exactly about a process's arguments. */
export interface ProcessArgv {
  /** The first argument (the program), whole even when it holds a space. */
  first: string
  /** Every argument, where the system keeps them apart (Linux), else null (macOS). */
  argv: string[] | null
  /**
   * The arguments as well as they are known: `argv` where there is one, else `first` followed
   * by the rest of the row's command line split at spaces.
   */
  words: string[]
  /** The terminal device, such as `/dev/ttys012`, or null for none. */
  tty: string | null
}

/** What is read about one process beyond its row. */
export interface ProcessDetails {
  /** The terminal device, such as `/dev/ttys012` or `/dev/pts/3`, or null for none. */
  tty: string | null
  /**
   * When the process started, in milliseconds since the epoch, or null when it could not be
   * read. To the second on macOS, to a hundredth of a second on Linux. With the pid it tells a
   * process from a later one that got the same pid.
   */
  startedMs: number | null
  /**
   * The environment, or null when it could not be read: another user's process, and on macOS
   * a program that ships with the system. On macOS it is rebuilt from `NAME=value` joined by
   * spaces, so a value that holds text shaped like ` NAME=` is cut there.
   */
  env: Record<string, string> | null
}

/**
 * One read of the process table. Its methods read more about the processes they are given,
 * which are pids of `rows`: `argv` and `details` leave out a pid the table did not have.
 */
export interface ProcessTable {
  /** Every process, by pid, in the order the table gave them. */
  rows: ReadonlyMap<number, ProcessRow>
  /**
   * What is known exactly about the arguments of each process. One that has gone, or whose
   * row no longer starts with its program, is left out.
   */
  argv(pids: readonly number[]): Map<number, ProcessArgv>
  /**
   * The terminal, start time and environment of each process. One that has gone, or that
   * replaced itself with another program since the table was read, is left out.
   */
  details(pids: readonly number[]): Map<number, ProcessDetails>
  /** The working folder of each process. One whose folder could not be read is left out. */
  cwds(pids: readonly number[]): Map<number, string>
}

/**
 * Argv for `ps`: every process with its parent and full command line, and on Linux its
 * terminal. macOS resolves a terminal's name slowly for a whole table, so there it is read
 * for the processes asked about ({@link psDetailsArgv}).
 *
 * @experimental the commands change when a better source is found.
 */
export function psProcessTableArgv(platform: NodeJS.Platform): string[] {
  return ['-A', '-ww', '-o', platform === 'darwin' ? 'pid=,ppid=,args=' : 'pid=,ppid=,tty=,args=']
}

/**
 * Argv for `ps` on macOS: the terminal, the start time and the command line of each process,
 * followed by its environment (`-E`; only the caller's own processes show one). `-x` saves
 * `ps` a pass over the whole table.
 *
 * @experimental the commands change when a better source is found.
 */
export function psDetailsArgv(pids: readonly number[]): string[] {
  return ['-x', '-E', '-ww', '-o', 'pid=,tty=,lstart=,args=', '-p', pids.join(',')]
}

/**
 * Argv for `ps` on macOS: the terminal of each process and its first argument, whole even when
 * it holds a space.
 *
 * @experimental the commands change when a better source is found.
 */
export function psFirstArgArgv(pids: readonly number[]): string[] {
  return ['-x', '-ww', '-o', 'pid=,tty=,comm=', '-p', pids.join(',')]
}

/**
 * Argv for `lsof` on macOS: the working folder of each process, one field per line.
 *
 * @experimental the commands change when a better source is found.
 */
export function lsofCwdArgv(pids: readonly number[]): string[] {
  return ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn']
}

/**
 * The words of a command line as `ps` printed it. An argument that held a space is split:
 * `ps` does not mark it.
 */
export function commandWords(command: string): string[] {
  return command.split(/\s+/).filter((word) => word !== '')
}

/** A terminal as `ps` names it (`ttys012`, `pts/3`) as a device path; none is `??` or `?`. */
function ttyPath(name: string): string | null {
  return /^[?-]+$/.test(name) ? null : `/dev/${name}`
}

/**
 * Parses {@link psProcessTableArgv}'s output: the rows, and each one's terminal where the table
 * call reads it (Linux). A line that is not in the format is left out.
 */
function parseProcessTable(
  stdout: string,
  platform: NodeJS.Platform,
): { rows: Map<number, ProcessRow>; ttys: Map<number, string | null> } {
  const rows = new Map<number, ProcessRow>()
  const ttys = new Map<number, string | null>()
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m === null) continue
    const row = { pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }
    if (platform === 'darwin') {
      rows.set(row.pid, row)
      continue
    }
    const withTty = /^(\S+)\s+(.*)$/.exec(row.command)
    if (withTty === null) continue
    rows.set(row.pid, { ...row, command: withTty[2]! })
    ttys.set(row.pid, ttyPath(withTty[1]!))
  }
  return { rows, ttys }
}

/** Parses {@link lsofCwdArgv}'s output: `p<pid>` then `n<path>` for each process. */
function parseLsofCwd(stdout: string): Map<number, string> {
  const cwds = new Map<number, string>()
  let pid: number | null = null
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid !== null) cwds.set(pid, line.slice(1))
  }
  return cwds
}

/**
 * An environment `ps -E` printed as `NAME=value` joined by spaces. A value runs to the next
 * ` NAME=`, so one that holds a space is read whole unless it also holds something shaped
 * like an assignment. The first of two values for a name is kept.
 */
function parsePsEnvironment(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  const name = /(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g
  let open: { name: string; from: number } | null = null
  const close = (to: number): void => {
    if (open !== null && !(open.name in env)) env[open.name] = text.slice(open.from, to)
  }
  for (let m = name.exec(text); m !== null; m = name.exec(text)) {
    close(m.index)
    open = { name: m[1]!, from: name.lastIndex }
  }
  close(text.trimEnd().length)
  return env
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * What `ps -o lstart=` prints under `TZ=UTC`, such as `Sun Dec  6 07:05:09 2026`, in
 * milliseconds since the epoch; null for any other text. The fields are read one by one:
 * what `Date.parse` makes of text that is not ISO 8601 is the engine's choice.
 */
function lstartMs(text: string): number | null {
  const m =
    /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(text)
  const month = m === null ? -1 : MONTHS.indexOf(m[1]!)
  if (m === null || month < 0) return null
  return Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]))
}

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readLinkOrNull(path: string): string | null {
  try {
    return readlinkSync(path)
  } catch {
    return null
  }
}

/** `pid` and the rest of each line that starts with a pid. */
function pidLines(stdout: string): Array<[number, string]> {
  return stdout.split('\n').flatMap((line) => {
    const m = /^\s*(\d+) (.*)$/.exec(line)
    return m === null ? [] : [[Number(m[1]), m[2]!] as [number, string]]
  })
}

/**
 * Reads the process table, read-only. Null when it could not be read: `ps` failed or is not
 * there, and on a platform other than macOS and Linux. Never throws.
 *
 * The table is read once. The methods of the result read more about the processes they are
 * given, at the time they are called, so a process can have gone in between.
 */
export function readProcessTable(opts: ProcessTableOptions = {}): ProcessTable | null {
  const platform = opts.platform ?? process.platform
  if (platform !== 'darwin' && platform !== 'linux') return null
  const ps = resolveRunner('ps', opts.ps)
  const readText = opts.readText ?? readTextOrNull
  const readLink = opts.readLink ?? readLinkOrNull
  // In the C locale (cron, launchd, `LANG=C`) macOS `ps` writes each non-ASCII byte as `M-x`
  // and `lsof` as `\xNN`, so a value or a folder with one would not be read back. `TZ` makes
  // `lstart` a UTC time.
  const run = {
    cwd: tmpdir(),
    timeoutMs: opts.timeoutMs ?? 15_000,
    env: { LC_ALL: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8', TZ: 'UTC' },
  }
  /**
   * Stdout of a command that may exit nonzero and still print (one pid of several has gone).
   * Output that was cut short is not read: its last line is part of a line.
   */
  const lenient = (runner: CommandRunner, argv: string[]): string => {
    try {
      const res = runner.run(argv, run)
      return res.neverExited === true || res.outputIncomplete === true ? '' : res.stdout
    } catch {
      return ''
    }
  }

  let table: ReturnType<typeof parseProcessTable>
  try {
    const res = ps.run(psProcessTableArgv(platform), run)
    // A table cut short at the runner's cap is not the table.
    if (runFailed(res)) return null
    table = parseProcessTable(res.stdout, platform)
  } catch {
    return null
  }
  const { rows, ttys } = table
  /**
   * The command line the table showed for `pid`, when a process whose first argument is now
   * `first` can still be that one; else null. A row that does not start with the program is a
   * process that replaced itself, or another one that got the pid.
   */
  const rowOf = (pid: number, first: string): string | null => {
    const command = rows.get(pid)?.command
    return command !== undefined && command.startsWith(first) ? command : null
  }

  return {
    rows,
    argv(pids) {
      const exact = new Map<number, ProcessArgv>()
      if (pids.length === 0) return exact
      const put = (pid: number, first: string, argv: string[] | null, tty: string | null) => {
        const command = rowOf(pid, first)
        if (command === null) return
        const words = argv ?? [first, ...commandWords(command.slice(first.length))]
        exact.set(pid, { first, argv, words, tty })
      }
      if (platform === 'linux') {
        for (const pid of pids) {
          // NUL-separated arguments, with a NUL after the last.
          const argv = readText(`/proc/${pid}/cmdline`)?.replace(/\0$/, '').split('\0')
          const first = argv?.[0]
          if (argv === undefined || first === undefined || first === '') continue
          put(pid, first, argv, ttys.get(pid) ?? null)
        }
        return exact
      }
      for (const [pid, rest] of pidLines(lenient(ps, psFirstArgArgv(pids)))) {
        const m = /^\s*(\S+)\s+(.*)$/.exec(rest)
        if (m !== null) put(pid, m[2]!, null, ttyPath(m[1]!))
      }
      return exact
    },
    cwds(pids) {
      if (pids.length === 0) return new Map()
      if (platform !== 'linux') {
        return parseLsofCwd(lenient(resolveRunner('lsof', opts.lsof), lsofCwdArgv(pids)))
      }
      const cwds = new Map<number, string>()
      for (const pid of pids) {
        const cwd = readLink(`/proc/${pid}/cwd`)
        if (cwd !== null) cwds.set(pid, cwd)
      }
      return cwds
    },
    details(pids) {
      const details = new Map<number, ProcessDetails>()
      if (pids.length === 0) return details
      if (platform === 'linux') {
        // Seconds since the epoch at boot. A process's start is counted from it.
        const boot = /^btime\s+(\d+)$/m.exec(readText('/proc/stat') ?? '')?.[1]
        for (const pid of pids) {
          // The 22nd field is the start, in clock ticks (a hundredth of a second) since boot.
          // The second is the program's name in brackets, and can hold a space or a bracket.
          const stat = readText(`/proc/${pid}/stat`)
          // Any user can read it while the process is there.
          if (stat === null) continue
          // A program that is not the row's is another process: nothing on it is trusted.
          const first = readText(`/proc/${pid}/cmdline`)?.split('\0')[0] ?? ''
          if (rowOf(pid, first) === null) continue
          const ticks = stat.slice(stat.lastIndexOf(')') + 1).split(' ')[20]
          const startedMs =
            boot === undefined || ticks === undefined || !/^\d+$/.test(ticks)
              ? null
              : Number(boot) * 1000 + Number(ticks) * 10
          // NUL-separated `NAME=value` entries, so a value is exact whatever it holds.
          const entries = readText(`/proc/${pid}/environ`)?.split('\0')
          const env =
            entries === undefined
              ? null
              : Object.fromEntries(
                  entries.flatMap((e) => {
                    const eq = e.indexOf('=')
                    return eq > 0 ? [[e.slice(0, eq), e.slice(eq + 1)]] : []
                  }),
                )
          details.set(pid, { tty: ttys.get(pid) ?? null, startedMs, env })
        }
        return details
      }
      for (const [pid, rest] of pidLines(lenient(ps, psDetailsArgv(pids)))) {
        const m = /^\s*(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(rest)
        const command = rows.get(pid)?.command
        // The environment follows the command line. A line that no longer starts with it is a
        // process that replaced itself between the two reads: nothing on it is trusted.
        if (m === null || command === undefined || !m[3]!.startsWith(command)) continue
        const env = parsePsEnvironment(m[3]!.slice(command.length))
        details.set(pid, {
          tty: ttyPath(m[1]!),
          startedMs: lstartMs(m[2]!),
          // `ps` prints no environment for another user's process.
          env: Object.keys(env).length === 0 ? null : env,
        })
      }
      return details
    },
  }
}
