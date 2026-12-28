/**
 * The host contract — somewhere on this machine a person's work can be put
 * in front of them: a terminal tab, a workspace in a multiplexer, a desktop
 * agent app.
 *
 * A host fulfils the contract in PARTS. Each part is an optional method, so
 * an app that can open an agent session but not an arbitrary command (a
 * desktop Claude or Codex) is still a host; a caller asks for the part it
 * needs through {@link requirePart} and gets a named error when the host
 * lacks it, never a silent fallback to a different host — the person chose
 * this one.
 */

import {
  classifyFailure,
  ran,
  type CommandFailureKind,
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
  type EnvOverrides,
} from '@osdlc/command-seam'
import { err, ok, type Err, type Failure, type Result } from '@osdlc/result'
import { field, nonEmptyString, parseJsonOrNull } from './json.ts'
import { which } from './util.ts'

import { z } from 'zod'

import type { ClaudeLaunchFlags, Harness } from './harness.ts'

/**
 * Every host in {@link HOST_NAMES} is a WRAPPER: it opens a terminal or
 * workspace and runs `harnessArgv(req.harness, req.binary, req.prompt, req)`
 * (`./harness.ts`) in it, so any host opens any {@link Harness}. `HostName`
 * names WHERE; `Harness` (`./harness.ts`) names WHICH.
 */
export type HostName = (typeof HOST_NAMES)[number]

/**
 * Every {@link HostName}, in a fixed order, for building the host registry and the
 * `z.enum` schema below.
 */
export const HOST_NAMES = [
  'terminal',
  'orca',
  'cmux',
  'tmux',
  'herdr',
  'herdr-app',
  'otty',
  'wezterm',
  'vscode',
  'jetbrains',
  'window',
] as const

/**
 * `z.enum` over {@link HOST_NAMES}: the one schema a `host`-shaped config
 * field or CLI flag validates against, so a new host is added in exactly one
 * place.
 */
export const HostNameSchema = z.enum(HOST_NAMES)

/**
 * Open an interactive coding-agent session with `prompt` as its first
 * message. Other harnesses ignore the Claude-only flags; `via`, `model` and `effort` apply to
 * claude, codex and pi.
 */
export interface SessionRequest extends ClaudeLaunchFlags {
  cwd: string
  harness: Harness
  /**
   * The harness's executable: a name on PATH or an absolute path, or a launcher
   * prefix (`['npx', '-y', 'claude']`) whose words lead the argv.
   */
  binary: string | readonly string[]
  prompt: string
  /** Tab / workspace title for hosts that show one. */
  title: string
  /**
   * The caller's readable name for the session, fixed for its life (`PR-1234-fix-login`). `tmux`
   * names the tmux session after it: anything outside `[A-Za-z0-9_-]` becomes `-`, it is cut to
   * 64 characters, and a name already taken gets `-2`, `-3` and so on. Give a `sessionId` too:
   * the later parts find a named session by its id, never by the name or by `cwd` alone. Every
   * other host ignores it and shows `title`.
   */
  name?: string | undefined
  /** Env vars set on the harness process; an `undefined` value unsets that var. */
  env?: EnvOverrides | undefined
  /**
   * A command prefix the harness argv runs under (`wrapperSession`): `wrap` then
   * the harness's own argv, e.g. `my-wrapper run --id <id> --`. Env applies to
   * the whole command, so the wrapper sees the session tags too.
   */
  wrap?: string[] | undefined
  /**
   * The caller's id for this session. A host binds the pane it opens to it, so a
   * later `send`/`find`/`focus`/`capture`/`close` with the same `sessionId` finds
   * THIS pane even when another session shares the working directory. The
   * harness's own id is {@link ClaudeLaunchFlags.conversationId}.
   */
  sessionId?: string | undefined
  /** The resolved model passed as the harness's model flag (claude, codex, pi; another harness refuses one). */
  model?: string | undefined
  /** The resolved effort passed as the harness's effort flag (claude, codex, pi; another harness refuses one). */
  effort?: string | undefined
  /** The launch mode the model needs, as flags before the model flag (codex `--oss --local-provider ollama`). */
  via?: readonly string[] | undefined
  /** Argv a per-launch observation adds before the prompt (pi: `--session-id`, `-e <extension>`). */
  injectedArgv?: readonly string[] | undefined
  /** A visible run's wait ({@link WaitRequest}); only a host that can wait ({@link hostCanWait}) honours it. */
  wait?: WaitRequest | undefined
  /**
   * Whether the new pane comes to the front. Defaults to true; `false` opens it in the
   * background on `orca` and `herdr-app`, and `host.focus` brings it forward later. `window`
   * does not raise the app for `false`, but the app may still come forward. Every other host
   * ignores this field: `tmux`, `cmux`, `herdr` and `otty` always open in the background.
   */
  focus?: boolean | undefined
}

