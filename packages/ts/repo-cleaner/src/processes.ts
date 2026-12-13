/**
 * Process liveness: is the owner of a worktree lock still running, and which
 * processes work inside a directory.
 *
 * These are facts about a worktree, next to "is it dirty" and "is it locked".
 * The engine reads one generic token from a lock reason, `pid <N>`, with an
 * optional `start <time>` after it to guard against pid reuse. It parses no
 * other part of the reason and names no tool.
 *
 * The questions go through a {@link ProcessProbe}, so a test or a host can
 * answer them without a process table. The default probe runs `ps` and `lsof`
 * through the command seam, and reads the table of every process with its
 * parent and command line through `@osdlc/process-table`.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'

import {
  stderrOrError,
  spawnRunner,
  type CommandResult,
  type CommandRunner,
} from '@osdlc/command-seam'
import { sameProcess } from '@osdlc/file-lock'
import { nodeGuard } from '@osdlc/path-guard/node'
import {
  commandWords,
  readProcessTable,
  type ProcessRow,
  type ProcessTable,
} from '@osdlc/process-table'
import { controlPattern } from '@osdlc/ux'

/** A process whose working directory is inside a directory. */
export interface ProcessHolder {
  pid: number
  /** The command name as the OS reports it, without a path. */
  command: string
  /**
   * The command line, its arguments joined by spaces as `ps -o args` prints
   * them, cut to {@link ARGS_MAX} characters. Absent where it could not be read.
   */
  args?: string | undefined
  /**
   * The app or terminal the process runs in: the nearest process up its parent
   * chain that is a macOS app (`Cursor`, `iTerm`, the bundle's name) or a
   * known terminal or multiplexer (`tmux`, `kitty`). The process's own bundle
   * counts, so a helper such as `Code Helper (Plugin)` names the app it ships
   * in. Absent when none was found or the table could not be read.
   */
  app?: string | undefined
  /**
   * Whether the process has child processes. Read only for shells: a shell
   * counts as idle only when this is `false`; absent means unknown, which is
   * not idle.
   */
  hasChildren?: boolean | undefined
}

/** What the engine asks of the process table. */
export interface ProcessProbe {
  /**
   * Whether `pid` is running. With `startedAt`, the process counts only if it
   * is the one that started then: a pid reused by a process that started
   * later is not the owner. `startedAt` is the text the lock gave; a probe
   * that cannot read it must answer "alive" (the owner cannot be ruled out).
   */
  alive(pid: number, startedAt?: string): boolean
  /**
   * Processes whose current directory is `path` or below it. Throws when the
   * process table cannot be read; the caller must treat that as "unknown".
   * With `fresh`, a probe that caches its table reads it again.
   */
  holders(path: string, opts?: { fresh?: boolean }): ProcessHolder[]
}

/** The owner a lock reason claims. */
export interface LockOwner {
  pid: number
  /** The text after `start`, when the reason gave one. */
  startedAt?: string
}

/**
 * The owner claimed by a lock reason, or null when it carries no `pid <N>`
 * token. The token reads `pid <digits>`, optionally followed by
 * `start <text>` running to a closing parenthesis or the end of the reason.
 */
export function parseLockOwner(reason: string | null): LockOwner | null {
  if (reason === null) return null
  const found = /\bpid\s+(\d+)\b(?:\s+start\s+([^)]*))?/.exec(reason)
  if (found === null) return null
  const pid = Number(found[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  const startedAt = found[2]?.trim()
  return startedAt ? { pid, startedAt } : { pid }
}

/** This process's token on the locks it takes to keep a worktree's record through a prune. */
const RUN_TOKEN = randomBytes(6).toString('hex')
const HOLD = 'repo-cleaner: kept through a prune'

/**
 * The reason on a lock that keeps a worktree's record through another
 * worktree's prune: this process's token, and its pid with the time the lock
 * was taken, which {@link parseLockOwner} reads. A process that started later
 * with the same pid is not its owner, so a lock left by a crash reads as stale.
 */
export function pruneHoldReason(now: Date = new Date()): string {
  return `${HOLD}, run ${RUN_TOKEN} (pid ${process.pid} start ${now.toISOString()})`
}

/**
 * Whether `reason` is a lock {@link pruneHoldReason} made in this process, left by an unlock that failed.
 *
 * It matches every hold this process made, including one a prune still holds.
 * That is safe only because `removeCandidate` takes its locks and releases them
 * in one synchronous call, so no sweep or clean of this process runs while a
 * hold is live. Making that path async, or letting a host sweep during a
 * clean, would let this read a live hold as stale.
 */
export function isOwnPruneHold(reason: string | null | undefined): boolean {
  return reason?.startsWith(`${HOLD}, run ${RUN_TOKEN} (pid ${process.pid} `) === true
}

/** Shells that sit idle in a directory and do not make a worktree live. */
const IDLE_SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'fish'])

