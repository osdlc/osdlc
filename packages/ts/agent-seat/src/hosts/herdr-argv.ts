/**
 * The herdr CLI's command lines and replies, without the host: argv builders and parsers for a
 * caller that drives it itself. `../entries/herdr.ts` publishes them as `@osdlc/agent-seat/herdr`.
 * It imports neither zod nor the root of `@osdlc/detect-harness`, so it loads quickly;
 * `./herdr.ts` builds the host on it. They run nothing.
 */

import { ran, type CommandResult } from '@osdlc/command-seam'
import { commandString } from '@osdlc/command-seam/quote'

import type { CommandRequest, SendReceipt } from '../contract.ts'
import { isRecord, parseJsonOrNull, strOrNull } from '../json.ts'
import { cutShort, samePath } from '../util.ts'

/** Milliseconds `agent prompt --wait` may wait for the agent to react. */
export const HERDR_PROMPT_TIMEOUT_MS = 30_000

/** Lines of recent output `capture` asks for. */
const HERDR_CAPTURE_LINES = 200

/** One pane of `herdr pane list`, reduced to what the host reads. */
export interface HerdrPane {
  paneId: string
  tabId: string
  workspaceId: string
  cwd: string
  foregroundCwd: string
  /** Agent kind herdr recognised in the pane (`claude`, `codex`, ...), or null for a plain shell. */
  agent: string | null
  agentStatus: string | null
}

function sessionPrefix(session: string | undefined): string[] {
  return session === undefined ? [] : ['--session', session]
}

/** Argv for `herdr workspace create` — pure, so a test can pin it. `--no-focus` keeps the person's own pane in front. */
export function herdrWorkspaceCreateArgv(req: CommandRequest, session?: string): string[] {
  return [
    ...sessionPrefix(session),
    'workspace',
    'create',
    '--cwd',
    req.cwd,
    '--label',
    req.title,
    '--no-focus',
  ]
}

/**
 * Argv for `herdr pane run <pane> <command>`, which sends the text and Enter in one call.
 * `command` is an argv, quoted here for the shell, or a line that is already one.
 */
export function herdrPaneRunArgv(
  paneId: string,
  command: string[] | string,
  session?: string,
): string[] {
  const line = typeof command === 'string' ? command : commandString(command)
  return [...sessionPrefix(session), 'pane', 'run', paneId, line]
}

export function herdrPaneListArgv(session?: string): string[] {
  return [...sessionPrefix(session), 'pane', 'list']
}

/**
 * Argv for `herdr agent prompt`. `--wait --until working --until blocked`
 * returns as soon as the agent reacts (about half a second against a live
 * claude) instead of waiting for the whole turn to settle, which is the
 * default and can take minutes. Do not put `--` before `text`: herdr treats it
 * as literal text. `text` is a bare positional argument, so herdr reads one
 * starting with `-` as a flag (`--help` prints usage and exits 0); `send`
 * refuses such text without running anything.
 */
export function herdrAgentPromptArgv(paneId: string, text: string, session?: string): string[] {
  return [
    ...sessionPrefix(session),
    'agent',
    'prompt',
    paneId,
    text,
    '--wait',
    '--until',
    'working',
    '--until',
    'blocked',
    '--timeout',
    String(HERDR_PROMPT_TIMEOUT_MS),
  ]
}

export function herdrWorkspaceFocusArgv(workspaceId: string, session?: string): string[] {
  return [...sessionPrefix(session), 'workspace', 'focus', workspaceId]
}

export function herdrTabFocusArgv(tabId: string, session?: string): string[] {
  return [...sessionPrefix(session), 'tab', 'focus', tabId]
}

/** `herdr pane close <pane_id>` (per `herdr pane close --help`): closes the pane and what runs in it. */
export function herdrPaneCloseArgv(paneId: string, session?: string): string[] {
  return [...sessionPrefix(session), 'pane', 'close', paneId]
}