/**
 * Hold the launch until what it opened exits (a visible scheduled run): the host
 * returns the process's own exit code, or {@link WAIT_TIMEOUT_EXIT} after killing the session
 * at `timeoutMs`. `runId` names the session on `tmux` so a person can find it
 * (`tmux attach -t …`); `window` has no name to give.
 */
export interface WaitRequest {
  runId?: string | undefined
  /** The time left, milliseconds; unset waits as long as the process runs. */
  timeoutMs?: number | undefined
  /**
   * Called by the host when it killed the session because `timeoutMs` ran out, before it
   * returns. The only reliable sign of a deadline kill: a process may itself exit
   * {@link WAIT_TIMEOUT_EXIT}.
   */
  onDeadline?: (() => void) | undefined
}

/** The exit code a waiting host reports for a session it killed at the deadline (the `timeout(1)` convention). */
export const WAIT_TIMEOUT_EXIT = 124

/**
 * Hosts that can hold a launch until the session exits, when asked to ({@link WaitRequest}).
 *
 * @experimental to become a declaration on the host, like `acksSend`.
 */
export function hostCanWait(host: HostName): boolean {
  return host === 'tmux' || host === 'window'
}

/** Run a command in a terminal the person can see. */
export interface CommandRequest {
  cwd: string
  argv: string[]
  title: string
  /** See {@link SessionRequest.name}. */
  name?: string | undefined
  /**
   * Env vars set on the command, as {@link SessionRequest.env} is on a harness. Hosts
   * apply it with `commandArgv` or `commandLine`, so the agents started from a workspace
   * shell inherit them. `wrapperSession` folds a session's env into `argv` itself and leaves this unset.
   */
  env?: EnvOverrides | undefined
  /**
   * The caller's session id to bind the pane to; see {@link SessionRequest.sessionId}. The
   * command also finds it in {@link SESSION_ID_ENV}.
   */
  sessionId?: string | undefined
  /** See {@link SessionRequest.wait}. */
  wait?: WaitRequest | undefined
  /** See {@link SessionRequest.focus}. */
  focus?: boolean | undefined
}

/**
 * Deliver `text` into a session that is ALREADY OPEN at `cwd`. Each host
 * turns the request into its own target at send time. With `sessionId` it
 * resolves the pane bound to that session at launch (tmux names its
 * session from the id or stores the id on it, otty tags the title, wezterm/orca/herdr remember the pane
 * id, herdr-app labels the terminal, cmux marks the workspace's description, vscode
 * tracks the terminal); without one, or on a host that cannot bind
 * an id (jetbrains), it falls back to `cwd`: Orca lists the worktree's
 * terminals and sends to a live agent's runtime handle; tmux derives
 * the fallback session name from `cwd` (`tmuxSessionName`).
 */
export interface SendRequest extends FindQuery {
  text: string
  /**
   * The harness of the session being addressed.
   * A host that can attribute terminals to a harness narrows to the one matching
   * terminal and refuses when there is not exactly one, rather than risk typing
   * into a different session.
   */
  harness?: Harness
}

/**
 * A query for live sessions, for deciding whether a recorded session is still
 * open. `sessionId` is the caller's session id when the caller has one
 * (a session launched before ids were bound has no pane bound to its id, so the
 * host falls back to `cwd`).
 */
export interface FindQuery {
  cwd: string
  sessionId?: string | undefined
}

