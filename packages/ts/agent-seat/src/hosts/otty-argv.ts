/**
 * The otty CLI's command lines and replies, without the host: argv builders and parsers for a
 * caller that drives it itself. `../entries/otty.ts` publishes them as `@osdlc/agent-seat/otty`.
 * It imports neither zod nor the root of `@osdlc/detect-harness`, so it loads quickly;
 * `./otty.ts` builds the host on it. They run nothing.
 */

import { BUILTIN_HARNESSES, HARNESS_ALIASES } from '@osdlc/detect-harness/harnesses'

import { commandLine } from '../command-line.ts'
import type { CommandRequest } from '../contract.ts'
import { isRecord, parseJsonOrNull } from '../json.ts'
import { sessionIdSlug, shortHash } from '../util.ts'

/**
 * A tag appended to the tab title so a later `find` can match it: stable for the
 * caller's session id when there is one (`[sd-i-<slug>]`, {@link sessionIdSlug}: the id's first
 * 12 characters, rewritten to `[A-Za-z0-9_-]`, and 8 hex digits of a hash of the whole id, so
 * ids sharing a prefix get different tags), else for `cwd` (`[sd-<hash>]`).
 */
export function ottyTag(cwd: string, sessionId?: string): string {
  if (sessionId !== undefined) return `[sd-i-${sessionIdSlug(sessionId)}]`
  return `[sd-${shortHash(cwd, 12)}]`
}

/** Argv for `otty tab new` — pure, so a test can pin it. */
export function ottyCreateArgv(req: CommandRequest): string[] {
  return [
    'tab',
    'new',
    '--cwd',
    req.cwd,
    '--command',
    commandLine(req),
    '--title',
    `${req.title} ${ottyTag(req.cwd, req.sessionId)}`,
    '--no-focus',
    '--json',
  ]
}

export function ottyListArgv(): string[] {
  return ['pane', 'list', '--json']
}

/**
 * Argv for `otty pane send-keys`: the text pasted bracketed (so embedded
 * newlines are not Enters), then a separate `key:Enter` part. `--` keeps a
 * `-`-prefixed text from being read as a flag.
 */
export function ottySendArgv(paneId: string, text: string): string[] {
  return ['pane', 'send-keys', '--pane', paneId, '--bracketed-paste', '--', text, 'key:Enter']
}

export function ottyFocusArgv(paneId: string): string[] {
  return ['pane', 'focus', paneId]
}

export function ottyCaptureArgv(paneId: string): string[] {
  return ['pane', 'capture', '--pane', paneId]
}

/**
 * Argv for `otty pane close`; `--yes` skips the destructive-action prompt (the global
 * flag of `otty pane close --help`). Closing a tab's last pane closes the tab.
 */
export function ottyCloseArgv(paneId: string): string[] {
  return ['pane', 'close', '--pane', paneId, '--yes']
}

const CWD_KEYS = ['cwd', 'working_directory', 'current_directory']
/** Pane fields that may name the foreground process (DOCS-ONLY guesses, like the rest). */
const PROCESS_KEYS = ['foreground_process', 'process', 'running_command', 'command', 'agent']
/** Executable names that mean an agent is running: each built-in harness id and alias (`cursor-agent`, `agy`). */
const AGENT_BINS: ReadonlySet<string> = new Set([
  ...BUILTIN_HARNESSES,
  ...Object.keys(HARNESS_ALIASES),
])

/** Whether the pane entry names a known agent as its foreground process. */
function showsAgent(entry: Record<string, unknown>): boolean {
  return PROCESS_KEYS.some((k) => {
    const v = entry[k]
    if (typeof v !== 'string') return false
    // The command a launch typed may start with `env` and `K=V` words (`commandLine`).
    const program = v
      .trim()
      .split(/\s+/)
      .find((w) => w !== 'env' && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
    return AGENT_BINS.has(program?.split(/[\\/]/).pop() ?? '')
  })
}

/**
 * The pane ids in `otty pane list --json` that belong to `cwd`: a bare array
 * or `{panes: [...]}` of objects with an `id` (or `pane_id`). Unparseable
 * output is `[]`. Field names are DOCS-ONLY guesses; see the module doc.
 * `taggedOnly` drops the panes matched by a cwd field alone; `agentOnly` keeps
 * only panes whose foreground process is a known agent.
 */
export function parseOttyPanes(
  stdout: string,
  cwd: string,
  opts: {
    taggedOnly?: boolean
    agentOnly?: boolean
    sessionId?: string | undefined
    /** With a session id, only its own tab: never the cwd-tagged fallback. */
    idOnly?: boolean
  } = {},
): string[] {
  const parsed = parseJsonOrNull(stdout)
  const entries = Array.isArray(parsed) ? parsed : isRecord(parsed) ? parsed['panes'] : null
  if (!Array.isArray(entries)) return []
  const cwdTag = ottyTag(cwd)
  const idTag = opts.sessionId === undefined ? null : ottyTag(cwd, opts.sessionId)
  const byIdTag: string[] = []
  const byCwdTag: string[] = []
  const byBareCwd: string[] = []
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    const id = entry['id'] ?? entry['pane_id']
    if (typeof id !== 'string' && typeof id !== 'number') continue
    if (opts.agentOnly === true && !showsAgent(entry)) continue
    const tagged = (tag: string) =>
      Object.values(entry).some((v) => typeof v === 'string' && v.includes(tag))
    if (idTag !== null && tagged(idTag)) byIdTag.push(String(id))
    else if (tagged(cwdTag)) byCwdTag.push(String(id))
    else if (CWD_KEYS.some((k) => entry[k] === cwd)) byBareCwd.push(String(id))
  }
  // With a session id: its own tab, else (a tab opened before ids were tagged) the cwd's tag.
  // A bare cwd field never counts there: it could be another session's tab or a plain shell.
  if (idTag !== null) return byIdTag.length > 0 || opts.idOnly === true ? byIdTag : byCwdTag
  return opts.taggedOnly === true ? byCwdTag : [...byCwdTag, ...byBareCwd]
}
