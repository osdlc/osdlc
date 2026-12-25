/**
 * `listHarnessProcesses` and `listHarnessProcessesAsync`: the harness processes running on this machine, whatever started
 * them. A person's own `claude` in a plain terminal is listed beside the sessions a host
 * opened, so a supervisor does not open a second session for work already in hand.
 *
 * It only reads, `allowExec` aside: the process table, each harness process's working folder and environment
 * (`@osdlc/process-table` reads all three), and the file a harness keeps per process. Nothing
 * here can send to, focus or close a process. What is a harness process, where its file is
 * and which flag carries a session id are `@osdlc/detect-harness`'s and `@osdlc/agent-call`'s
 * to know. See `docs/planning/research/harness-processes.md` for what each harness shows.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'

import { sessionIdFromArgv } from '@osdlc/agent-call'
import type { AsyncCommandRunner, CommandRunner } from '@osdlc/command-seam'
import {
  LOCATIONS,
  harnessOfCommand,
  harnessOfProgram,
  harnessOfProgramAsync,
  isSharedCommand,
  processRecordPath,
  which,
  type BuiltinHarnessId,
} from '@osdlc/detect-harness'

import {
  commandWords,
  readProcessTable,
  readProcessTableAsync,
  type AsyncProcessTableOptions,
  type ProcessArgv,
  type ProcessDetails,
  type ProcessRow,
  type ProcessTableOptions,
} from '@osdlc/process-table'

import {
  type FoundSession,
  type HarnessProcess,
  type Host,
  type SessionListing,
} from './contract.ts'
import { SESSION_ID_ENV } from './command-line.ts'
import { isRecord, nonEmptyString, parseJsonOrNull } from './json.ts'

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
 * Options for {@link listHarnessProcesses}. Everything but `hosts`, `envKeys`, `allowExec` and
 * `timeoutMs` is for tests.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export interface ListHarnessProcessesOptions extends ProcessTableOptions {
  /**
   * Hosts whose panes a process may run in. Each one that is available and has the `list`
   * part is asked once, and a process found in one of its panes carries the host's name and
   * the pane's handle.
   */
  hosts?: readonly Host[]
  /**
   * Names of environment variables to return for each process, in {@link HarnessProcess.env}.
   * They come from the read that gives `sessionId`, so asking for them reads nothing more.
   * Default: none, and no `env` on the processes.
   */
  envKeys?: readonly string[] | undefined
  /**
   * Lets the listing run a program to learn what it is. Cursor's CLI and Grok Build can both be
   * installed as `agent`. Such a process is listed when its command line names Cursor's install
   * folder, and is otherwise left out. With this, **the program it was started from is run** as
   * `<program> --help`, for at most 3 seconds, once per program until its file changes (one that
   * failed or took too long is tried again after a minute). That is
   * any program called `agent`, a harness or not, whose process shows you its environment: your
   * own, and as root anyone's. Default false: nothing is run.
   */
  allowExec?: boolean | undefined
  /** Runs a program for `allowExec`. */
  program?: CommandRunner | undefined
  /**
   * Reads a text file, or null when it cannot be read. Default `readFileSync`. It reads
   * `/proc` on Linux and the file a harness keeps per process.
   */
  readText?: ((path: string) => string | null) | undefined
  /** The home of a process whose environment could not be read. Default `os.homedir()`. */
  home?: string
  /** The environment of a process whose own could not be read. Default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>
}

/**
 * Options for {@link listHarnessProcessesAsync}: those of {@link ListHarnessProcessesOptions},
 * with async runners, and a signal. `asAsync` of `@osdlc/command-seam` makes an async runner of
 * a sync one.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export interface AsyncListHarnessProcessesOptions
  extends Omit<ListHarnessProcessesOptions, 'ps' | 'lsof' | 'program'>, AsyncProcessTableOptions {
  /** Runs a program for `allowExec`. */
  program?: AsyncCommandRunner | undefined
  /**
   * Stops the reads in progress: a `ps` or `lsof` that is running is stopped. The call then
   * resolves to no processes with `complete` false, and does not reject.
   */
  signal?: AbortSignal | undefined
}

