/**
 * `listHarnessProcesses`: the harness processes running on this machine, whatever started
 * them. A person's own `claude` in a plain terminal is listed beside the sessions a host
 * opened, so a supervisor does not open a second session for work already in hand.
 *
 * It only reads: the process table (`ps`), each harness process's working folder (`lsof` on
 * macOS, `/proc` on Linux) and environment, and the file a harness keeps per process. Nothing
 * here can send to, focus or close a process. What is a harness process, where its file is
 * and which flag carries a session id are `@osdlc/detect-harness`'s and `@osdlc/agent-call`'s
 * to know. See `docs/planning/research/harness-processes.md` for what each harness shows.
 */

import { readFileSync, readlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'

import { sessionIdFromArgv } from '@osdlc/agent-call'
import { resolveRunner, type CommandRunner } from '@osdlc/command-seam'
import {
  LOCATIONS,
  harnessOfCommand,
  processRecordPath,
  type BuiltinHarnessId,
} from '@osdlc/detect-harness'

import {
  SESSION_ID_ENV,
  quietRun,
  type FoundSession,
  type HarnessProcess,
  type Host,
  type SessionListing,
} from './contract.ts'
import { isRecord, nonEmptyString, parseJsonOrNull } from './util.ts'

/**
 * What {@link listHarnessProcesses} returns.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export interface HarnessProcessListing {
  /** Every harness process found, in process-table order. */
  processes: HarnessProcess[]
  /**
   * Whether the process table was read in full. False on Windows, and when `ps` failed: a
   * harness may then be running and not listed. A working folder or an environment that could
   * not be read leaves `cwd` null or the pane unmatched, and does not change this.
   */
  complete: boolean
  /**
   * The listing of each host asked, by host name: what its `list` part returned, with
   * `processes` on every session whose pane could be matched.
   */
  hosts: Record<string, SessionListing>
}

/**
 * Options for {@link listHarnessProcesses}. Everything but `hosts` is for tests.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export interface ListHarnessProcessesOptions {
  /**
   * Hosts whose panes a process may run in. Each one that is available and has the `list`
   * part is asked once, and a process found in one of its panes carries the host's name and
   * the pane's handle.
   */
  hosts?: readonly Host[]
  /** Default `process.platform`. */
  platform?: NodeJS.Platform
  /** Runs `ps`. */
  ps?: CommandRunner
  /** Runs `lsof` (macOS: the working folder of each process). */
  lsof?: CommandRunner
  /** Reads a text file, or null when it cannot be read. Default `readFileSync`. */
  readText?: (path: string) => string | null
  /** Reads a symbolic link, or null. Default `readlinkSync` (Linux: `/proc/<pid>/cwd`). */
  readLink?: (path: string) => string | null
  /** The home of a process whose environment could not be read. Default `os.homedir()`. */
  home?: string
  /** The environment of a process whose own could not be read. Default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>
}

/** One line of the process table. */
interface ProcessRow {
  pid: number
  ppid: number
  /** The command line as `ps` prints it: the arguments joined by spaces. */
  command: string
  /** The terminal device, where the table call reads it (Linux). */
  tty: string | null
}

/** What is read about one process beyond its table row. */
interface Details {
  /** Its terminal device, such as `/dev/ttys012`, or null for none. */
  tty: string | null
  /** When it started, in milliseconds since the epoch, or null when not read. */
  startedMs: number | null
  /** Its environment, or null when that could not be read (another user's process). */
  env: Record<string, string> | null
}

/** What is known exactly about a command line that the table shows joined into one string. */
interface Exact {
  /** The first argument, whole. */
  first: string
  /** Every argument, where the platform keeps them apart (Linux), else null. */
  argv: string[] | null
  tty: string | null
}

/** A harness process picked out of the table. */
interface Found {
  row: ProcessRow
  harness: BuiltinHarnessId
  argv: string[]
}

/** A listed pane a process can be placed in. */
interface Pane {
  host: string
  handle: string
  tty: string | null
}