/**
 * True when `command` is the name of a shell (`sh`, `bash`, `zsh`, `fish`); a
 * login shell's leading `-` is ignored. The name alone does not make a shell
 * idle: see {@link busyHolders}. Not for names longer than lsof's 9 characters.
 */
export function isIdleShell(command: string): boolean {
  return IDLE_SHELLS.has(command.replace(/^-/, ''))
}

/**
 * Whether a holder is a shell with nothing running under it. A shell whose
 * children are unknown, or that has any, is not idle: it may be running a script.
 */
export function isIdleHolder(h: ProcessHolder): boolean {
  return isIdleShell(h.command) && h.hasChildren === false
}

/** The holders that make a worktree live: everything but idle shells. */
export function busyHolders(holders: readonly ProcessHolder[]): ProcessHolder[] {
  return holders.filter((h) => !isIdleHolder(h))
}

/** The most characters of a command line a {@link ProcessHolder} keeps in `args`. */
export const ARGS_MAX = 120

/** Programs whose name says little without their arguments: interpreters and shells. */
const GENERIC_NAME =
  /^-?(?:node|nodejs|bun|deno|python[\d.]*|ruby|perl|php|java|sh|bash|zsh|fish|dash)$/

/**
 * True when `command` says little about the program by itself: a version
 * string (`2.1.337`, Claude Code's name for itself), or an interpreter or
 * shell (`node`, `python3`, `zsh`), whose script is in its arguments.
 */
export function isVagueCommand(command: string): boolean {
  return /^v?\d+(?:\.\d+)+\S*$/.test(command) || GENERIC_NAME.test(command)
}

/**
 * How a note names a holder: its command line where its name is vague
 * (see {@link isVagueCommand}) and the line was read, else its name; then its
 * pid, and the app it runs in when one was found. `claude (pid 58265, in iTerm)`.
 */
export function describeHolder(h: ProcessHolder): string {
  const name = h.args && isVagueCommand(h.command) ? h.args : h.command
  return `${name} (pid ${h.pid}${h.app === undefined ? '' : `, in ${h.app}`})`
}

/**
 * The command line cut to {@link ARGS_MAX} characters (code points, so no
 * character is split), with each control character as `?`.
 */
function shortArgs(command: string): string {
  const chars = [...command.replace(controlPattern(), '?')]
  return chars.length <= ARGS_MAX ? chars.join('') : `${chars.slice(0, ARGS_MAX - 1).join('')}…`
}

/**
 * Terminals and multiplexers a process may run under, by program name,
 * matched without case (GNU screen's server is `SCREEN`). A macOS app is told
 * by its bundle instead, so this lists what runs outside one.
 */
const TERMINALS: ReadonlySet<string> = new Set([
  'tmux',
  'screen',
  'zellij',
  'kitty',
  'alacritty',
  'wezterm',
  'wezterm-gui',
  'ghostty',
  'konsole',
  'gnome-terminal-server',
  'xfce4-terminal',
  'xterm',
  'urxvt',
  'foot',
  'tilix',
])

/**
 * A macOS app's bundle in a program path: the outermost `<Name>.app/Contents/`,
 * so a helper inside another app's bundle names that app, and what follows it.
 * Path segments may hold spaces (`Visual Studio Code.app`).
 */
const APP_BUNDLE = /^\/(?:[^/]+\/)*?([^/]+)\.app\/Contents\/(.*)$/

