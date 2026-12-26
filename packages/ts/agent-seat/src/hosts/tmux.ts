/**
 * tmux: a detached session on `cwd` running a command, found again by a name
 * bound to the caller's session id; see `docs/planning/research/tmux.md`.
 *
 * Unlike orca/cmux, tmux has no app-level worktree registry, and a session name
 * must be unique server-wide. It is chosen here, once: the caller's own
 * (`CommandRequest.name`), made to fit, or else one derived from the caller's session id
 * (`CommandRequest.sessionId`, {@link tmuxIdSessionName}), so two sessions in one worktree
 * get two tmux sessions. The id is also stored on the session ({@link TMUX_SESSION_ID_OPTION}).
 * `send`/`find`/`focus`/`capture`/`close`/`interrupt`/`retitle` take the same id and target
 * the session with that derived name or that stored id; a request without an id (or a session
 * opened before this binding existed) falls back to the name derived from `cwd`
 * ({@link tmuxSessionName}), except that `close`, `interrupt` and `retitle` with an id never do.
 */

import {
  failureText,
  ran,
  resolveRunner,
  shellJoin,
  type CommandRunner,
  type CommandRunOptions,
} from '@osdlc/command-seam'
import {
  delivery,
  oneLine,
  safeName,
  sessionIdSlug,
  shortHash,
  sleepSync,
  tempCwd,
} from '../util.ts'
import { nonEmptyString } from '../json.ts'

import type {
  CommandRequest,
  FindQuery,
  FoundSession,
  Host,
  SendReceipt,
  SendRequest,
  SessionListing,
} from '../contract.ts'
import {
  FOCUSED,
  focusMove,
  focusParts,
  focusFailure,
  noSessionToFocus,
  notFocused,
  onPath,
  quietRun,
  supportsPlatform,
  WAIT_TIMEOUT_EXIT,
  type FocusResult,
} from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import { commandArgv } from '../command-line.ts'

/**
 * The cwd-derived tmux session name: stable across repeated calls with the same
 * `cwd`, and the name every session had before addressing by id. tmux session
 * names must be unique server-wide and match `[A-Za-z0-9_-]` —
 * `docs/planning/research/tmux.md`'s "Naming rules" verified that `.`/`:` are
 * silently rewritten to `_`, which can then cause a LATER create to fail with
 * `duplicate session` against the rewritten name instead of the one actually
 * requested. Hashing `cwd` sidesteps that class of surprise entirely rather
 * than trying to sanitize an arbitrary path into the safe character set.
 *
 * Used for a request with no session id and as the fallback for a session
 * opened before names were bound to ids. Two launches WITHOUT an id for the
 * SAME `cwd` still collide — the second `tmux new-session` fails with its own
 * real "duplicate session" error, surfaced verbatim below.
 *
 * @experimental an `attach` part is planned to replace the tmux-specific attach helpers.
 */
export function tmuxSessionName(cwd: string): string {
  return `sd-${shortHash(cwd, 12)}`
}

/**
 * The tmux session name bound to a caller session id: `sd-` and {@link sessionIdSlug}, the
 * id's first 12 characters with anything outside `[A-Za-z0-9_-]` rewritten to `_` (so tmux
 * never rewrites it for us), then `-` and 8 hex digits of the sha256 of the whole id. The hash
 * keeps apart ids that share their first 12 characters (`build-step-001`, `build-step-002`) or
 * differ only in a rewritten character (`a.b`, `a_b`).
 *
 * The single source of the name: an attach must call this rather than rebuild it.
 *
 * @experimental an `attach` part is planned to replace the tmux-specific attach helpers.
 */
export function tmuxIdSessionName(sessionId: string): string {
  return `sd-${sessionIdSlug(sessionId)}`
}

/**
 * The name of a visible run's session: `sd-` and the run id (anything outside `[A-Za-z0-9_-]`
 * rewritten to `_`), then, when there is a caller session id (a run's several agent steps each
 * get a session), `-` and the same id part as {@link tmuxIdSessionName}. A person finds it by
 * the run id (`tmux ls`).
 */
export function tmuxRunSessionName(runId: string, sessionId?: string): string {
  return `sd-${safeName(runId)}${sessionId === undefined ? '' : `-${sessionIdSlug(sessionId)}`}`
}

/** The longest tmux session name made from a caller's, before a suffix for one that is taken. */
const MAX_NAME_LENGTH = 64