/** A harness process picked out of the table. */
interface Found {
  row: ProcessRow
  harness: BuiltinHarnessId
  argv: string[]
}

/** A process whose name more than one harness is installed under, and what is known of it. */
interface Shared {
  row: ProcessRow
  known: ProcessArgv
}

/** A listed pane a process can be placed in. */
interface Pane {
  host: string
  handle: string
  tty: string | null
}

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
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
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export function listHarnessProcesses(
  opts: ListHarnessProcessesOptions = {},
): HarnessProcessListing {
  const asked = askHosts(opts.hosts ?? [])
  // Null on Windows, and when `ps` failed.
  const table = readProcessTable(opts)
  if (table === null) return unread(asked)
  const { sure, unsure } = harnessRows(table.rows, opts.allowExec === true)
  const { found, shared } = withSettled(
    table.rows,
    sure,
    unsure,
    table.argv(pidsOf(unsure)),
    opts.allowExec === true,
  )
  const pids = pidsToRead(asked, [...found, ...shared], table.rows)
  const details = table.details(pids.details)
  const cwds = table.cwds(pids.cwds)
  // Empty without `allowExec`: only these are ever run.
  for (const one of shared) {
    const path = programPath(one, details)
    const harness = path === null ? null : harnessOfProgram(path, { runner: opts.program })
    if (harness !== null) found.push(...sessionOf(one, harness))
  }
  return placed(asked, found, table.rows, details, cwds, opts)
}

/**
 * {@link listHarnessProcesses} without blocking the event loop while `ps` or `lsof` runs, for a
 * program that lists on a timer and must stay responsive. It gives the same result.
 *
 * Asking the `hosts` still blocks: a host's `list` is synchronous. They are asked first, before
 * the call returns its promise.
 *
 * With `signal` aborted the listing has no processes and `complete` is false, whatever had been
 * read. Never rejects.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export async function listHarnessProcessesAsync(
  opts: AsyncListHarnessProcessesOptions = {},
): Promise<HarnessProcessListing> {
  const { signal } = opts
  const asked = askHosts(signal?.aborted === true ? [] : (opts.hosts ?? []))
  const table = await readProcessTableAsync(opts)
  if (table === null) return unread(asked)
  const { sure, unsure } = harnessRows(table.rows, opts.allowExec === true)
  const { found, shared } = withSettled(
    table.rows,
    sure,
    unsure,
    await table.argv(pidsOf(unsure)),
    opts.allowExec === true,
  )
  const pids = pidsToRead(asked, [...found, ...shared], table.rows)
  const [details, cwds] = await Promise.all([table.details(pids.details), table.cwds(pids.cwds)])
  for (const one of shared) {
    const path = programPath(one, details)
    const harness =
      path === null ? null : await harnessOfProgramAsync(path, { runner: opts.program, signal })
    if (harness !== null) found.push(...sessionOf(one, harness))
  }
  // An aborted read leaves out what it had not read, which must not pass for "not running".
  if (signal?.aborted === true) return unread(asked)
  return placed(asked, found, table.rows, details, cwds, opts)
}

/** The hosts asked for their panes. */
interface AskedHosts {
  /** What each one listed, by host name. */
  listings: Record<string, SessionListing>
  /** Those that mark their panes in the environment, and the variable each does it with. */
  marks: ReadonlyArray<{ host: string; env: string }>
}

/** Asks each host that is available and has the `list` part. */
function askHosts(hosts: readonly Host[]): AskedHosts {
  const listings = listHosts(hosts)
  const marks = hosts.flatMap((h) =>
    h.paneEnv !== undefined && listings[h.name] !== undefined
      ? [{ host: h.name, env: h.paneEnv }]
      : [],
  )
  return { listings, marks }
}