/** One live-or-dead session a host found: at a queried cwd (`find`), or anywhere it shows one (`list`). */
export interface FoundSession {
  /** The queried cwd from `find`; from `list`, the folder the host reports for the pane (empty when it reports none). */
  cwd: string
  /** Best-known harness identity, or null when the host cannot tell (e.g. tmux — see `hosts/tmux.ts`). */
  harness: Harness | null
  /**
   * Whether an agent (or, for some hosts, any terminal) is live there. On tmux false is a dead
   * pane, kept by `remain-on-exit`. `listHarnessProcesses` places no process in a session that is
   * false and has a `tty`.
   */
  alive: boolean
  /** ISO timestamp of last output, or null when the host has no such signal (tmux always null). */
  lastOutputAt: string | null
  /**
   * The host's own identifier for the pane: Orca's terminal handle (`term_…`), tmux's session
   * name, a pane id elsewhere; null for hosts without one. Good until the host app restarts:
   * Orca, herdr and WezTerm issue new ids then. The id that lasts is `sessionId`.
   */
  handle?: string | null
  /**
   * The caller's session id the pane was opened for ({@link CommandRequest.sessionId}); null when
   * it was opened without one or the host has no record of it. Absent from a host that cannot
   * report it.
   */
  sessionId?: string | null
  /**
   * The title the host shows for the pane now: the name a person gave its tab, or the one the
   * program in it set. Not the title the session was opened with. Null when the host reports
   * none; absent from a host that cannot report it.
   */
  title?: string | null
  /**
   * A process in the pane: the one the host started in it (tmux's `pane_pid`, usually a
   * shell), or the one in its foreground (`herdr-app`). Null when the host reports none for
   * this pane; absent from a host that cannot report it. `listHarnessProcesses` places a
   * process in the pane when it is this one or was started under it.
   */
  pid?: number | null
  /**
   * The pane's terminal device, such as `/dev/ttys012`. Null when the host reports none for
   * this pane; absent from a host that cannot report it.
   */
  tty?: string | null
  /**
   * Every harness process found in the pane, in process-table order: a harness a person
   * started after another, one that runs another harness's CLI as a child, one a wrapper
   * script started. Set only by `listHarnessProcesses`, and only on a session whose pane it
   * could match: the host reports a `pid` or a `tty` for it, or marks its panes in the
   * environment ({@link Host.paneEnv}). An empty array means none was found in the pane the
   * host reported, which for tmux is the session's current pane. A host that marks its panes
   * has it left off while a harness process is running whose environment could not be read
   * (such as another user's): that process may be in any of them.
   */
  processes?: HarnessProcess[]
}

/**
 * One running harness process, as `listHarnessProcesses` reports it.
 *
 * @experimental placing a process in a host's pane has been run on macOS only, and the file
 * Claude Code keeps per process is not documented.
 */
export interface HarnessProcess {
  harness: Harness
  pid: number
  /** The process that started it. */
  ppid: number
  /** Its working folder, or null when that could not be read. */
  cwd: string | null
  /** Its terminal device, such as `/dev/ttys012`, or null for a process with none (a headless run). */
  tty: string | null
  /**
   * The harness's own id for the conversation the process has open, where it can be read: from
   * the file the harness keeps for the process (Claude Code), else from an id on its command
   * line. Null otherwise. A harness can start another conversation inside one process
   * (`/clear`); only an id read from the harness's own file follows that. It is the value a
   * `session` part returns under the same name.
   */
  conversationId: string | null
  /**
   * The caller's session id the process was started for: {@link SESSION_ID_ENV} in its
   * environment, which every host sets on a session opened with an id. Null otherwise. On macOS
   * it is read the same way as {@link HarnessProcess.env}, so it can hold the text of the next
   * variable, a secret included.
   */
  sessionId: string | null
  /**
   * The variables asked for with `envKeys` that the process has in its environment, by name. A
   * variable it does not have is absent, and one set to nothing is an empty string. Empty when
   * the environment could not be read. Absent when `envKeys` was not given.
   *
   * On macOS, text shaped like `NAME=` after a space inside another value is read as a variable
   * of its own. Only names made of letters, digits and `_`, not starting with a digit, are
   * found: a variable with any other name is read as part of the value before it, so a value
   * here can hold another variable's, a secret included.
   */
  env?: Readonly<Record<string, string>>
  /** The host whose pane the process runs in, when one of the hosts asked shows that pane. */
  host?: string
  /** That pane's {@link FoundSession.handle}. */
  handle?: string
}