/** How many names are tried for a caller's name that is taken: it, then `-2`, `-3` and so on. */
const MAX_NAME_TRIES = 100

/**
 * A caller's name as a tmux session name: anything outside `[A-Za-z0-9_-]` becomes `-` (tmux
 * would silently rewrite `.` and `:`), cut to {@link MAX_NAME_LENGTH}. Undefined for no name or
 * an empty one, which leaves the name to {@link requestedName}.
 */
function callerName(name: string | undefined): string | undefined {
  if (name === undefined || name === '') return undefined
  return name.replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, MAX_NAME_LENGTH)
}

/**
 * The name a launch asks for: the caller's own, else a waiting run's, else its session id's when
 * it has an id, else the cwd's.
 */
function requestedName(
  target: Pick<CommandRequest, 'cwd' | 'name' | 'sessionId' | 'wait'>,
): string {
  const named = callerName(target.name)
  if (named !== undefined) return named
  if (target.wait?.runId !== undefined)
    return tmuxRunSessionName(target.wait.runId, target.sessionId)
  return target.sessionId === undefined
    ? tmuxSessionName(target.cwd)
    : tmuxIdSessionName(target.sessionId)
}

/**
 * A `-t` target that names session `name` exactly. A bare name also matches a session whose name
 * starts with it (tmux tries the exact name, then a prefix, then a pattern), so `sd-s1` would
 * reach `sd-s10` once `sd-s1` has ended.
 */
function sessionTarget(name: string): string {
  return `=${name}`
}

/** A `-t` target for the active pane of the session named exactly `name` (see {@link sessionTarget}). */
function paneTarget(name: string): string {
  return `=${name}:`
}

/**
 * The command a session runs, as tmux arguments. tmux splits its command line on any argument
 * that ends in `;`, even after `--`, and escaping it as `\;` corrupts an argument that already
 * ends in `\;`. So when an argument ends in `;`, the whole command goes as one shell string,
 * `exec <quoted argv>`, which tmux runs with its shell and which ends in a quote. So does a
 * command of one word, which tmux gives to its shell as it is, where a path that holds a space
 * would be split, unless the shell reads the word as it stands.
 */
function sessionCommand(argv: readonly string[]): string[] {
  const line = shellJoin([...argv])
  const split = argv.some((a) => a.endsWith(';')) || (argv.length === 1 && line !== argv[0])
  return split ? [`exec ${line}`] : [...argv]
}

/**
 * Argv for `tmux new-session` — pure, so a test can pin it. `-d` (detached)
 * is what makes this hands-off, the same category as orca/cmux's own managed
 * window: `new-session` returns almost immediately once the session exists,
 * long before whatever it runs finishes. `--` terminates tmux's own option
 * parsing before `req.argv` (the harness's argv, possibly under an `env` prefix —
 * see `wrapperSession` in `../harness.ts`) starts, the same guard `harnessArgv` itself applies one
 * level down for the harness binary's own flags.
 */
export function tmuxCreateArgv(req: CommandRequest): string[] {
  return createArgv(req, requestedName(req))
}

/** {@link tmuxCreateArgv} with the session named `name`. */
function createArgv(req: CommandRequest, name: string): string[] {
  const create = [
    'new-session',
    '-d',
    '-s',
    name,
    '-c',
    req.cwd,
    '--',
    ...sessionCommand(commandArgv(req)),
  ]
  // Options are set in the SAME tmux invocation (`;` chains commands), so a process that exits at
  // once cannot take the session with it before they land. A waiting launch keeps the dead pane
  // so its exit status can be read; a launch with a session id records the id, which the name
  // only holds as a hash, for `list` to read back.
  // A caller's name can be one tmux reads as something else (`1` is a window's index), so it is
  // given as an exact target. The names made here cannot.
  const target = callerName(req.name) === undefined ? name : paneTarget(name)
  const option = (key: string, value: string): string[] => [
    ';',
    'set-option',
    '-t',
    target,
    key,
    value,
  ]
  return [
    ...create,
    ...(req.wait === undefined ? [] : option('remain-on-exit', 'on')),
    ...(req.sessionId === undefined
      ? []
      : option(TMUX_SESSION_ID_OPTION, encodeSessionId(req.sessionId))),
  ]
}

/** The tmux user option on a session that holds the caller's session id, base64url-encoded. */
export const TMUX_SESSION_ID_OPTION = '@agent-seat-session'

