/**
 * `listHarnessProcesses`: the harness processes running on this machine, whatever started
 * them. A person's own `claude` in a plain terminal is listed beside the sessions a host
 * opened, so a supervisor does not open a second session for work already in hand.
 *
 * It only reads: the process table (`ps`), each harness process's working folder (`lsof` on
 * macOS, `/proc` on Linux) and environment, and the file a harness keeps per process. Nothing
 * here can send to, focus or close a process. See
 * `docs/planning/research/harness-processes.md` for what each harness shows.
 */

import { readFileSync, readlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'

import { ran, resolveRunner, type CommandRunner } from '@osdlc/command-seam'
import {
  HARNESS_PROCESS_NAMES,
  LOCATIONS,
  harnessOfCommand,
  resolveTemplate,
  type BuiltinHarnessId,
} from '@osdlc/detect-harness'

import {
  SESSION_ID_ENV,
  type FoundSession,
  type HarnessProcess,
  type Host,
  type SessionListing,
} from './contract.ts'
import { isRecord, nonEmptyString, parseJsonOrNull } from './util.ts'

/**
 * What {@link listHarnessProcesses} returns.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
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
 * Options for {@link listHarnessProcesses}. Everything but `hosts` and `listings` is for tests.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export interface ListHarnessProcessesOptions {
  /**
   * Hosts whose panes a process may run in. Each one that is available and has the `list`
   * part is asked once, and a process found in one of its panes carries the host's name and
   * the pane's handle.
   */
  hosts?: readonly Host[]
  /**
   * Listings already read, by host name, used in place of asking that host. One for a host
   * that is not in `hosts` is matched by `pid` and `tty` only.
   */
  listings?: Readonly<Record<string, SessionListing>>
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
  /** Default `os.homedir()`. */
  home?: string
  /** The environment that places a harness's own folder (`CLAUDE_CONFIG_DIR`). Default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>
}

/** One line of the process table. */
interface ProcessRow {
  pid: number
  ppid: number
  /** The terminal as `ps` names it (`ttys012`, `pts/3`), or null. */
  tty: string | null
  /** The command line as `ps` prints it. */
  command: string
}

/**
 * Argv for `ps`: every process, with its parent, terminal and full command line.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export function psProcessTableArgv(): string[] {
  return ['-A', '-ww', '-o', 'pid=,ppid=,tty=,args=']
}

/**
 * Argv for `ps` on macOS: the command line of each process, followed by its environment
 * (`-E`). Only the caller's own processes show one.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export function psEnvironmentArgv(pids: readonly number[]): string[] {
  return ['-E', '-ww', '-o', 'pid=,args=', '-p', pids.join(',')]
}

/**
 * Argv for `lsof` on macOS: the working folder of each process, one field per line.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export function lsofCwdArgv(pids: readonly number[]): string[] {
  return ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn']
}

/**
 * The locale `ps` and `lsof` run under. In the C locale (cron, launchd, `LANG=C`) macOS `ps`
 * writes each non-ASCII byte as `M-x` and `lsof` as `\xNN`, so a session id or a folder with
 * one would not be read back.
 */
function utf8Locale(platform: NodeJS.Platform): Record<string, string> {
  return { LC_ALL: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
}

/** Parses {@link psProcessTableArgv}'s output. A line that is not in the format is left out. */
function parseProcessTable(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (m === null) continue
    const tty = m[3]!
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      // No terminal is `??` on macOS and `?` on Linux.
      tty: /^[?-]+$/.test(tty) ? null : tty,
      command: m[4]!,
    })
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
 * The value of `name` in an environment `ps -E` printed as one line of `NAME=value` joined by
 * spaces. The value runs to the next ` NAME=`, so one that holds a space is read whole unless
 * it also holds something shaped like an assignment.
 */
function psEnvValue(environment: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}=(.*?)(?=\\s[A-Za-z_][A-Za-z0-9_]*=|$)`).exec(environment)
  return m === null ? null : nonEmptyString(m[1])
}

/** The variables read from a harness process's environment, by name. */
type ProcessEnv = Record<string, string>

/** The id flags of each harness: the next argument is the conversation the process opened. */
const CONVERSATION_FLAGS: Record<BuiltinHarnessId, readonly string[]> = {
  claude: ['--session-id', '--resume', '-r'],
  codex: [],
  cursor: ['--resume'],
  opencode: ['--session', '-s'],
  pi: ['--session-id'],
  antigravity: [],
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The conversation id on a harness's command line, or null: the value of an id flag, or the
 * id after `codex resume`. Claude Code and Codex ids are UUIDs, so anything else after their
 * flag (a session name, a prompt) is not taken. `--fork-session` starts a new conversation
 * from the one named, so the id there is not this process's.
 *
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export function conversationIdFromArgv(
  harness: BuiltinHarnessId,
  argv: readonly string[],
): string | null {
  if (argv.includes('--fork-session')) return null
  const uuidOnly = harness === 'claude' || harness === 'codex'
  const accept = (value: string | undefined): string | null =>
    value !== undefined && value !== '' && !value.startsWith('-') && (!uuidOnly || UUID.test(value))
      ? value
      : null
  if (harness === 'codex') return argv[1] === 'resume' ? accept(argv[2]) : null
  const flags = CONVERSATION_FLAGS[harness]
  for (const [i, arg] of argv.entries()) {
    if (i === 0) continue
    if (flags.includes(arg)) return accept(argv[i + 1])
    const eq = arg.indexOf('=')
    if (eq > 0 && flags.includes(arg.slice(0, eq))) return accept(arg.slice(eq + 1))
  }
  return null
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
 * @experimental the process table has been read on macOS only, and the file Claude Code keeps
 * per process is not documented.
 */
export function listHarnessProcesses(
  opts: ListHarnessProcessesOptions = {},
): HarnessProcessListing {
  const hosts = readHosts(opts)
  const marks = (opts.hosts ?? []).flatMap((h) =>
    h.paneEnv !== undefined && hosts[h.name] !== undefined
      ? [{ host: h.name, env: h.paneEnv }]
      : [],
  )
  const platform = opts.platform ?? process.platform
  const unread: HarnessProcessListing = { processes: [], complete: false, hosts }
  if (platform !== 'darwin' && platform !== 'linux') return unread

  let rows: ProcessRow[]
  try {
    const res = resolveRunner('ps', opts.ps).run(psProcessTableArgv(), {
      cwd: tmpdir(),
      timeoutMs: 15_000,
      env: utf8Locale(platform),
    })
    if (!ran(res)) return unread
    rows = parseProcessTable(res.stdout)
  } catch {
    return unread
  }

  const found: Array<{ row: ProcessRow; harness: BuiltinHarnessId; argv: string[] }> = []
  for (const row of rows) {
    // `ps` joins the arguments with spaces, so one that holds a space is split; the name and
    // the flags read here hold none.
    const argv = row.command.split(/\s+/).filter((a) => a !== '')
    const first = argv[0] ?? ''
    if (!HARNESS_PROCESS_NAMES.some((name) => first === name || first.endsWith(`/${name}`)))
      continue
    const harness = harnessOfCommand(argv)
    if (harness !== null) found.push({ row, harness, argv })
  }
  if (found.length === 0) {
    return { processes: [], complete: true, hosts: withProcesses(hosts, marks, []) }
  }

  const pids = found.map((f) => f.row.pid)
  const cwds = readCwds(pids, platform, opts)
  const envs = readEnvironments(
    found.map((f) => f.row),
    [SESSION_ID_ENV, 'TMUX', ...marks.map((m) => m.env)],
    platform,
    opts,
  )
  const parents = new Map(rows.map((r) => [r.pid, r.ppid]))
  const panes = paneIndex(hosts)

  const processes = found.map(({ row, harness, argv }): HarnessProcess => {
    const env = envs.get(row.pid) ?? {}
    const tty = row.tty === null ? null : `/dev/${row.tty}`
    const pane =
      (tty === null ? undefined : panes.byTty.get(tty)) ??
      paneOfAncestor(row.pid, parents, panes.byPid) ??
      // A host's mark is inherited by everything started from its pane. A tmux server started
      // there passes it on to panes the host does not show, so a process inside tmux (`TMUX`
      // is set) is not placed by a mark.
      (env['TMUX'] === undefined
        ? marks
            .map((m) => panes.byHandle.get(`${m.host}\0${env[m.env] ?? ''}`))
            .find((pane) => pane !== undefined)
        : undefined)
    return {
      harness,
      pid: row.pid,
      ppid: row.ppid,
      cwd: cwds.get(row.pid) ?? null,
      tty,
      conversationId:
        recordedConversationId(harness, row.pid, opts) ?? conversationIdFromArgv(harness, argv),
      sessionId: env[SESSION_ID_ENV] ?? null,
      ...(pane === undefined ? {} : pane),
    }
  })
  return { processes, complete: true, hosts: withProcesses(hosts, marks, processes) }
}

/** The listing of each host asked: the one given, else what its `list` part returns. */
function readHosts(opts: ListHarnessProcessesOptions): Record<string, SessionListing> {
  const listings: Record<string, SessionListing> = { ...opts.listings }
  for (const host of opts.hosts ?? []) {
    if (listings[host.name] !== undefined || host.list === undefined) continue
    try {
      if (host.available()) listings[host.name] = host.list()
    } catch {
      listings[host.name] = { sessions: [], complete: false }
    }
  }
  return listings
}

/** A pane a process can be matched to. */
interface Pane {
  host: string
  handle: string
}

/**
 * The listed panes by terminal, by process id, and by host and handle. A pane without a handle
 * cannot be named, so it is left out.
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
      if (typeof s.handle !== 'string') continue
      const pane = { host, handle: s.handle }
      byHandle.set(`${host}\0${s.handle}`, pane)
      if (typeof s.tty === 'string' && !byTty.has(s.tty)) byTty.set(s.tty, pane)
      if (typeof s.pid === 'number' && !byPid.has(s.pid)) byPid.set(s.pid, pane)
    }
  }
  return { byTty, byPid, byHandle }
}

/** The pane whose process is `pid` or the nearest one above it. */
function paneOfAncestor(
  pid: number,
  parents: Map<number, number>,
  byPid: Map<number, Pane>,
): Pane | undefined {
  const seen = new Set<number>()
  for (let at: number | undefined = pid; at !== undefined && at > 0 && !seen.has(at);) {
    const pane = byPid.get(at)
    if (pane !== undefined) return pane
    seen.add(at)
    at = parents.get(at)
  }
  return undefined
}

/**
 * Each host's listing with `processes` on the sessions whose pane can be matched: one with a
 * `pid` or a `tty`, and every pane of a host that marks them. The rest are returned as they
 * came.
 */
function withProcesses(
  hosts: Record<string, SessionListing>,
  marks: ReadonlyArray<{ host: string }>,
  processes: readonly HarnessProcess[],
): Record<string, SessionListing> {
  const out: Record<string, SessionListing> = {}
  for (const [host, listing] of Object.entries(hosts)) {
    const marked = marks.some((m) => m.host === host)
    out[host] = {
      ...listing,
      sessions: listing.sessions.map((s): FoundSession => {
        const matchable =
          typeof s.handle === 'string' &&
          (typeof s.pid === 'number' || typeof s.tty === 'string' || marked)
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

/** The working folder of each process: `/proc/<pid>/cwd` on Linux, `lsof` on macOS. */
function readCwds(
  pids: readonly number[],
  platform: NodeJS.Platform,
  opts: ListHarnessProcessesOptions,
): Map<number, string> {
  if (platform === 'linux') {
    const readLink = opts.readLink ?? readLinkOrNull
    const cwds = new Map<number, string>()
    for (const pid of pids) {
      const cwd = readLink(`/proc/${pid}/cwd`)
      if (cwd !== null) cwds.set(pid, cwd)
    }
    return cwds
  }
  try {
    // lsof exits nonzero when one of the processes has gone, and still prints the others.
    const res = resolveRunner('lsof', opts.lsof).run(lsofCwdArgv(pids), {
      cwd: tmpdir(),
      timeoutMs: 15_000,
      env: utf8Locale(platform),
    })
    return res.neverExited === true ? new Map() : parseLsofCwd(res.stdout)
  } catch {
    return new Map()
  }
}

/** The variables `names` in each process's environment. */
function readEnvironments(
  rows: readonly ProcessRow[],
  names: readonly string[],
  platform: NodeJS.Platform,
  opts: ListHarnessProcessesOptions,
): Map<number, ProcessEnv> {
  const envs = new Map<number, ProcessEnv>()
  const keep = (pid: number, value: (name: string) => string | null): void => {
    const env: ProcessEnv = {}
    for (const name of names) {
      const v = value(name)
      if (v !== null) env[name] = v
    }
    envs.set(pid, env)
  }
  if (platform === 'linux') {
    const readText = opts.readText ?? readTextOrNull
    for (const { pid } of rows) {
      // NUL-separated `NAME=value` entries, so a value is exact whatever it holds.
      const entries = readText(`/proc/${pid}/environ`)?.split('\0')
      if (entries === undefined) continue
      keep(pid, (name) => {
        const entry = entries.find((e) => e.startsWith(`${name}=`))
        return entry === undefined ? null : nonEmptyString(entry.slice(name.length + 1))
      })
    }
    return envs
  }
  try {
    const res = resolveRunner('ps', opts.ps).run(psEnvironmentArgv(rows.map((r) => r.pid)), {
      cwd: tmpdir(),
      timeoutMs: 15_000,
      env: utf8Locale(platform),
    })
    if (res.neverExited === true) return envs
    const commands = new Map(rows.map((r) => [r.pid, r.command]))
    for (const line of res.stdout.split('\n')) {
      const m = /^\s*(\d+) (.*)$/.exec(line)
      if (m === null) continue
      const pid = Number(m[1])
      const command = commands.get(pid)
      // The environment follows the command line. A line that no longer starts with it is a
      // process that replaced itself between the two reads: its variables are not trusted.
      if (command === undefined || !m[2]!.startsWith(command)) continue
      const environment = m[2]!.slice(command.length)
      keep(pid, (name) => psEnvValue(environment, name))
    }
  } catch {
    // No environment: the processes are still listed.
  }
  return envs
}

/**
 * The conversation id in the file the harness keeps for the process, or null: no harness but
 * Claude Code is known to keep one, the file is not there yet (Claude Code writes it once the
 * folder is trusted), or it names another process.
 */
function recordedConversationId(
  harness: BuiltinHarnessId,
  pid: number,
  opts: ListHarnessProcessesOptions,
): string | null {
  const record = LOCATIONS[harness].process?.record
  if (record === undefined) return null
  let path: string | null
  try {
    path = resolveTemplate(harness, record.path.replace('{pid}', String(pid)), {
      home: opts.home ?? homedir(),
      env: opts.env ?? process.env,
      ...(opts.platform === undefined ? {} : { platform: opts.platform }),
    })
  } catch {
    return null
  }
  if (path === null) return null
  const text = (opts.readText ?? readTextOrNull)(path)
  const parsed = text === null ? null : parseJsonOrNull(text)
  if (!isRecord(parsed)) return null
  // A file left by an earlier process with the same pid names that process's session.
  if (typeof parsed['pid'] === 'number' && parsed['pid'] !== pid) return null
  return nonEmptyString(parsed[record.idField])
}
