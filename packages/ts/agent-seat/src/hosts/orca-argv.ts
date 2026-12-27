/**
 * The Orca CLI's command lines and replies, without the host: argv builders and parsers for a
 * caller that drives `orca` itself. Published as `@osdlc/agent-seat/orca`. It imports neither
 * zod nor the whole of `@osdlc/detect-harness`, so it loads quickly; `./orca.ts` builds the
 * host on it. They run nothing; a builder that throws says so in its own doc.
 */

import { commandLine } from '../command-line.ts'
import type { CommandRequest, FindQuery, FoundSession, SendReceipt } from '../contract.ts'
import type { Harness } from '../harness.ts'
import { harnessOrNull } from '../harness-id.ts'
import { field, isRecord, nonEmptyString, parseJsonOrNull, strOrNull } from '../json.ts'

/**
 * What `orca terminal create` takes. An empty `argv` opens a plain shell, with no `--command`,
 * so `env` and `sessionId` have no command to reach and are not used. Without a `title`
 * (or with an empty one), Orca names the tab itself.
 */
export type OrcaCreateRequest = Pick<CommandRequest, 'cwd' | 'argv' | 'env' | 'sessionId'> & {
  title?: string | undefined
}

/**
 * Argv for `orca terminal create`. It never passes `--focus`: `create --focus` can time out
 * while Orca adopts a worktree, with the terminal already open, and a create that never
 * returns is unsafe to retry. The host focuses afterwards, with `terminal switch` on the
 * handle the create returned.
 */
export function orcaCreateArgv(req: OrcaCreateRequest): string[] {
  return [
    'terminal',
    'create',
    '--worktree',
    `path:${req.cwd}`,
    ...(req.title ? ['--title', req.title] : []),
    ...(req.argv.length === 0 ? [] : ['--command', commandLine(req)]),
    '--json',
  ]
}

/**
 * The new terminal's handle in `orca terminal create --json`. Orca has returned it as
 * `result.terminal.handle`, as `result.handle` and as `result.terminalId`; the first
 * of those that is a non-empty string wins.
 */
export function parseOrcaCreatedHandle(stdout: string): string | null {
  const result = field(parseJsonOrNull(stdout), 'result')
  for (const handle of [
    field(field(result, 'terminal'), 'handle'),
    field(result, 'handle'),
    field(result, 'terminalId'),
  ]) {
    const found = nonEmptyString(handle)
    if (found !== null) return found
  }
  return null
}

/**
 * Seconds `orca terminal send` waits for `turn_started` unless told otherwise. Orca's own
 * request timeout is the wait plus 10s, and it takes at most 3600.
 */
export const ORCA_SEND_WAIT_SUBMIT_SECS = 10

/**
 * Argv for `orca terminal send`, waiting `opts.waitSubmitSecs` (else
 * {@link ORCA_SEND_WAIT_SUBMIT_SECS}) for the turn to start. A wait that is not a whole number
 * of seconds, or is negative, throws a `RangeError`; one over 3600 is passed on, for Orca to
 * refuse.
 */
export function orcaSendArgv(
  handle: string,
  text: string,
  opts: { waitSubmitSecs?: number | undefined } = {},
): string[] {
  const wait = opts.waitSubmitSecs ?? ORCA_SEND_WAIT_SUBMIT_SECS
  if (!Number.isSafeInteger(wait) || wait < 0) {
    throw new RangeError(`waitSubmitSecs must be a whole number of seconds: ${wait}`)
  }
  return [
    'terminal',
    'send',
    '--terminal',
    handle,
    '--text',
    text,
    '--enter',
    '--wait-submit',
    String(wait),
    '--json',
  ]
}

export function orcaSwitchArgv(handle: string): string[] {
  return ['terminal', 'switch', '--terminal', handle, '--json']
}

/**
 * `orca terminal close --terminal <handle>`: closes that terminal and kills what runs in it.
 * With `tab`, `--tab` closes the tab that held it too.
 */
export function orcaCloseArgv(handle: string, opts: { tab?: boolean | undefined } = {}): string[] {
  return ['terminal', 'close', '--terminal', handle, ...(opts.tab ? ['--tab'] : []), '--json']
}

/**
 * `orca terminal rename --terminal <handle> --title <title>`: the title of the terminal's tab. An
 * empty title makes Orca name the tab itself again.
 */
export function orcaRenameArgv(handle: string, title: string): string[] {
  return ['terminal', 'rename', '--terminal', handle, '--title', title, '--json']
}

/** `orca terminal send --terminal <handle> --interrupt`: interrupt-style input; the terminal stays open. */
export function orcaInterruptArgv(handle: string): string[] {
  return ['terminal', 'send', '--terminal', handle, '--interrupt', '--json']
}

/**
 * Parses `orca terminal send --json`, which wraps its receipt as
 * `{ok, result: {send: {accepted, prompt: {stages}}}}`. `accepted` alone only
 * means the input reached the terminal; a `turn_started` stage confirms the
 * agent took it. Unparseable output is `{accepted: false, ack: false}`.
 */
export function parseOrcaSendResponse(stdout: string): SendReceipt {
  const send = field(field(parseJsonOrNull(stdout), 'result'), 'send')
  const accepted = field(send, 'accepted') === true
  const stages = field(field(send, 'prompt'), 'stages')
  const ack = accepted && Array.isArray(stages) && stages.includes('turn_started')
  // Input accepted but no `turn_started`: Orca itself warns "inspect the terminal before
  // retrying" (`docs/planning/research/orca.md`, "send"), so the text may be in the session.
  return accepted && !ack ? { accepted, ack, uncertain: true } : { accepted, ack }
}