export function herdrPaneReadArgv(paneId: string, session?: string): string[] {
  return [...sessionPrefix(session), 'pane', 'read', paneId, '--lines', String(HERDR_CAPTURE_LINES)]
}

/** The `error.code` of a failed herdr CLI call; errors arrive as JSON on stderr (and, on some paths, stdout). */
export function herdrErrorCode(res: Pick<CommandResult, 'stdout' | 'stderr'>): string | null {
  for (const text of [res.stderr, res.stdout]) {
    const parsed = parseJsonOrNull(text)
    const error = isRecord(parsed) ? parsed['error'] : null
    if (isRecord(error) && typeof error['code'] === 'string') return error['code']
  }
  return null
}

/** Parses `herdr pane list`: `result.panes`. Unparseable output is `[]`. */
export function parseHerdrPanes(stdout: string): HerdrPane[] {
  return herdrPanesOrNull(stdout) ?? []
}

/** {@link parseHerdrPanes}, with null for output that holds no pane list at all. */
export function herdrPanesOrNull(stdout: string): HerdrPane[] | null {
  const parsed = parseJsonOrNull(stdout)
  const result = isRecord(parsed) ? parsed['result'] : null
  const panes = isRecord(result) ? result['panes'] : null
  if (!Array.isArray(panes)) return null
  const out: HerdrPane[] = []
  for (const pane of panes) {
    if (!isRecord(pane)) continue
    const paneId = strOrNull(pane['pane_id'])
    const tabId = strOrNull(pane['tab_id'])
    const workspaceId = strOrNull(pane['workspace_id'])
    const cwd = strOrNull(pane['cwd'])
    if (paneId === null || tabId === null || workspaceId === null || cwd === null) continue
    out.push({
      paneId,
      tabId,
      workspaceId,
      cwd,
      foregroundCwd: strOrNull(pane['foreground_cwd']) ?? cwd,
      agent: strOrNull(pane['agent']),
      agentStatus: strOrNull(pane['agent_status']),
    })
  }
  return out
}

/** The root pane id of `herdr workspace create`: `result.root_pane.pane_id`. */
export function parseHerdrRootPane(stdout: string): string | null {
  const parsed = parseJsonOrNull(stdout)
  const result = isRecord(parsed) ? parsed['result'] : null
  const root = isRecord(result) ? result['root_pane'] : null
  return isRecord(root) ? strOrNull(root['pane_id']) : null
}

/**
 * Whether the pane is at `cwd`, as its own cwd or its foreground process's. herdr reports the
 * resolved path (`/private/tmp/...` for `/tmp/...`), so real paths are compared.
 */
export function paneAt(p: HerdrPane, cwd: string): boolean {
  return samePath(p.cwd, cwd) || samePath(p.foregroundCwd, cwd)
}

/**
 * Panes whose cwd (or foreground process's cwd) is `cwd`, agent panes first so
 * a send never prefers a plain shell beside a live agent.
 */
export function herdrPanesAt(panes: HerdrPane[], cwd: string): HerdrPane[] {
  const here = panes.filter((p) => paneAt(p, cwd))
  return [...here.filter((p) => p.agent !== null), ...here.filter((p) => p.agent === null)]
}

/**
 * Turns an `agent prompt` result into a receipt. Exit 0: herdr saw the agent react, so
 * `ack`. `timeout` and `agent_prompt_stalled`, and a call stopped before it exited, do not
 * prove non-delivery, so they are `uncertain`. Every other error, including `agent_blocked`, means nothing was written.
 */
export function herdrPromptReceipt(res: CommandResult): SendReceipt {
  if (ran(res)) return { accepted: true, ack: true }
  const code = herdrErrorCode(res)
  if (cutShort(res) || code === 'timeout' || code === 'agent_prompt_stalled') {
    return { accepted: true, ack: false, uncertain: true }
  }
  return { accepted: false, ack: false }
}