/** The last part of a path. */
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** The terminal `program` is, by its name, or undefined. */
function terminalOf(program: string): string | undefined {
  // The whole path, and its first word: on Linux tmux names its server
  // `tmux: server (<socket>)`. A login shell is `-zsh`.
  for (const path of [program, commandWords(program)[0] ?? '']) {
    const name = baseName(path).replace(/^-|:$/g, '').toLowerCase()
    if (TERMINALS.has(name)) return name
  }
  return undefined
}

/**
 * The app or terminal `pid` runs in: the app whose bundle holds its program,
 * unless the program is that app's own (`<Name>.app/Contents/MacOS/<file>`),
 * else the nearest ancestor that is an app or a terminal. Undefined when none
 * is found before the chain ends (pid 1, a parent the table does not have, or
 * a loop), and when it would only repeat the program's own name.
 *
 * `programs` holds each program's path exactly where it is known, since a
 * path may hold spaces. Elsewhere the program is the first word of the row's
 * command line, so an argument that names an app's bundle is never read as
 * the program.
 */
export function appOf(
  pid: number,
  rows: ReadonlyMap<number, ProcessRow>,
  programs: ReadonlyMap<number, string> = new Map(),
): string | undefined {
  const chain = chainOf(pid, rows)
  if (chain.length === 0) return undefined
  const programOf = (p: number): string =>
    programs.get(p) ?? commandWords(rows.get(p)?.command ?? '')[0] ?? ''
  const own = programOf(pid)
  const ownBundle = APP_BUNDLE.exec(own)
  let app = ownBundle !== null && !/^MacOS\/[^/]+$/.test(ownBundle[2]!) ? ownBundle[1] : undefined
  for (const p of chain.slice(1)) {
    if (app !== undefined) break
    const program = programOf(p)
    app = APP_BUNDLE.exec(program)?.[1] ?? terminalOf(program)
  }
  return app === undefined || app.toLowerCase() === baseName(own).toLowerCase() ? undefined : app
}

/**
 * `pid` and its ancestors in the table, nearest first. It stops before pid 1
 * and at a parent the table does not have or has already given; empty when
 * the table does not have `pid`.
 */
function chainOf(pid: number, rows: ReadonlyMap<number, ProcessRow>): number[] {
  const chain: number[] = []
  for (let row = rows.get(pid); row !== undefined; row = rows.get(row.ppid)) {
    if ((chain.length > 0 && row.pid <= 1) || chain.includes(row.pid)) break
    chain.push(row.pid)
  }
  return chain
}

/** `ps -o lstart`: `Sat Oct 25 18:22:19 2026`, the day space-padded on Linux. */
const PS_LSTART =
  /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * Epoch milliseconds of what `ps -o lstart` printed, read as UTC (the zone the
 * default probe runs `ps` under, see `PS_ENV`), or NaN for any other text.
 */
export function startMs(text: string): number {
  const trimmed = text.trim()
  const l = PS_LSTART.exec(trimmed)
  if (l !== null) {
    const month = MONTHS.indexOf(l[1] ?? '')
    if (month < 0) return Number.NaN
    return Date.UTC(Number(l[6]), month, Number(l[2]), Number(l[3]), Number(l[4]), Number(l[5]))
  }
  return Number.NaN
}

/**
 * Parse `lsof -Fpcn` output: `p<pid>`, then `c<command>`, then `n<cwd>` per
 * process. One record per process; a record missing a field is skipped.
 */
export function parseLsofCwd(output: string): Array<ProcessHolder & { cwd: string }> {
  const rows: Array<ProcessHolder & { cwd: string }> = []
  let pid = 0
  let command = ''
  for (const line of output.split('\n')) {
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      pid = Number(value)
      command = ''
    } else if (tag === 'c') {
      command = value
    } else if (tag === 'n' && pid > 0 && command !== '') {
      rows.push({ pid, command, cwd: value })
    }
  }
  return rows
}