/** Why a session was not, or cannot be, brought forward: the `kind` of a {@link FocusFailure}. */
export type FocusFailureKind =
  /** The host shows no such session. A caller can offer to open one. */
  | 'not-found'
  /** The host's app is not running, is not installed or did not answer. Start it, or retry. */
  | 'host-unavailable'
  /** This host, or this caller's place in it, cannot bring a session forward. Nothing to retry. */
  | 'unsupported'
  /** The host answered and bringing the session forward did not work; `detail` is what the host printed. */
  | 'failed'

/**
 * Why a session was not brought forward, in the `@osdlc/result` shape: a `kind` to branch on,
 * a `message` for a person, and, where the host has them, a `hint` (what to do next) and a
 * `detail` (the host command's own output).
 */
export type FocusFailure = Failure<FocusFailureKind>

/**
 * What {@link HostParts.focusResult} and {@link HostParts.canFocus} return: `{ ok: true }`, or
 * `{ ok: false, error }` with a {@link FocusFailure}.
 */
export type FocusResult = Result<void, FocusFailure>

/** What `list` returns: every session a host shows, and whether that is all of them. */
export interface SessionListing {
  sessions: FoundSession[]
  /**
   * False when the host could not be read in full: its app did not answer, a page of a long
   * listing was missing, or one window failed. A session absent from an incomplete listing may
   * still be running, so a caller must not treat it as gone. True with no sessions means the
   * host shows none (also when its server is known to be stopped).
   */
  complete: boolean
}

/** Ensure a workspace containing `cwd` is open in the host (see {@link HostParts.openWorkspace}). */
export interface OpenWorkspaceQuery {
  cwd: string
  /** Told, before a possibly slow open starts, what is about to happen (e.g. "opening /repo in WebStorm…"). */
  notice?: ((line: string) => void) | undefined
}

/** Which workspace holds `cwd`, and whether this call had to open it. */
export interface OpenedWorkspace {
  /** The workspace root that contains `cwd`. */
  root: string
  /** False when a workspace already contained `cwd`, so nothing was opened. */
  opened: boolean
}

/** How far a session's work has come, for {@link HostParts.progress}. */
export interface SessionProgress {
  /** From 0 (nothing done) to 1 (all done); a number outside that is taken as the nearer end. */
  fraction: number
  /** Short text shown beside the bar, such as the step's name. */
  label?: string | undefined
}

/** What a `send` attempt learned about whether the message actually landed. */
export interface SendReceipt {
  /** False for "nothing to send to" or "the host rejected/failed the send" — the caller tries the next route, same as a missing `send` part. */
  accepted: boolean
  /**
   * True only when the HOST ITSELF confirmed the harness CONSUMED the input
   * (Orca's `turn_started` stage, per `docs/planning/research/orca.md`'s
   * "send" section). False for "sent, but the host has no confirmation
   * mechanism" (tmux) or "sent, but the receiving process gave no stronger
   * signal than input-accepted". Other evidence (hook logs, session state)
   * is gathered by the caller, not reported here. A caller can treat `accepted && ack` as delivered and
   * `accepted && !ack` as unconfirmed.
   */
  ack: boolean
  /**
   * True when the host cannot tell whether the text landed: its app says so
   * (herdr's `timeout` / `agent_prompt_stalled`, Orca's input-accepted without a
   * `turn_started` stage), gave no answer before it was stopped or closed the
   * connection, or took the text and not the Enter after it. The text may well be in
   * the session, so a caller must not send it again.
   */
  uncertain?: boolean
}