/** A session id as text tmux stores and prints unchanged: base64url of its UTF-8 bytes. */
function encodeSessionId(sessionId: string): string {
  return Buffer.from(sessionId, 'utf8').toString('base64url')
}

/** The session id in a {@link TMUX_SESSION_ID_OPTION} value, or null when the value is empty. */
function decodeSessionId(value: string): string | null {
  return value === '' ? null : Buffer.from(value, 'base64url').toString('utf8')
}

/** Argv for the wait poll: prints `<pane_dead> <pane_dead_status>` for the session's pane. */
export function tmuxPaneStatusArgv(name: string): string[] {
  return ['display-message', '-p', '-t', paneTarget(name), '#{pane_dead} #{pane_dead_status}']
}

/**
 * The `load-buffer`/`paste-buffer` name for a send to tmux session `name` — so
 * two concurrent sends to DIFFERENT sessions never share a buffer. Two
 * concurrent sends to the SAME session still share this name and can race (a
 * second `load-buffer` can overwrite the first's content before its own
 * `paste-buffer` runs) — an accepted gap, not something this derivation rules
 * out.
 */
function tmuxBufferName(name: string): string {
  return `${name}-buf`
}

/**
 * Argv for `load-buffer`, the first of the three invocations `send` makes, per
 * `docs/planning/research/tmux.md`'s "Sending input" section (verified): `-`
 * reads the buffer's content from stdin (`req.text`, passed as
 * `CommandRunOptions.input`), so embedded newlines survive the paste instead of
 * each arriving as an Enter, and a `text` starting with `-` is never parsed as
 * a flag.
 */
export function tmuxLoadBufferArgv(name: string): string[] {
  return ['load-buffer', '-b', tmuxBufferName(name), '-']
}

/**
 * Argv for `paste-buffer`, the second invocation: `-p` pastes as if typed
 * (bracketed paste, matching Orca's own send behavior), `-d` deletes the
 * buffer immediately after so it never lingers for a later, unrelated send
 * to collide with. `-t` addresses the pane by session `name`.
 */
export function tmuxPasteBufferArgv(name: string): string[] {
  return ['paste-buffer', '-p', '-d', '-b', tmuxBufferName(name), '-t', paneTarget(name)]
}

/** The third, separate `send-keys` call that submits what {@link tmuxPasteBufferArgv} just pasted. */
export function tmuxSendEnterArgv(name: string): string[] {
  return ['send-keys', '-t', paneTarget(name), 'Enter']
}

/**
 * Argv for `tmux has-session -t <name>` — per `docs/planning/research/tmux.md`'s
 * "Presence checks" section (verified): exits 0 when the session exists, 1
 * when it does not. Simpler than `list-panes` and sufficient here, since a
 * session name maps 1:1 to a pane.
 */
export function tmuxHasSessionArgv(name: string): string[] {
  return ['has-session', '-t', sessionTarget(name)]
}

/**
 * Argv for `tmux attach-session -t <name>` — the real, interactive attach
 * a caller uses for a tmux-hosted session `find` (below) confirms is still
 * live, instead of falling through to an engine-native resume that would risk
 * opening a SECOND, competing session on top of a still-live one. Unlike orca/cmux, tmux has a genuine
 * interactive attach primitive of its own — this is that mechanism (`attach-
 * session` itself is standard, well-documented tmux behavior, not something
 * this campaign's own research docs independently verified).
 *
 * Only correct when the attaching process is OUTSIDE any tmux client already
 * — a caller reaches for {@link tmuxSwitchClientArgv} instead
 * when `$TMUX` is set, since `attach-session` refuses to nest one client
 * inside another.
 *
 * @experimental an `attach` part is planned to replace the tmux-specific attach helpers.
 */
export function tmuxAttachArgv(name: string): string[] {
  return ['attach-session', '-t', sessionTarget(name)]
}

/**
 * Argv for `tmux switch-client -t <name>` — what a caller uses
 * instead of {@link tmuxAttachArgv} when the attaching process is ITSELF
 * already inside a tmux client (`$TMUX` set, the common case for a tmux
 * user): `attach-session` there refuses with "sessions should be nested with
 * care, unset $TMUX to force" and exits 1 without attaching anything, while
 * `switch-client` is tmux's own documented mechanism for moving the current
 * client to a different session instead of nesting one inside another.
 *
 * @experimental an `attach` part is planned to replace the tmux-specific attach helpers.
 */
export function tmuxSwitchClientArgv(name: string): string[] {
  return ['switch-client', '-t', sessionTarget(name)]
}