export interface DefaultProbeOptions {
  /** Injected runners for `ps` and `lsof`. Defaults spawn the real binaries. */
  ps?: CommandRunner | undefined
  lsof?: CommandRunner | undefined
  /** Cap on each command, in ms. Defaults to 60 s. */
  timeoutMs?: number | undefined
  /**
   * Whether a pid exists, asked before `ps` so a dead pid costs no spawn:
   * `false` is gone, `true` exists, `undefined` cannot tell. Defaults to a
   * `process.kill(pid, 0)` check when `ps` is not injected, and to "cannot
   * tell" when it is, since a fake `ps` has its own idea of the pids.
   */
  pidExists?: ((pid: number) => boolean | undefined) | undefined
  /**
   * The platform whose process identities are read: on Linux a recorded
   * boot-id identity is checked against /proc. Defaults to `process.platform`,
   * or to a non-Linux one when `ps` is injected, since a fake `ps` has its own
   * pids.
   */
  platform?: NodeJS.Platform | undefined
}

/** `process.kill(pid, 0)`: ESRCH is gone, EPERM is alive, anything else is unknown. */
function killProbe(pid: number): boolean | undefined {
  // Pid 0 and negative pids name process groups, not a process.
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    return code === 'EPERM' ? true : undefined
  }
}

/**
 * `ps` reads its own zone and locale. `TZ=UTC` makes the zoneless `lstart` one
 * instant, so the repeated hour of a DST fall-back cannot read as two; `LC_ALL=C`
 * keeps the month and day names English.
 */
export const PS_ENV = { TZ: 'UTC', LC_ALL: 'C' } as const

/** What Linux appends to the working directory of a process whose directory was removed. */
const DELETED = ' (deleted)'

/**
 * The directories a working directory as lsof lists it may be: itself, and,
 * when it ends in {@link DELETED}, the removed directory it names while no
 * directory is there again, since a process may still sit in a directory that
 * is gone, but not in one made later at its path.
 */
const cwdsOf = (cwd: string): string[] => {
  if (!cwd.endsWith(DELETED)) return [cwd]
  const removed = cwd.slice(0, -DELETED.length)
  return existsSync(removed) ? [cwd] : [cwd, removed]
}

/** True when the command ran and reported an exit status. */
const answered = (r: CommandResult): boolean => r.neverExited !== true

/**
 * The default probe: `ps` for liveness, `lsof` for working directories, both
 * through the command seam.
 *
 * `holders` reads the whole table once, on first use, and answers every later
 * call from that snapshot, so one sweep of many worktrees runs `lsof` once;
 * `fresh` reads it again. Make a new probe for a new sweep. Whenever `ps` or
 * `lsof` cannot give a clear answer, `alive` answers true (the owner cannot be
 * ruled out) and `holders` throws.
 */