/**
 * The parts a host may fulfil. `terminal` returns the exit code to report:
 * the process's own for a host that waits on it, 0 for one that hands the
 * work to another app. `session` returns that same exit code alongside
 * `conversationId`, the harness's own id for the session it just started
 * when one can be found (`wrapperSession` resolves codex's), so a caller can
 * look a launch back up by it; `null` when there is no such id or a
 * best-effort lookup came up empty. `send`
 * delivers into an already-open session — `terminal`/`session`
 * both OPEN something new, `send` never does. `find` answers
 * "what's live at this cwd right now", so a caller can tell whether a
 * recorded hands-off session is still open — it never opens
 * or delivers anything. Each throws `Error` carrying the host's stderr on
 * failure — except `send`, `find`, `list`, the focus parts, `capture`, `close`, `interrupt`, `retitle` and `progress`, which report a failed attempt
 * through their own return value (`SendReceipt.accepted: false`, an empty
 * `FoundSession[]`, `complete: false`, a `FocusFailure`, `null`, `false`) rather than throwing, since "the target session is
 * gone/unreachable" and "nothing is running there" are both ordinary,
 * expected outcomes for a caller trying the next delivery route or
 * reconciling stale state, not exceptional ones.
 */
export interface HostParts {
  session(req: SessionRequest): { exitCode: number; conversationId: string | null }
  terminal(req: CommandRequest): number
  send(req: SendRequest): SendReceipt
  find(query: FindQuery): FoundSession[]
  /**
   * Every session the host shows, whatever its folder and whoever opened it, each with the
   * folder the host reports and the caller's `sessionId` when one is bound. Never throws: a
   * listing that may miss sessions comes back with `complete: false` ({@link SessionListing}).
   * Only hosts whose app can list everything fulfil it.
   */
  list(): SessionListing
  /** Brings the live session (`query.sessionId`, else `query.cwd`) forward; false when there is none or the host call failed. */
  focus(query: FindQuery): boolean
  /** {@link HostParts.focus}, saying why when the session was not brought forward. Never throws. */
  focusResult(query: FindQuery): FocusResult
  /**
   * Whether {@link HostParts.focus} has what it needs: the host answers and shows the session.
   * It moves nothing on screen. `ok` is not a promise: the focus call itself can still fail.
   * It asks the host, so it costs about what `find` costs. Never throws.
   */
  canFocus(query: FindQuery): FocusResult
  /** Recent screen text of the session (`query.sessionId`, else `query.cwd`); null when there is none or the host call failed. Never throws. */
  capture(query: FindQuery): string | null
  /**
   * Closes the pane of the session (`query.sessionId`, else `query.cwd`) and kills what runs in
   * it. True when the host reported the close succeeded; false when there is none or the host
   * call failed. Never throws. Only hosts with a real close command fulfil it.
   */
  close(query: FindQuery): boolean
  /**
   * Stops what the session (`query.sessionId`, else `query.cwd`) is doing without ending it (an
   * Escape keypress, Orca's interrupt-style input). True when the host reported the interrupt
   * sent; false when there is none or the host call failed. Never throws. Hosts without the part
   * cannot interrupt, and a caller reports them as unsupported.
   */
  interrupt(query: FindQuery): boolean
  /**
   * Changes the title the host shows for the session (`query.sessionId`, else `query.cwd`), such
   * as the step a workflow is at. Line breaks and other control characters become spaces. True
   * when the host reported it done; false when there is no such session, the title is blank or
   * the host call failed. Never throws. Like `close`, a query with an id never falls back to
   * another session in the folder. The program in the session can set its own title afterwards,
   * on a host that shows that one.
   */
  retitle(query: FindQuery, title: string): boolean
  /**
   * Shows how far the session (`query.sessionId`, else `query.cwd`) has come, where a person sees
   * it without opening the pane. True when the host reported it done; false when there is no such
   * session, or more than one, `fraction` is not a number, or the host call failed. Never throws.
   * Like `close`, a query with an id never falls back to another session in the folder.
   */
  progress(query: FindQuery, progress: SessionProgress): boolean
  /**
   * OPTIONAL: for a host whose terminals live inside a workspace (an IDE
   * project). Makes sure one containing `query.cwd` is open, opening the cwd's
   * git root when none is; idempotent. Throws `Error` on failure. Not called by
   * `send`/`find`/`focus`, which target sessions that already exist. The one
   * policy for when to call it is `ensureWorkspace` (`./open-workspace.ts`):
   * when its `enabled` argument is true, it runs before `session`/`terminal`.
   */
  openWorkspace(query: OpenWorkspaceQuery): OpenedWorkspace
}

/**
 * The name of one operation a host may fulfil (`terminal`, `session`, `send`, ...).
 */
export type HostPart = keyof HostParts