/** Argv for `tmux list-sessions`, one session name per line. */
export function tmuxListSessionsArgv(): string[] {
  return ['list-sessions', '-F', '#{session_name}']
}

/**
 * Argv for the lookup by session id: one line per session, its name and its
 * {@link TMUX_SESSION_ID_OPTION}, separated by a tab. `-u` as in {@link tmuxListAllArgv}.
 */
function sessionIdsArgv(): string[] {
  return ['-u', 'list-sessions', '-F', `#{session_name}\t#{${TMUX_SESSION_ID_OPTION}}`]
}

/**
 * What is read about a session's current pane: the process tmux started in it, its terminal
 * device, and the window's name (last, as the only field a person writes). tmux names a
 * window after the program in it until a person renames it.
 */
const TMUX_PANE_FORMAT = '#{pane_pid}\t#{pane_tty}\t#{window_name}'

/**
 * Argv that prints, tab-separated, the process tmux started in a session's current pane, the
 * pane's terminal device and the name of its window (the title tmux shows). For a session
 * that does not exist it prints an empty line and exits 0.
 */
export function tmuxPaneArgv(name: string): string[] {
  return ['-u', 'display-message', '-p', '-t', paneTarget(name), TMUX_PANE_FORMAT]
}

/**
 * {@link tmuxHasSessionArgv} and {@link tmuxPaneArgv} in one tmux call: it fails when the
 * session does not exist, and prints the pane's line when it does.
 */
export function tmuxLivePaneArgv(name: string): string[] {
  return ['-u', 'has-session', '-t', sessionTarget(name), ';', ...tmuxPaneArgv(name).slice(1)]
}

/**
 * `argv` (of {@link tmuxPaneArgv} or {@link tmuxLivePaneArgv}) with a second line printed after
 * the pane's: `1` when the pane is dead.
 */
function withPaneDead(argv: string[], name: string): string[] {
  return [...argv, ';', 'display-message', '-p', '-t', paneTarget(name), '#{pane_dead}']
}

/** The `pid`, `tty` and `title` of a pane, from the three fields tmux printed for it. */
function paneFields(
  pid: string | undefined,
  tty: string | undefined,
  title: string | undefined,
): Pick<FoundSession, 'pid' | 'tty' | 'title'> {
  return {
    pid: /^\d+$/.test(pid ?? '') ? Number(pid) : null,
    tty: nonEmptyString(tty),
    title: nonEmptyString(title),
  }
}

/**
 * {@link paneFields} of {@link withPaneDead}'s output, all null for none, and whether the pane is
 * alive: a dead one is kept on the screen by `remain-on-exit`.
 */
function paneOfOutput(out: string | null): Pick<FoundSession, 'alive' | 'pid' | 'tty' | 'title'> {
  const [line = '', dead] = (out ?? '').split('\n')
  const [pid, tty, ...name] = line.split('\t')
  return { alive: dead !== '1', ...paneFields(pid, tty, name.join('\t')) }
}

/**
 * Argv for the `list` part: one line per session, tab-separated: its name, whether its active
 * pane is dead, its {@link TMUX_SESSION_ID_OPTION}, the process tmux started in that pane and
 * the pane's terminal device, the name of its current window and the
 * folder the session was opened in (last, since only a path may hold a tab: tmux 3.8 refuses
 * a window name with one and drops it from a name a program sets). That folder is
 * `session_path`, as given at launch:
 * the pane's current path is the server's own folder for a moment after a launch, and is empty
 * for a dead pane. `-u` makes tmux print UTF-8 whatever the locale: without it,
 * under `LANG=C` or an empty environment (cron, launchd), tmux prints `_` for each tab and for
 * each non-ASCII character of a path.
 */
export function tmuxListAllArgv(): string[] {
  return [
    '-u',
    'list-sessions',
    '-F',
    `#{session_name}\t#{pane_dead}\t#{${TMUX_SESSION_ID_OPTION}}\t${TMUX_PANE_FORMAT}\t#{session_path}`,
  ]
}

/**
 * Parses {@link tmuxListAllArgv}'s output. A session whose pane is dead is not alive. A line
 * that is not in the format is left out.
 */
export function parseTmuxSessions(stdout: string): FoundSession[] {
  return readTmuxSessions(stdout).sessions
}