/**
 * Argv for `ps`: every process with its parent and full command line, and on Linux its
 * terminal. macOS resolves a terminal's name slowly for a whole table, so there it is read
 * for the harness processes alone ({@link psDetailsArgv}).
 */
export function psProcessTableArgv(platform: NodeJS.Platform): string[] {
  return ['-A', '-ww', '-o', platform === 'darwin' ? 'pid=,ppid=,args=' : 'pid=,ppid=,tty=,args=']
}

/**
 * Argv for `ps` on macOS: the terminal, the start time and the command line of each process,
 * followed by its environment (`-E`; only the caller's own processes show one). `-x` saves
 * `ps` a pass over the whole table.
 */
export function psDetailsArgv(pids: readonly number[]): string[] {
  return ['-x', '-E', '-ww', '-o', 'pid=,tty=,lstart=,args=', '-p', pids.join(',')]
}

/**
 * Argv for `ps` on macOS: the terminal of each process and its first argument, whole even when
 * it holds a space.
 */
export function psFirstArgArgv(pids: readonly number[]): string[] {
  return ['-x', '-ww', '-o', 'pid=,tty=,comm=', '-p', pids.join(',')]
}

/** Argv for `lsof` on macOS: the working folder of each process, one field per line. */
export function lsofCwdArgv(pids: readonly number[]): string[] {
  return ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn']
}

/** A terminal as `ps` names it (`ttys012`, `pts/3`) as a device path; none is `??` or `?`. */
function ttyPath(name: string): string | null {
  return /^[?-]+$/.test(name) ? null : `/dev/${name}`
}

/** Parses {@link psProcessTableArgv}'s output. A line that is not in the format is left out. */
function parseProcessTable(stdout: string, platform: NodeJS.Platform): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>()
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (m === null) continue
    const row = { pid: Number(m[1]), ppid: Number(m[2]), command: m[3]!, tty: null }
    if (platform === 'darwin') {
      rows.set(row.pid, row)
      continue
    }
    const withTty = /^(\S+)\s+(.*)$/.exec(row.command)
    if (withTty !== null) {
      rows.set(row.pid, { ...row, tty: ttyPath(withTty[1]!), command: withTty[2]! })
    }
  }
  return rows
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

/** The words of a command line. An argument that held a space is split: `ps` does not mark it. */
function words(command: string): string[] {
  return command.split(/\s+/).filter((word) => word !== '')
}