/** The listing when the process table was not read in full. */
function unread(asked: AskedHosts): HarnessProcessListing {
  return { processes: [], complete: false, hosts: asked.listings }
}

function inTableOrder(rows: ReadonlyMap<number, ProcessRow>, found: readonly Found[]): Found[] {
  const byPid = new Map(found.map((f) => [f.row.pid, f]))
  return [...rows.keys()].flatMap((pid) => byPid.get(pid) ?? [])
}

function pidsOf(rows: readonly ProcessRow[]): number[] {
  return rows.map((row) => row.pid)
}

/**
 * The processes whose details and whose folders are read. The environment of an ancestor is
 * read only to follow a host's mark up to its pane.
 */
function pidsToRead(
  asked: AskedHosts,
  found: ReadonlyArray<{ row: ProcessRow }>,
  rows: ReadonlyMap<number, ProcessRow>,
): { details: number[]; cwds: number[] } {
  const cwds = pidsOf(found.map((f) => f.row))
  return { details: asked.marks.length === 0 ? cwds : withAncestors(cwds, rows), cwds }
}

/** The listing, in table order: each process with what was read about it, placed in its pane. */
function placed(
  { listings: hosts, marks }: AskedHosts,
  unordered: readonly Found[],
  rows: ReadonlyMap<number, ProcessRow>,
  details: ReadonlyMap<number, ProcessDetails>,
  cwds: ReadonlyMap<number, string>,
  opts: Omit<ListHarnessProcessesOptions, 'ps' | 'lsof' | 'program'>,
): HarnessProcessListing {
  const found = inTableOrder(rows, unordered)
  const panes = paneIndex(hosts)
  const processes = found.map(({ row, harness, argv }): HarnessProcess => {
    const own = details.get(row.pid)
    const tty = own?.tty ?? null
    const pane =
      (tty === null ? undefined : panes.byTty.get(tty)) ??
      paneOfMark(row.pid, tty, marks, details, rows, panes.byHandle) ??
      paneOfAncestor(row.pid, tty, rows, panes.byPid)
    return {
      harness,
      pid: row.pid,
      ppid: row.ppid,
      cwd: cwds.get(row.pid) ?? null,
      tty,
      conversationId:
        recordedConversationId(harness, row.pid, own, opts) ?? sessionIdFromArgv(harness, argv),
      sessionId: nonEmptyString(own?.env?.[SESSION_ID_ENV]),
      ...(opts.envKeys === undefined ? {} : { env: pickEnv(own?.env ?? {}, opts.envKeys) }),
      ...(pane === undefined ? {} : { host: pane.host, handle: pane.handle }),
    }
  })
  // A mark is in the environment. With one process's unread, "no harness in this pane" is not known.
  const everyEnvRead = found.every((f) => details.get(f.row.pid)?.env != null)
  const marked = new Set(everyEnvRead ? marks.map((m) => m.host) : [])
  return { processes, complete: true, hosts: withProcesses(hosts, marked, processes) }
}

/** The variables of `env` named in `keys`. One that is not set is left out. */
function pickEnv(
  env: Readonly<Record<string, string>>,
  keys: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    keys.flatMap((key) => (Object.hasOwn(env, key) ? [[key, env[key]!]] : [])),
  )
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
 * by what is known exactly about it ({@link withSettled}). So is one with a name that harnesses
 * share, when `shared` asks for those.
 */