/**
 * One place a session can be opened: a name, the platforms it runs on, an availability
 * probe, and whichever {@link HostParts} it can fulfil.
 */
export interface Host extends Partial<HostParts> {
  readonly name: HostName
  /**
   * The OSes this host can run on, or `'all'`. Off-platform, `available()` is
   * false and the host is reported as "not supported on <os>".
   */
  readonly platforms: readonly NodeJS.Platform[] | 'all'
  /**
   * Per unsupported OS, how to get this host anyway (e.g. `win32: 'run inside WSL'`).
   * It is appended to "not supported on <os>". Only a hint: nothing probes for the
   * route it names.
   */
  readonly platformHint?: Partial<Record<NodeJS.Platform, string>>
  /**
   * True when this host's `send` normally reports `ack: true`, i.e. it can
   * confirm the harness consumed the input itself. A caller's delivery
   * receipt can treat a missing ack from such a host as
   * evidence the message was not taken in, unless the receipt is flagged
   * `uncertain` (the host itself cannot tell).
   */
  readonly acksSend?: boolean
  /**
   * The environment variable this host sets, in every process it starts in a pane, to that
   * pane's {@link FoundSession.handle}. `listHarnessProcesses` reads it to tell which pane a
   * process runs in, for a host that reports no process or terminal for its panes.
   */
  readonly paneEnv?: string
  /** False when the host does not support this OS, or the binary or app it drives is not on this machine. */
  available(): boolean
}

/** Every {@link HostName} mapped to its {@link Host}. */
export type HostRegistry = Record<HostName, Host>

/** What {@link HostPartMissing}'s message calls each part's action. */
const HOST_PART_ACTION: Record<HostPart, string> = {
  session: 'open an agent session',
  terminal: 'run a command',
  send: 'deliver a message into an already-open session',
  find: 'find live sessions at a cwd',
  list: 'list every session it shows',
  focus: 'bring a session forward',
  focusResult: 'say why a session was not brought forward',
  canFocus: 'tell whether a session can be brought forward',
  capture: 'read the recent screen text of a session',
  openWorkspace: 'open a workspace for a directory',
  close: 'close the pane of a session',
  interrupt: 'interrupt a session',
  retitle: 'change the title it shows for a session',
  progress: 'show the progress of a session',
}

/** Thrown when a host is asked for a part it does not fulfil. */
export class HostPartMissing extends Error {
  /** The host that lacks the part. */
  readonly host: HostName
  /** The part it lacks. */
  readonly part: HostPart

  constructor(host: HostName, part: HostPart) {
    super(`host '${host}' cannot ${HOST_PART_ACTION[part]}`)
    this.name = 'HostPartMissing'
    this.host = host
    this.part = part
  }
}

/** Whether `host` supports `platform` (default: this OS). */
export function supportsPlatform(
  host: Pick<Host, 'platforms'>,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return host.platforms === 'all' || host.platforms.includes(platform)
}

/** The named part of `host`, or throw {@link HostPartMissing}. */
export function requirePart<P extends HostPart>(host: Host, part: P): HostParts[P] {
  const fn = host[part]
  if (fn === undefined) throw new HostPartMissing(host.name, part)
  return fn.bind(host) as HostParts[P]
}

/** The {@link FocusResult} of a session that was, or can be, brought forward. */
export const FOCUSED: FocusResult = ok(undefined)

/** A failed {@link FocusResult}. */
export function notFocused(
  kind: FocusFailureKind,
  message: string,
  more: { hint?: string | undefined; detail?: string | undefined } = {},
): Err<FocusFailure> {
  return err({
    kind,
    message,
    ...(more.hint === undefined ? {} : { hint: more.hint }),
    ...(more.detail === undefined || more.detail === '' ? {} : { detail: more.detail }),
  })
}

/** `not-found`: the host answered and shows no session for the query. */
export function noSessionToFocus(query: FindQuery, why?: string): Err<FocusFailure> {
  const which = query.sessionId === undefined ? '' : ` for session '${query.sessionId}'`
  return notFocused('not-found', why ?? `No session is open at ${query.cwd}${which}.`)
}