/** {@link parseTmuxSessions}, with whether every line was in the format. */
function readTmuxSessions(stdout: string): SessionListing {
  const found: FoundSession[] = []
  let complete = true
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const [name, dead, id, pid, tty, ...rest] = line.split('\t')
    if (
      name === undefined ||
      name === '' ||
      dead === undefined ||
      id === undefined ||
      rest.length < 2
    ) {
      complete = false
      continue
    }
    // The window name, then the path. The path is absolute, so it starts at the first tab
    // followed by `/`: a name that held a tab (an older tmux) would not shift it.
    const tail = rest.join('\t')
    const cut = tail.indexOf('\t/') === -1 ? tail.indexOf('\t') : tail.indexOf('\t/')
    found.push({
      cwd: tail.slice(cut + 1),
      harness: null,
      alive: dead !== '1',
      lastOutputAt: null,
      handle: name,
      sessionId: decodeSessionId(id),
      ...paneFields(pid, tty, tail.slice(0, cut)),
    })
  }
  return { sessions: found, complete }
}

/**
 * Whether a failed tmux call says there is no server, so no session exists at all: the two
 * messages tmux 3.8 printed (docs/planning/research/tmux.md). Any other connect failure is
 * not taken for "no server".
 */
function noTmuxServer(stderr: string): boolean {
  return /no server running on |error connecting to .*\(No such file or directory\)/.test(stderr)
}

/** Argv for `tmux capture-pane -p -t <name>`: prints the pane's visible text to stdout. */
export function tmuxCapturePaneArgv(name: string): string[] {
  return ['capture-pane', '-p', '-t', paneTarget(name)]
}

/** Argv for `tmux kill-session -t <name>`: ends the session and signals what runs in it. */
export function tmuxKillSessionArgv(name: string): string[] {
  return ['kill-session', '-t', sessionTarget(name)]
}

/** Argv for `tmux send-keys -t <name> Escape`: stops what the agent in the session is doing, leaving it open. */
export function tmuxInterruptArgv(name: string): string[] {
  return ['send-keys', '-t', paneTarget(name), 'Escape']
}

/**
 * Argv for `tmux rename-window -t <name> -- <title>`: the title of the session's current window,
 * which the program in it no longer changes. tmux expands a format in the title, and a
 * `#(command)` in one runs that command, so each `#` is doubled, which stands for a plain `#`.
 * Before a `[` tmux stores both and its status line draws them as one, where a single `#[` would
 * be read as a style and not be shown. A last `;` would end the tmux command, so it is escaped.
 */