/**
 * The harness processes running on this machine, read-only. Each has its harness, pid, working
 * folder, terminal, the harness's own conversation id where it can be read, and the session id
 * it was opened for when this package opened it. With `hosts`, a process that runs in a pane
 * one of them lists also has that host's name and the pane's handle, and each listed session
 * has the `processes` in its pane, so the two listings can be merged without counting a
 * session twice.
 *
 * macOS and Linux. On Windows, and when `ps` fails, `complete` is false and no process is
 * listed. Never throws.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export function listHarnessProcesses(
  opts: ListHarnessProcessesOptions = {},
): HarnessProcessListing {
  const platform = opts.platform ?? process.platform
  const hosts = listHosts(opts.hosts ?? [])
  // A host that marks its panes in the environment, and was listed.
  const marks = (opts.hosts ?? []).flatMap((h) =>
    h.paneEnv !== undefined && hosts[h.name] !== undefined
      ? [{ host: h.name, env: h.paneEnv }]
      : [],
  )
  const unread: HarnessProcessListing = { processes: [], complete: false, hosts }
  if (platform !== 'darwin' && platform !== 'linux') return unread

  const reader = processReader(platform, opts)
  const table = reader.table()
  if (table === null) return unread
  const found = harnessRows(table, reader)
  const marking = new Set(marks.map((m) => m.host))
  if (found.length === 0) {
    return { processes: [], complete: true, hosts: withProcesses(hosts, marking, []) }
  }

  // The environment of an ancestor is read only to follow a host's mark up to its pane.
  const pids = found.map((f) => f.row.pid)
  const details = reader.details(marks.length === 0 ? pids : withAncestors(pids, table), table)
  const cwds = reader.cwds(pids)
  const panes = paneIndex(hosts)

  const processes = found.map(({ row, harness, argv }): HarnessProcess => {
    const own = details.get(row.pid)
    const tty = own?.tty ?? null
    const pane =
      (tty === null ? undefined : panes.byTty.get(tty)) ??
      paneOfMark(row.pid, tty, marks, details, table, panes.byHandle) ??
      paneOfAncestor(row.pid, tty, table, panes.byPid)
    return {
      harness,
      pid: row.pid,
      ppid: row.ppid,
      cwd: cwds.get(row.pid) ?? null,
      tty,
      conversationId:
        recordedConversationId(harness, row.pid, own, opts) ?? sessionIdFromArgv(harness, argv),
      sessionId: nonEmptyString(own?.env?.[SESSION_ID_ENV]),
      ...(pane === undefined ? {} : { host: pane.host, handle: pane.handle }),
    }
  })
  // A mark is in the environment. With one process's unread, "no harness in this pane" is not known.
  const everyEnvRead = pids.every((pid) => details.get(pid)?.env != null)
  const marked = everyEnvRead ? marking : new Set<string>()
  return { processes, complete: true, hosts: withProcesses(hosts, marked, processes) }
}

/** The listing of each host that is available and has the `list` part, by host name. */
function listHosts(hosts: readonly Host[]): Record<string, SessionListing> {
  const listings: Record<string, SessionListing> = {}
  for (const host of hosts) {
    if (host.list === undefined) continue
    const unlisted = { sessions: [], complete: false }
    try {
      if (!host.available()) continue
      const listing: unknown = host.list()
      // A host of your own may not keep to the contract.
      listings[host.name] =
        isRecord(listing) && Array.isArray(listing['sessions'])
          ? (listing as unknown as SessionListing)
          : unlisted
    } catch {
      listings[host.name] = unlisted
    }
  }
  return listings
}