/**
 * Why a host command that did not succeed leaves a session where it is, or null when it
 * succeeded. The reason comes from how the command failed, the same way for every host: a
 * missing binary or a timeout is `host-unavailable`, a folder that no longer exists is
 * `not-found`, and anything else (it exited nonzero, a signal ended it, it could not start) is
 * `onExit`: `host-unavailable` for a lookup, which then says nothing about the session, and
 * `failed` for the call that moves. `binary`
 * names the command in the message, which is the command's own when it printed one; `detail`
 * is everything it printed.
 */
export function focusFailure(
  binary: string,
  argv: readonly string[],
  res: CommandResult,
  onExit: 'host-unavailable' | 'failed',
): Err<FocusFailure> | null {
  const failure = classifyFailure(res, { binary, argv })
  if (failure === null) return null
  const kind = FOCUS_KIND_OF[failure.kind] ?? onExit
  const said = failure.kind === 'exit' ? errorEnvelopeMessage(res) : null
  return notFocused(kind, said ?? failure.message, { hint: failure.hint, detail: failure.detail })
}

/**
 * The message of a JSON error envelope, `{"error":{"code":…,"message":…}}`, which Orca and
 * herdr print for a failed command: the message, else the code. Null for any other output.
 */
function errorEnvelopeMessage(res: Pick<CommandResult, 'stdout' | 'stderr'>): string | null {
  for (const text of [res.stderr, res.stdout]) {
    const error = field(parseJsonOrNull(text), 'error')
    const said = nonEmptyString(field(error, 'message')) ?? nonEmptyString(field(error, 'code'))
    if (said !== null) return said
  }
  return null
}

/** The command failures that mean the same thing for a lookup and for the call that moves. */
const FOCUS_KIND_OF: Partial<Record<CommandFailureKind, FocusFailureKind>> = {
  'not-installed': 'host-unavailable',
  'not-executable': 'host-unavailable',
  timeout: 'host-unavailable',
  'bad-cwd': 'not-found',
}

/**
 * Runs one host command for a focus part: its stdout, or its {@link focusFailure}. A runner
 * that throws is `onExit` too.
 */
export function focusStep(
  binary: string,
  runner: CommandRunner,
  argv: string[],
  opts: CommandRunOptions,
  onExit: 'host-unavailable' | 'failed',
): Result<string, FocusFailure> {
  let res
  try {
    res = runner.run(argv, opts)
  } catch (thrown) {
    return notFocused(onExit, errorMessage(thrown))
  }
  return focusFailure(binary, argv, res, onExit) ?? ok(res.stdout)
}

/** {@link focusStep} for the command that brings the session forward. */
export function focusMove(
  binary: string,
  runner: CommandRunner,
  argv: string[],
  opts: CommandRunOptions,
): FocusResult {
  const moved = focusStep(binary, runner, argv, opts, 'failed')
  return moved.ok ? FOCUSED : moved
}

/** Runs one host command and gives its stdout, or null when it did not succeed. */
export type HostRead = (argv: string[], opts: CommandRunOptions) => string | null

/** A {@link HostRead} over {@link quietRun}: what a part that only needs the answer uses. */
export function quietRead(runner: CommandRunner): HostRead {
  return (argv, opts) => quietRun(runner, argv, opts)
}

/**
 * A {@link HostRead} for a focus part's lookups. It reads like {@link quietRead}, so a host's
 * lookup code serves `find` and focus alike, and it keeps the {@link focusFailure} of the
 * first command that did not succeed, which says whether the host answered at all. One
 * command is run once: a repeat with the same arguments gets the first answer.
 */
export function focusReader(
  binary: string,
  runner: CommandRunner,
): { read: HostRead; failure(): Err<FocusFailure> | undefined } {
  let failure: Err<FocusFailure> | undefined
  const seen = new Map<string, string | null>()
  return {
    read(argv, opts) {
      const key = argv.join('\0')
      const before = seen.get(key)
      if (before !== undefined) return before
      const step = focusStep(binary, runner, argv, opts, 'host-unavailable')
      if (!step.ok) failure ??= step
      seen.set(key, step.ok ? step.value : null)
      return step.ok ? step.value : null
    },
    failure: () => failure,
  }
}

/** What a runner that threw said. */
export function errorMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown)
}