export function defaultProcessProbe(opts: DefaultProbeOptions = {}): ProcessProbe {
  const ps = opts.ps ?? spawnRunner('ps')
  const lsof = opts.lsof ?? spawnRunner('lsof')
  const timeoutMs = opts.timeoutMs ?? 60_000
  const pidExists = opts.pidExists ?? (opts.ps === undefined ? killProbe : () => undefined)
  // A fake `ps` answers for its own pids, which /proc knows nothing of.
  const platform = opts.platform ?? (opts.ps === undefined ? process.platform : 'darwin')
  // Linux procps, or the BSD `ps` options macOS shares with other systems.
  const tablePlatform = platform === 'linux' ? 'linux' : 'darwin'
  let table: Array<ProcessHolder & { cwd: string }> | null = null
  /** The process table behind `table`, read when a holder first needs it, or why it could not be. */
  let procs: { table: ProcessTable; parents: ReadonlySet<number> } | string | null = null

  return {
    alive(pid, startedAt) {
      if (pidExists(pid) === false) return false
      // `lstart` is the same five-field date on macOS and Linux procps.
      const r = ps.run(['-o', 'lstart=', '-p', String(pid)], { cwd: '/', env: PS_ENV, timeoutMs })
      if (!answered(r)) return true
      const started = r.stdout.trim()
      // Only exit 1 with nothing printed is ps saying "no such pid". Any other
      // failure (usage error, permission, a diagnostic) cannot rule the owner out.
      if (r.exitCode === 1 && started === '' && r.stderr.trim() === '') return false
      if (r.exitCode !== 0 || started === '') return true
      if (startedAt === undefined) return true
      // `@osdlc/file-lock` reads every form a lock records: its own process
      // identity (Linux boot id and start ticks, checked against /proc), an
      // instant (ISO time, epoch seconds or ms, `start:<ms>`), or `lstart`
      // text in any zone. Only a process that started later is another one,
      // so a writer that recorded when it took the lock keeps it.
      const actual = startMs(started)
      return sameProcess(pid, startedAt, {
        alive: () => true,
        startedAt: () => (Number.isNaN(actual) ? null : actual),
        platform,
      })
    },

    holders(path, holdersOpts) {
      if (table === null || holdersOpts?.fresh === true) {
        // `-a -d cwd`: only the working-directory entry of each process.
        // lsof exits 1 when it could not read some processes yet still lists
        // the rest, so a listing is read whatever the status. No listing at
        // all with a failure status is an error, not an empty table.
        const r = lsof.run(['-n', '-P', '-a', '-d', 'cwd', '-Fpcn'], { cwd: '/', timeoutMs })
        if (!answered(r)) throw new Error(`lsof did not run: ${r.error ?? r.stderr.trim()}`)
        if ((r.exitCode !== 0 && r.stdout.trim() === '') || r.exitCode > 1) {
          throw new Error(`lsof failed (exit ${r.exitCode}): ${r.stderr.trim() || 'no output'}`)
        }
        table = parseLsofCwd(r.stdout).filter((row) => row.pid !== process.pid)
        procs = null
      }
      const roots = new Set([path])
      try {
        roots.add(realpathSync(path))
      } catch {
        // A directory that is gone has only the path as given: `contains` follows the links above it.
      }
      const matched = table.filter((row) => {
        const cwds = cwdsOf(row.cwd)
        return [...roots].some((root) => cwds.some((cwd) => nodeGuard.contains(root, cwd)))
      })
      if (matched.length === 0) return []
      procs ??= readProcs()
      if (typeof procs === 'string') {
        // Whether a shell is idle depends on its children. Any other holder
        // keeps its `lsof` name.
        if (matched.some((row) => isIdleShell(row.command))) throw new Error(procs)
        return matched.map(({ pid, command }) => ({ pid, command }))
      }
      const { table: all, parents } = procs
      // macOS: each program's path whole, though it may hold spaces. On Linux
      // no app has a bundle, and the first word is the program.
      const programs = new Map<number, string>()
      if (tablePlatform === 'darwin') {
        const chains = new Set(matched.flatMap(({ pid }) => chainOf(pid, all.rows)))
        for (const [pid, known] of all.argv([...chains])) programs.set(pid, known.first)
      }
      return matched.map(({ pid, command }) => {
        const holder: ProcessHolder = { pid, command }
        const row = all.rows.get(pid)
        if (row !== undefined) holder.args = shortArgs(row.command)
        const app = appOf(pid, all.rows, programs)
        if (app !== undefined) holder.app = app
        // A process the table lacks has children no one knows of: not idle.
        if (row !== undefined) holder.hasChildren = parents.has(pid)
        return holder
      })
    },
  }

  /**
   * Every process with its parent and command line, or why they could not be
   * read. A table with no process in it is not a table.
   */
  function readProcs(): { table: ProcessTable; parents: ReadonlySet<number> } | string {
    let last: CommandResult | undefined
    let thrown: unknown
    const recording: CommandRunner = {
      run(argv, runOpts) {
        try {
          last = ps.run(argv, runOpts)
          return last
        } catch (e) {
          thrown = e
          throw e
        }
      },
    }
    const read = readProcessTable({ ps: recording, timeoutMs, platform: tablePlatform })
    if (read !== null && read.rows.size > 0) {
      return { table: read, parents: new Set([...read.rows.values()].map((row) => row.ppid)) }
    }
    if (last === undefined) {
      return `ps did not run: ${thrown instanceof Error ? thrown.message : String(thrown)}`
    }
    if (!answered(last)) return `ps did not run: ${stderrOrError(last)}`
    if (last.outputIncomplete === true) return 'ps failed: its output was cut short'
    return `ps failed (exit ${last.exitCode}): ${last.stderr.trim() || 'no process listed'}`
  }
}