/** The reads of the process table and of single processes, for one platform. */
function processReader(platform: NodeJS.Platform, opts: ListHarnessProcessesOptions) {
  const ps = resolveRunner('ps', opts.ps)
  const readText = opts.readText ?? readTextOrNull
  const readLink = opts.readLink ?? readLinkOrNull
  // In the C locale (cron, launchd, `LANG=C`) macOS `ps` writes each non-ASCII byte as `M-x`
  // and `lsof` as `\xNN`, so a session id or a folder with one would not be read back. `TZ`
  // makes `lstart` a UTC time.
  const run = {
    cwd: tmpdir(),
    timeoutMs: 15_000,
    env: { LC_ALL: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8', TZ: 'UTC' },
  }
  /** Stdout of a command that may exit nonzero and still print (one pid of several has gone). */
  const lenient = (runner: CommandRunner, argv: string[]): string => {
    try {
      const res = runner.run(argv, run)
      return res.neverExited === true ? '' : res.stdout
    } catch {
      return ''
    }
  }
  const pidLines = (stdout: string): Array<[number, string]> =>
    stdout.split('\n').flatMap((line) => {
      const m = /^\s*(\d+) (.*)$/.exec(line)
      return m === null ? [] : [[Number(m[1]), m[2]!] as [number, string]]
    })

  return {
    /** Every process, or null when the table could not be read. */
    table(): Map<number, ProcessRow> | null {
      const stdout = quietRun(ps, psProcessTableArgv(platform), run)
      return stdout === null ? null : parseProcessTable(stdout, platform)
    },
    /** What is known exactly about the command line of each process. One that has gone is left out. */
    exact(pids: readonly number[], table: Map<number, ProcessRow>): Map<number, Exact> {
      const exact = new Map<number, Exact>()
      if (platform === 'linux') {
        for (const pid of pids) {
          // NUL-separated arguments, with a NUL after the last.
          const argv = readText(`/proc/${pid}/cmdline`)?.replace(/\0$/, '').split('\0')
          const first = argv?.[0]
          if (argv === undefined || first === undefined || first === '') continue
          exact.set(pid, { first, argv, tty: table.get(pid)?.tty ?? null })
        }
        return exact
      }
      for (const [pid, rest] of pidLines(lenient(ps, psFirstArgArgv(pids)))) {
        const m = /^\s*(\S+)\s+(.*)$/.exec(rest)
        if (m !== null) exact.set(pid, { first: m[2]!, argv: null, tty: ttyPath(m[1]!) })
      }
      return exact
    },
    /** The working folder of each process: `/proc/<pid>/cwd` on Linux, `lsof` on macOS. */
    cwds(pids: readonly number[]): Map<number, string> {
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
    /** The terminal, start time and environment of each process. */
    details(pids: readonly number[], table: Map<number, ProcessRow>): Map<number, Details> {
      const details = new Map<number, Details>()
      if (platform === 'linux') {
        // Seconds since the epoch at boot. A process's start is counted from it.
        const boot = /^btime\s+(\d+)$/m.exec(readText('/proc/stat') ?? '')?.[1]
        for (const pid of pids) {
          // The 22nd field is the start, in clock ticks (a hundredth of a second) since boot.
          // The second is the program's name in brackets, and can hold a space or a bracket.
          const stat = readText(`/proc/${pid}/stat`)
          const ticks = stat?.slice(stat.lastIndexOf(')') + 1).split(' ')[20]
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
          details.set(pid, { tty: table.get(pid)?.tty ?? null, startedMs, env })
        }
        return details
      }
      for (const [pid, rest] of pidLines(lenient(ps, psDetailsArgv(pids)))) {
        const m = /^\s*(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(rest)
        const command = table.get(pid)?.command
        // The environment follows the command line. A line that no longer starts with it is a
        // process that replaced itself between the two reads: nothing on it is trusted.
        if (m === null || command === undefined || !m[3]!.startsWith(command)) continue
        const started = Date.parse(`${m[2]} UTC`)
        const env = parsePsEnvironment(m[3]!.slice(command.length))
        details.set(pid, {
          tty: ttyPath(m[1]!),
          startedMs: Number.isNaN(started) ? null : started,
          // `ps` prints no environment for another user's process.
          env: Object.keys(env).length === 0 ? null : env,
        })
      }
      return details
    },
  }
}

/** The most words of a command line tried as a program path that holds spaces. */
const MAX_PATH_WORDS = 8

/** Whether a command line whose first argument is `first` could be a harness's, session or not. */
function namesHarness(first: string, rest: readonly string[]): boolean {
  return harnessOfCommand([first, ...rest]) !== null || harnessOfCommand([first]) !== null
}

/**
 * The harness processes in the table. `ps` joins the arguments with spaces, which hides two
 * things: where a program path that holds a space ends (`…/Application Support/…/claude`), and
 * whether the word after the program is a subcommand or the start of a prompt
 * (`claude update` and `claude "update the changelog"`). A row either could change is settled
 * by what is known exactly about it ({@link settled}).
 */
function harnessRows(
  table: Map<number, ProcessRow>,
  reader: ReturnType<typeof processReader>,
): Found[] {
  const found = new Map<number, Found>()
  const unsure: ProcessRow[] = []
  for (const row of table.values()) {
    const argv = words(row.command)
    const [first, ...rest] = argv
    if (first === undefined) continue
    const spaced = row.command.startsWith('/') && rest.length > 0
    const harness = harnessOfCommand(argv)
    if (harness !== null && !spaced) {
      found.set(row.pid, { row, harness, argv })
      continue
    }
    const couldBe =
      namesHarness(first, rest) ||
      (spaced &&
        argv
          .slice(0, MAX_PATH_WORDS)
          .some((_, n) => n > 0 && namesHarness(argv.slice(0, n + 1).join(' '), argv.slice(n + 1))))
    if (couldBe) unsure.push(row)
  }
  if (unsure.length > 0) {
    const exact = reader.exact(
      unsure.map((row) => row.pid),
      table,
    )
    for (const row of unsure) {
      const known = exact.get(row.pid)
      const hit = known === undefined ? null : settled(row, known)
      if (hit !== null) found.set(row.pid, hit)
    }
  }
  // Table order.
  return [...table.keys()].flatMap((pid) => found.get(pid) ?? [])
}

/**
 * Which harness session a row is, or null, from what is known exactly about its command line.
 * With every argument known (Linux) that is `harnessOfCommand`'s answer. With the first
 * argument alone (macOS) the rest is still words, and a row that names a subcommand which runs
 * no session is taken for a session started with a prompt when it {@link readsAsPrompt}.
 */
function settled(row: ProcessRow, known: Exact): Found | null {
  if (known.argv !== null) {
    const harness = harnessOfCommand(known.argv)
    return harness === null ? null : { row, harness, argv: known.argv }
  }
  if (!row.command.startsWith(known.first)) return null
  const argv = [known.first, ...words(row.command.slice(known.first.length))]
  const harness =
    harnessOfCommand(argv) ??
    (readsAsPrompt(argv, known.tty) ? harnessOfCommand([known.first]) : null)
  return harness === null ? null : { row, harness, argv }
}

/**
 * Whether a command line whose second word is a subcommand's name reads as a prompt that
 * starts with that word: the process is on a terminal, at least two more words follow, and
 * none of them is a flag. `claude update the changelog` does; `claude mcp serve`,
 * `opencode serve --port 4096` and a background `codex app-server daemon run` do not.
 */
function readsAsPrompt(argv: readonly string[], tty: string | null): boolean {
  return tty !== null && argv.length >= 4 && !argv.slice(2).some((word) => word.startsWith('-'))
}

/** `pids` and every process above them, the first process of the machine left out. */
function withAncestors(pids: readonly number[], table: Map<number, ProcessRow>): number[] {
  const all = new Set<number>()
  for (const pid of pids) {
    for (let at: number | undefined = pid; at !== undefined && at > 1 && !all.has(at);) {
      all.add(at)
      at = table.get(at)?.ppid
    }
  }
  return [...all]
}

/**
 * The listed panes by terminal, by process id, and by host and handle. A pane without a handle
 * cannot be named, so it is left out. So is a dead pane: nothing runs in it, and the terminal
 * it had may by now be another's.
 */
function paneIndex(hosts: Record<string, SessionListing>): {
  byTty: Map<string, Pane>
  byPid: Map<number, Pane>
  byHandle: Map<string, Pane>
} {
  const byTty = new Map<string, Pane>()
  const byPid = new Map<number, Pane>()
  const byHandle = new Map<string, Pane>()
  for (const [host, listing] of Object.entries(hosts)) {
    for (const s of listing.sessions) {
      if (typeof s.handle !== 'string' || !s.alive) continue
      const pane = { host, handle: s.handle, tty: s.tty ?? null }
      byHandle.set(handleKey(host, s.handle), pane)
      if (pane.tty !== null && !byTty.has(pane.tty)) byTty.set(pane.tty, pane)
      if (typeof s.pid === 'number' && !byPid.has(s.pid)) byPid.set(s.pid, pane)
    }
  }
  return { byTty, byPid, byHandle }
}

function handleKey(host: string, handle: string): string {
  return `${host}\0${handle}`
}

/**
 * The pane a host's mark places the process in. Everything started from a pane inherits its
 * mark, a multiplexer's server and the panes of that server included, and those are not the
 * host's pane. So the mark is followed up to the topmost process that carries it, the pane's
 * own, and the process is in the pane when it is on that process's terminal or has none.
 */
function paneOfMark(
  pid: number,
  tty: string | null,
  marks: ReadonlyArray<{ host: string; env: string }>,
  details: Map<number, Details>,
  table: Map<number, ProcessRow>,
  byHandle: Map<string, Pane>,
): Pane | undefined {
  for (const mark of marks) {
    const value = details.get(pid)?.env?.[mark.env]
    const pane = value === undefined ? undefined : byHandle.get(handleKey(mark.host, value))
    if (pane === undefined) continue
    let top = pid
    const seen = new Set([pid])
    for (
      let up = table.get(top)?.ppid;
      up !== undefined && !seen.has(up) && details.get(up)?.env?.[mark.env] === value;
      up = table.get(top)?.ppid
    ) {
      seen.add(up)
      top = up
    }
    const paneTty = details.get(top)?.tty ?? null
    if (paneTty !== null && (tty === null || tty === paneTty)) return pane
  }
  return undefined
}

/**
 * The pane whose process is `pid` or the nearest one above it. A pane on another terminal
 * than the process is passed over: an app started from a pane is above every process in the
 * app's own terminals.
 */
function paneOfAncestor(
  pid: number,
  tty: string | null,
  table: Map<number, ProcessRow>,
  byPid: Map<number, Pane>,
): Pane | undefined {
  const seen = new Set<number>()
  for (let at: number | undefined = pid; at !== undefined && at > 0 && !seen.has(at);) {
    const pane = byPid.get(at)
    if (pane !== undefined && (pane.tty === null || tty === null || pane.tty === tty)) return pane
    seen.add(at)
    at = table.get(at)?.ppid
  }
  return undefined
}

/**
 * Each host's listing with `processes` on the sessions whose pane can be matched: one with a
 * `pid` or a `tty`, and every pane of a host in `marked`. The rest are returned as they came.
 */
function withProcesses(
  hosts: Record<string, SessionListing>,
  marked: ReadonlySet<string>,
  processes: readonly HarnessProcess[],
): Record<string, SessionListing> {
  const out: Record<string, SessionListing> = {}
  for (const [host, listing] of Object.entries(hosts)) {
    out[host] = {
      ...listing,
      sessions: listing.sessions.map((s): FoundSession => {
        const matchable =
          typeof s.handle === 'string' &&
          (typeof s.pid === 'number' || typeof s.tty === 'string' || marked.has(host))
        if (!matchable) return s
        return {
          ...s,
          processes: processes.filter((p) => p.host === host && p.handle === s.handle),
        }
      }),
    }
  }
  return out
}

/** How long before its process started a record may say it began and still be that process's. */
const RECORD_START_SLACK_MS = 5_000

/**
 * The conversation id in the file the harness keeps for the process, or null: the harness
 * keeps none, the file is not there yet (Claude Code writes it once the folder is trusted),
 * or it was left by an earlier process with the same pid. The file is looked for under the
 * process's own home and environment, which can move it (`CLAUDE_CONFIG_DIR`).
 */
function recordedConversationId(
  harness: BuiltinHarnessId,
  pid: number,
  own: Details | undefined,
  opts: ListHarnessProcessesOptions,
): string | null {
  const keys = LOCATIONS[harness].processRecord
  if (keys === undefined) return null
  const env = own?.env ?? null
  let path: string | null
  try {
    path = processRecordPath(harness, pid, {
      home: env?.['HOME'] ?? opts.home ?? homedir(),
      env: env ?? opts.env ?? process.env,
    })
  } catch {
    return null
  }
  const text = path === null ? null : (opts.readText ?? readTextOrNull)(path)
  const record = text === null ? null : parseJsonOrNull(text)
  if (!isRecord(record)) return null
  const wrote = record[keys.pidField]
  if (typeof wrote === 'number' && wrote !== pid) return null
  // A record began once its process had started. One from before is an earlier process's.
  const began = record[keys.startedField]
  const started = own?.startedMs ?? null
  if (typeof began === 'number' && started !== null && began < started - RECORD_START_SLACK_MS) {
    return null
  }
  return nonEmptyString(record[keys.idField])
}