export function tmuxRenameWindowArgv(name: string, title: string): string[] {
  const literal = title.replace(/#/g, '##').replace(/;$/, '\\;')
  return ['rename-window', '-t', paneTarget(name), '--', literal]
}

/** How long the wait poll pauses between looks at the pane. */
const POLL_MS = 500
/** Status polls in a row that may fail while the session still exists before a waiting launch gives up. */
const MAX_FAILED_POLLS = 3

/**
 * Whether this process runs inside a tmux client (the `TMUX` environment variable is set).
 *
 * @experimental an `attach` part is planned to replace the tmux-specific attach helpers.
 */
export function insideTmux(): boolean {
  return process.env['TMUX'] !== undefined
}

/**
 * The tmux host: drives a detached tmux session per launch through the `tmux` binary, which must be on PATH.
 * Runs on darwin and linux only (on Windows it is unavailable; run it inside WSL). Keeps no state of its own;
 * sessions are found again by the caller's session id, in the name or stored on the session.
 */
export function makeTmuxHost(opts: {
  runner?: CommandRunner | undefined
  available?: (() => boolean) | undefined
  /** Defaults to {@link insideTmux}. */
  inside?: (() => boolean) | undefined
  /** The wait poll's pause and clock (epoch ms); tests replace them. */
  sleep?: ((ms: number) => void) | undefined
  now?: (() => number) | undefined
}): Host {
  const sleep = opts.sleep ?? sleepSync
  const now = opts.now ?? Date.now
  const runner = (): CommandRunner => resolveRunner('tmux', opts.runner)

  /** Whether a session with exactly this name exists: what {@link liveSession} asks for each candidate name. */
  type SessionProbe = (name: string, cwd: string) => boolean

  /** Whether a tmux call succeeded, for the parts that never throw: false when the runner throws too. */
  const did = (argv: string[], opts: CommandRunOptions): boolean =>
    quietRun(runner(), argv, opts) !== null

  const hasSession: SessionProbe = (name, cwd) =>
    did(tmuxHasSessionArgv(name), { cwd, timeoutMs: 10_000 })

  /** The sessions of a {@link sessionIdsArgv} listing, each with the id it stores, or ''. */
  const idRows = (stdout: string): { name: string; id: string }[] =>
    stdout
      .split('\n')
      .map((line) => {
        const [name = '', id = ''] = line.trim().split('\t')
        return { name, id }
      })
      .filter((r) => r.name !== '')

  /**
   * Those of `rows` opened for `sessionId`: see {@link listedName}. None for an empty id, which
   * would otherwise match every session that stores none, the person's own among them.
   */
  const rowsOf = (rows: { name: string; id: string }[], sessionId: string): string[] => {
    if (sessionId === '') return []
    const stored = encodeSessionId(sessionId)
    const derived = tmuxIdSessionName(sessionId)
    const suffix = `-${derived.slice('sd-'.length)}`
    const found = rows.filter((r) => r.id === stored)
    const old = (r: { name: string; id: string }): boolean =>
      r.id === '' && r.name !== derived && r.name.startsWith('sd-') && r.name.endsWith(suffix)
    return (found.length > 0 ? found : rows.filter(old)).map((r) => r.name)
  }

  /**
   * The live session opened for `sessionId` under another name than {@link tmuxIdSessionName}: the
   * one listed session that stores the id (a caller's name, or a waited run's), else the one
   * named `sd-<run>-<id>` ({@link tmuxRunSessionName}) that stores none, which was opened before
   * ids were stored. Null when there is none, or more than one.
   */
  const listedName = (sessionId: string, cwd: string): string | null => {
    const out = quietRun(runner(), sessionIdsArgv(), { cwd, timeoutMs: 10_000 })
    const found = rowsOf(idRows(out ?? ''), sessionId)
    return found.length === 1 ? found[0]! : null
  }

  /**
   * Throws when a session is open for `sessionId` under another name than `name`, or when tmux
   * cannot say. With the name itself, tmux refuses the launch.
   */
  const refuseOpen = (sessionId: string, name: string, cwd: string): void => {
    const res = runner().run(sessionIdsArgv(), { cwd, timeoutMs: 10_000 })
    if (!ran(res) && !noTmuxServer(res.stderr)) {
      throw new Error(`tmux list-sessions failed: ${failureText(res)}`)
    }
    const rows = ran(res) ? idRows(res.stdout) : []
    const derived = tmuxIdSessionName(sessionId)
    const open = [
      ...rowsOf(rows, sessionId),
      ...rows.map((r) => r.name).filter((n) => n === derived),
    ]
    const other = open.find((n) => n !== name)
    if (other !== undefined) {
      throw new Error(`tmux new-session failed: session '${sessionId}' is open as ${other}`)
    }
  }

  /**
   * The live tmux session for a request: the one bound to its session id (named from the id, or
   * storing it), else (a session opened before names were bound to ids)
   * the cwd's; null when none exists. A request without an id only ever has the cwd's name.
   * `cwdFallback: false` (`close`, `interrupt`, `retitle`) never falls back for a request with an id: the cwd's name
   * could belong to a different session in that directory, and stopping it is not undoable.
   */
  const liveName = (target: FindQuery, cwdFallback = true): string | null =>
    liveSession(target, cwdFallback)?.name ?? null

  /**
   * {@link liveName} with the session id the name is bound to: the request's, or null for the
   * cwd's name, which was opened without one.
   */
  const liveSession = (
    target: FindQuery,
    cwdFallback = true,
    exists: SessionProbe = hasSession,
  ): { name: string; sessionId: string | null } | null => {
    const { sessionId } = target
    if (sessionId !== undefined) {
      const idName = tmuxIdSessionName(sessionId)
      if (exists(idName, target.cwd)) return { name: idName, sessionId }
      const listed = listedName(sessionId, target.cwd)
      if (listed !== null) return { name: listed, sessionId }
      if (!cwdFallback) return null
    }
    const cwdName = tmuxSessionName(target.cwd)
    return exists(cwdName, target.cwd) ? { name: cwdName, sessionId: null } : null
  }

  /**
   * Hold until the session's process exits and return its exit status, the way `terminal` does.
   * At `req.wait.timeoutMs` the session is killed (`kill-session` signals what runs in it) and
   * {@link WAIT_TIMEOUT_EXIT} comes back. A session that vanishes (someone closed it) reports 1.
   * The dead pane is killed on the way out so a finished run leaves no session behind.
   *
   * Synchronous on purpose: `Host.terminal` returns the exit code and every part is sync, so
   * the poll blocks this process until the session ends. A caller that waits is usually a
   * scheduled run with nothing else to do meanwhile; an async wait would change the `Host`
   * contract for every host.
   */
  const waitForExit = (name: string, req: CommandRequest): number => {
    const limit = req.wait?.timeoutMs
    const deadline = limit === undefined ? undefined : now() + limit
    const kill = (): void => {
      runner().run(tmuxKillSessionArgv(name), { cwd: req.cwd, timeoutMs: 10_000 })
    }
    let failedPolls = 0
    for (;;) {
      const res = runner().run(tmuxPaneStatusArgv(name), { cwd: req.cwd, timeoutMs: 10_000 })
      if (!ran(res)) {
        // A session someone closed reports 1. A poll that failed while the session still exists
        // (a slow tmux under load) is retried; after MAX_FAILED_POLLS in a row the session is
        // killed rather than left running unwatched.
        if (!ran(runner().run(tmuxHasSessionArgv(name), { cwd: req.cwd, timeoutMs: 10_000 }))) {
          return 1
        }
        if (++failedPolls >= MAX_FAILED_POLLS) {
          kill()
          return 1
        }
        sleep(POLL_MS)
        continue
      }
      failedPolls = 0
      const [dead, status] = res.stdout.trim().split(/\s+/)
      if (dead === '1') {
        kill()
        const code = Number(status)
        return Number.isFinite(code) ? code : 1
      }
      if (deadline !== undefined && now() >= deadline) {
        kill()
        req.wait?.onDeadline?.()
        return WAIT_TIMEOUT_EXIT
      }
      sleep(POLL_MS)
    }
  }

  /**
   * Opens the session and returns its name. A caller's name that is taken is tried again with
   * `-2`, `-3` and so on: tmux itself refuses a duplicate, so two launches at once cannot get
   * one name. The derived names stay as they are, since a duplicate there means the session for
   * that id or folder is open. A caller's name hides that, so before each try the sessions are
   * asked for the id. Only two launches at once, with one id and two names, can both pass. A
   * waiting run with no name of its own is not asked: its name is its run's, and it may share the id.
   */
  const create = (req: CommandRequest): string => {
    const wanted = requestedName(req)
    const named = callerName(req.name) !== undefined
    const oneOfId = named || req.wait?.runId === undefined
    for (let n = 1; ; n++) {
      const name = n === 1 ? wanted : `${wanted}-${n}`
      const argv = createArgv(req, name)
      if (oneOfId && req.sessionId !== undefined) refuseOpen(req.sessionId, name, req.cwd)
      const res = runner().run(argv, { cwd: req.cwd, timeoutMs: 60_000 })
      if (ran(res)) return name
      if (!named || n >= MAX_NAME_TRIES || !/duplicate session: /.test(res.stderr)) {
        throw new Error(`tmux new-session failed: ${failureText(res)}`)
      }
    }
  }

  return {
    name: 'tmux',
    // tmux has no native Windows build; it runs under WSL.
    platforms: ['darwin', 'linux'],
    platformHint: { win32: 'run inside WSL' },
    available() {
      if (opts.available !== undefined) return opts.available()
      return supportsPlatform(this) && onPath('tmux')
    },
    terminal(req) {
      const name = create(req)
      return req.wait === undefined ? 0 : waitForExit(name, req)
    },
    session: sessionViaTerminal,
    send(req: SendRequest): SendReceipt {
      // tmux has no delivery-confirmation mechanism at all (no `turn_started`
      // equivalent — `docs/planning/research/tmux.md`'s "Reading output" section:
      // no app-aware idle/consumption signal exists), so `ack` is
      // always false regardless of how the sends went.
      //
      // Three invocations: `load-buffer` (text arrives via stdin, never in
      // argv), then `paste-buffer` (pastes it, preserving embedded newlines;
      // see `tmuxLoadBufferArgv`), then `send-keys ... Enter` to submit.
      // When the paste succeeds and this last Enter call fails, the text is in the
      // pane's input, and a retry would paste it a second time: `uncertain`.
      const name = liveName(req)
      if (name === null) return { accepted: false, ack: false }
      const run = { cwd: req.cwd, timeoutMs: 15_000 }
      if (!did(tmuxLoadBufferArgv(name), { ...run, input: req.text })) {
        return { accepted: false, ack: false }
      }
      let pasted: SendReceipt = { accepted: false, ack: false }
      try {
        pasted = delivery(runner().run(tmuxPasteBufferArgv(name), run))
      } catch {
        // It did not run.
      }
      if (!pasted.accepted || pasted.uncertain === true) {
        // `paste-buffer -d` only deletes on success; do not leave the text loaded in the server.
        did(['delete-buffer', '-b', tmuxBufferName(name)], run)
        return pasted
      }
      return did(tmuxSendEnterArgv(name), run)
        ? { accepted: true, ack: false }
        : { accepted: true, ack: false, uncertain: true }
    },
    find(query: FindQuery): FoundSession[] {
      // The call that says a session exists also prints its pane's process, terminal and
      // window name, so they cost no call of their own. A named or a waited
      // run's session is found by listing instead, and they are then read separately.
      const panes = new Map<string, ReturnType<typeof paneOfOutput>>()
      const live = liveSession(query, true, (name, cwd) => {
        const argv = withPaneDead(tmuxLivePaneArgv(name), name)
        const out = quietRun(runner(), argv, { cwd, timeoutMs: 10_000 })
        if (out !== null) panes.set(name, paneOfOutput(out))
        return out !== null
      })
      if (live === null) return []
      const { alive, ...pane } =
        panes.get(live.name) ??
        paneOfOutput(
          quietRun(runner(), withPaneDead(tmuxPaneArgv(live.name), live.name), {
            cwd: query.cwd,
            timeoutMs: 10_000,
          }),
        )
      // tmux cannot identify which harness runs inside the pane (no tagging is
      // written anywhere in this codebase today), and has no output-recency
      // signal (docs/planning/research/tmux.md: "no idle signal comparable to
      // Orca's") — both come back as the "can't tell" values. The handle is the
      // tmux session name, which a caller can attach to. A session found by the
      // cwd's name was opened without an id.
      return [
        {
          cwd: query.cwd,
          harness: null,
          alive,
          lastOutputAt: null,
          handle: live.name,
          sessionId: live.sessionId,
          ...pane,
        },
      ]
    },
    list(): SessionListing {
      // Every session on the server, the person's own included. No server means no session,
      // which is a complete answer; any other failure may hide sessions.
      try {
        const res = runner().run(tmuxListAllArgv(), { cwd: tempCwd(), timeoutMs: 10_000 })
        if (ran(res)) return readTmuxSessions(res.stdout)
        return { sessions: [], complete: noTmuxServer(res.stderr) }
      } catch {
        return { sessions: [], complete: false }
      }
    },
    capture(query: FindQuery): string | null {
      const name = liveName(query)
      if (name === null) return null
      return quietRun(runner(), tmuxCapturePaneArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    ...focusParts((query, act) => {
      // switch-client needs an attached client, which exists only when $TMUX is set.
      if (!(opts.inside ?? insideTmux)()) {
        return notFocused('unsupported', 'Only a program inside tmux can switch to a session.')
      }
      const run = { cwd: query.cwd, timeoutMs: 10_000 }
      // A has-session that exits nonzero means "no such session" (or no server, which starts
      // with the first session). One that did not run to an exit is tmux itself not answering.
      let trouble: FocusResult | undefined
      const live = liveSession(query, true, (name) => {
        const argv = tmuxHasSessionArgv(name)
        const res = runner().run(argv, run)
        if (res.neverExited === true) {
          trouble ??= focusFailure('tmux', argv, res, 'host-unavailable') ?? undefined
        }
        return ran(res)
      })
      if (live === null) return trouble ?? noSessionToFocus(query)
      if (!act) return FOCUSED
      return focusMove('tmux', runner(), tmuxSwitchClientArgv(live.name), run)
    }),
    close(query: FindQuery): boolean {
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxKillSessionArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    interrupt(query: FindQuery): boolean {
      // Like `close`: a request with an id never falls back to the cwd's session.
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxInterruptArgv(name), { cwd: query.cwd, timeoutMs: 10_000 })
    },
    retitle(query: FindQuery, title: string): boolean {
      const line = oneLine(title)
      if (line === '') return false
      // Like `close`: a request with an id never falls back to the cwd's session.
      const name = liveName(query, false)
      if (name === null) return false
      return did(tmuxRenameWindowArgv(name, line), { cwd: query.cwd, timeoutMs: 10_000 })
    },
  }
}