function harnessRows(
  rows: ReadonlyMap<number, ProcessRow>,
  shared: boolean,
): {
  sure: Found[]
  unsure: ProcessRow[]
} {
  const sure: Found[] = []
  const unsure: ProcessRow[] = []
  for (const row of rows.values()) {
    const argv = commandWords(row.command)
    const [first, ...rest] = argv
    if (first === undefined) continue
    const spaced = row.command.startsWith('/') && rest.length > 0
    const harness = harnessOfCommand(argv)
    if (harness !== null && !spaced) {
      sure.push({ row, harness, argv })
      continue
    }
    const couldBe =
      namesHarness(first, rest) ||
      (shared && isSharedCommand(first)) ||
      (spaced &&
        argv.slice(0, MAX_PATH_WORDS).some((_, n) => {
          const path = argv.slice(0, n + 1).join(' ')
          return (
            n > 0 && (namesHarness(path, argv.slice(n + 1)) || (shared && isSharedCommand(path)))
          )
        }))
    if (couldBe) unsure.push(row)
  }
  return { sure, unsure }
}

/**
 * The rows of `sure` and those of `unsure` that `exact` settles as a harness, and those it leaves
 * with a name that harnesses share (none without `allowExec`). In table order.
 */
function withSettled(
  rows: ReadonlyMap<number, ProcessRow>,
  sure: readonly Found[],
  unsure: readonly ProcessRow[],
  exact: ReadonlyMap<number, ProcessArgv>,
  allowExec: boolean,
): { found: Found[]; shared: Shared[] } {
  const found = [...sure]
  const shared: Shared[] = []
  for (const row of unsure) {
    const known = exact.get(row.pid)
    if (known === undefined) continue
    const hit = settled(row, known)
    if (hit !== null) found.push(hit)
    else if (allowExec && isSharedCommand(known.first)) shared.push({ row, known })
  }
  return { found: inTableOrder(rows, found), shared }
}

/**
 * The program a process was started from: its first argument, looked up on the process's own
 * `PATH` when that is a bare name. Null when its environment could not be read, as another user's
 * cannot: that user's program is not run. Root reads every environment, so nothing is held back.
 */
function programPath(
  { row, known }: Shared,
  details: ReadonlyMap<number, ProcessDetails>,
): string | null {
  const env = details.get(row.pid)?.env ?? null
  return env === null ? null : isAbsolute(known.first) ? known.first : which(known.first, env)
}

/** The process as a session of `harness`, or nothing when its subcommand runs none. */
function sessionOf({ row, known }: Shared, harness: BuiltinHarnessId): Found[] {
  const argv = known.words
  const helper = LOCATIONS[harness].process?.helperArgs?.includes(argv[1] ?? '') === true
  const prompt = known.argv === null && readsAsPrompt(argv, known.tty)
  return helper && !prompt ? [] : [{ row, harness, argv }]
}

/**
 * Which harness session a row is, or null, from what is known exactly about its command line.
 * With every argument known (Linux) that is `harnessOfCommand`'s answer. With the first
 * argument alone (macOS) the rest is still words, and a row that names a subcommand which runs
 * no session is taken for a session started with a prompt when it {@link readsAsPrompt}.
 */
function settled(row: ProcessRow, known: ProcessArgv): Found | null {
  const argv = known.words
  const harness =
    harnessOfCommand(argv) ??
    (known.argv === null && readsAsPrompt(argv, known.tty) ? harnessOfCommand([known.first]) : null)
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
function withAncestors(pids: readonly number[], table: ReadonlyMap<number, ProcessRow>): number[] {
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
 * cannot be named, so it is left out. A session that is not alive is a dead tmux pane, or a pane
 * whose app recognises no agent in it. Nothing runs in a dead pane, and the terminal and the
 * process id it had may by now be another's, so it is found by neither. tmux is the built-in host
 * that has one, and it reports the terminal.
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
      const pane = { host, handle: s.handle, tty: s.tty ?? null }
      if (!s.alive && pane.tty !== null) continue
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
  details: ReadonlyMap<number, ProcessDetails>,
  table: ReadonlyMap<number, ProcessRow>,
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
  table: ReadonlyMap<number, ProcessRow>,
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
  own: ProcessDetails | undefined,
  opts: Pick<ListHarnessProcessesOptions, 'home' | 'env' | 'readText'>,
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