/** The `error.code` of an Orca reply, or null when it carries none. */
export function orcaErrorCode(stdout: string): string | null {
  return nonEmptyString(field(field(parseJsonOrNull(stdout), 'error'), 'code'))
}

/** True when Orca rejected a handle issued before its last restart. */
export function isOrcaHandleStale(stdout: string): boolean {
  return orcaErrorCode(stdout) === 'terminal_handle_stale'
}

/**
 * Argv for `orca terminal list --worktree path:<cwd> [--limit <n>] --json`. Without `limit`,
 * Orca returns only its first page.
 */
export function orcaFindArgv(query: FindQuery, limit?: number): string[] {
  return [
    'terminal',
    'list',
    '--worktree',
    `path:${query.cwd}`,
    ...(limit === undefined ? [] : ['--limit', String(limit)]),
    '--json',
  ]
}

/**
 * Argv for `orca terminal list [--limit <n>] --json` with no `--worktree`: the terminals of
 * every worktree, each entry carrying its `worktreePath`.
 */
export function orcaListArgv(limit?: number): string[] {
  return ['terminal', 'list', ...(limit === undefined ? [] : ['--limit', String(limit)]), '--json']
}

/** One terminal of `orca terminal list --json`, as {@link parseOrcaTerminalList} reads it. */
export interface OrcaTerminalEntry {
  /** The terminal's handle (`term_…`), good until Orca restarts; null when the entry has none. */
  handle: string | null
  /** The worktree the terminal is in; null when the entry names none. */
  worktreePath: string | null
  /** The tab that holds the terminal; null when the entry names none. */
  tabId: string | null
  /** What the tab shows now: the program in it sets it, and Orca puts the folder back when that program exits. */
  title: string | null
  /** `agentIdentity` as a built-in harness id; null for a plain shell or an agent this package does not know. */
  harness: Harness | null
  /** Whether an agent runs there: `agentIdentity` is present and not null. */
  alive: boolean
  connected: boolean
  /** Whether the terminal takes input; false unless the entry says `true`. */
  writable: boolean
  /** The recent output Orca shows for the terminal; null when the entry has none. */
  preview: string | null
  /**
   * The last output's time: epoch milliseconds as an ISO timestamp, a string as Orca sent it;
   * null when Orca gives neither, or a number no `Date` holds.
   */
  lastOutputAt: string | null
}

/**
 * Parses `orca terminal list --json`: `result.terminals`, `terminals`, or a bare array. Null
 * when the output is not a listing; an entry that is not an object is skipped.
 */
export function parseOrcaTerminalList(stdout: string): OrcaTerminalEntry[] | null {
  const entries = orcaListEntries(parseJsonOrNull(stdout))
  if (entries === null) return null
  return entries.filter(isRecord).map((entry) => {
    const agentIdentity = entry['agentIdentity']
    return {
      handle: strOrNull(entry['handle']),
      worktreePath: nonEmptyString(entry['worktreePath']),
      tabId: nonEmptyString(entry['tabId']),
      title: nonEmptyString(entry['title']),
      harness: harnessOrNull(agentIdentity),
      alive: agentIdentity !== null && agentIdentity !== undefined,
      connected: entry['connected'] === true,
      writable: entry['writable'] === true,
      preview: strOrNull(entry['preview']),
      lastOutputAt: isoTimestamp(entry['lastOutputAt']),
    }
  })
}

function orcaListEntries(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed
  const terminals = field(parsed, 'terminals') ?? field(field(parsed, 'result'), 'terminals')
  return Array.isArray(terminals) ? terminals : null
}

/** `lastOutputAt` as {@link OrcaTerminalEntry.lastOutputAt} describes it. */
function isoTimestamp(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value !== 'number') return null
  // A number past the range a `Date` holds (±8.64e15 ms) is no instant; `toISOString` would throw.
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * The `totalCount` of an `orca terminal list --json` reply marked `truncated: true`, or null
 * when the reply is untruncated or gives no `totalCount` above the page's length. List again
 * with that `--limit` to get every terminal.
 */
export function parseOrcaTruncatedTotal(stdout: string): number | null {
  const parsed = parseJsonOrNull(stdout)
  const result = field(parsed, 'result')
  const total = field(result, 'totalCount')
  const shown = orcaListEntries(parsed)?.length ?? 0
  return field(result, 'truncated') === true && Number.isInteger(total) && (total as number) > shown
    ? (total as number)
    : null
}

/**
 * Parses `orca terminal list --worktree path:<cwd> --json` into {@link FoundSession}s, each at
 * `cwd`, since `--worktree` already scoped the list. Unparseable output is `[]`.
 */
export function parseOrcaFindResponse(stdout: string, cwd: string): FoundSession[] {
  return (parseOrcaTerminalList(stdout) ?? []).map((entry) => orcaFoundSession(entry, cwd))
}

/** A listed terminal as a {@link FoundSession}: at `cwd`, or at its own `worktreePath` when `cwd` is null. */
export function orcaFoundSession(entry: OrcaTerminalEntry, cwd: string | null): FoundSession {
  const { harness, alive, lastOutputAt, handle, title } = entry
  return { cwd: cwd ?? entry.worktreePath ?? '', harness, alive, lastOutputAt, handle, title }
}