/** The `focus` part each `focusResult` and `canFocus` built by {@link focusParts} came with. */
const BUILT_WITH = new WeakMap<object, HostParts['focus']>()

/**
 * The three focus parts of a host from one function, so the boolean and the reason cannot
 * disagree. `attempt` finds the session and, when `act` is true, brings it forward; with `act`
 * false it stops before the host call that moves something. `this` is the host. What it throws
 * becomes `failed`.
 */
export function focusParts(
  attempt: (this: Host, query: FindQuery, act: boolean) => FocusResult,
): Pick<HostParts, 'focus' | 'focusResult' | 'canFocus'> {
  const safely = (host: Host, query: FindQuery, act: boolean): FocusResult => {
    try {
      return attempt.call(host, query, act)
    } catch (thrown) {
      return notFocused('failed', errorMessage(thrown))
    }
  }
  const parts = {
    focus(this: Host, query: FindQuery): boolean {
      return safely(this, query, true).ok
    },
    focusResult(this: Host, query: FindQuery): FocusResult {
      return safely(this, query, true)
    },
    canFocus(this: Host, query: FindQuery): FocusResult {
      return safely(this, query, false)
    },
  }
  BUILT_WITH.set(parts.focusResult, parts.focus)
  BUILT_WITH.set(parts.canFocus, parts.focus)
  return parts
}

/**
 * A reason-giving part of `host`, unless it was built together with a `focus` the host no
 * longer has: a host made by spreading another and replacing `focus` must not be answered by
 * the original's logic.
 */
function reasonPart<P extends 'focusResult' | 'canFocus'>(
  host: Host,
  part: P,
): HostParts[P] | undefined {
  const fn = host[part]
  if (fn === undefined) return undefined
  const builtWith = BUILT_WITH.get(fn)
  return builtWith === undefined || builtWith === host.focus
    ? (fn.bind(host) as HostParts[P])
    : undefined
}

/**
 * Brings a session forward on any host and says why when it did not. A host without the
 * `focus` part answers `unsupported`. One with only the boolean `focus` gives no reason, so
 * its `find` is asked: nothing there is `not-found`, anything else `failed`.
 */
export function tryFocus(host: Host, query: FindQuery): FocusResult {
  const focusResult = reasonPart(host, 'focusResult')
  if (focusResult !== undefined) return focusResult(query)
  if (host.focus === undefined) return focusUnsupported(host)
  if (host.focus(query)) return FOCUSED
  return (
    notShownByFind(host, query) ??
    notFocused(
      'failed',
      `Host '${host.name}' did not bring the session forward and gave no reason.`,
    )
  )
}

/**
 * Whether a session can be brought forward on any host, without moving anything on screen
 * ({@link HostParts.canFocus}). A host with only the boolean `focus` is asked through `find`.
 */
export function checkFocus(host: Host, query: FindQuery): FocusResult {
  const canFocus = reasonPart(host, 'canFocus')
  if (canFocus !== undefined) return canFocus(query)
  if (host.focus === undefined) return focusUnsupported(host)
  return notShownByFind(host, query) ?? FOCUSED
}

/** `not-found` when the host has a `find` and it shows nothing for the query. */
function notShownByFind(host: Host, query: FindQuery): Err<FocusFailure> | undefined {
  return host.find !== undefined && host.find(query).length === 0
    ? noSessionToFocus(query)
    : undefined
}

function focusUnsupported(host: Host): FocusResult {
  return notFocused('unsupported', new HostPartMissing(host.name, 'focus').message)
}

/**
 * Whether `bin` is on PATH, through {@link which} (`@osdlc/detect-harness`'s
 * lookup; PATHEXT-aware on Windows). Spawns nothing.
 */
export function onPath(bin: string): boolean {
  return which(bin) !== null
}

/**
 * Run `argv` and return its stdout, or null when it exits nonzero or the runner
 * throws. The shared body of the hosts' "never throws" parts (`find`, `focus`,
 * `capture`): a failed host call there is an ordinary "no session", not an error.
 */
export function quietRun(
  runner: CommandRunner,
  argv: string[],
  opts: CommandRunOptions,
): string | null {
  try {
    const res = runner.run(argv, opts)
    return ran(res) ? res.stdout : null
  } catch {
    return null
  }
}
