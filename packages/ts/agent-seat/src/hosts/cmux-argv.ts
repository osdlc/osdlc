/**
 * The cmux CLI's command lines and replies, without the host: argv builders and parsers for a
 * caller that drives it itself. `../entries/cmux.ts` publishes them as `@osdlc/agent-seat/cmux`.
 * It imports neither zod nor the root of `@osdlc/detect-harness`, so it loads quickly;
 * `./cmux.ts` builds the host on it. They run nothing.
 */

import { commandLine } from '../command-line.ts'
import type { CommandRequest, FoundSession } from '../contract.ts'
import { harnessOrNull } from '../harness-id.ts'
import { isRecord, nonEmptyString, parseJsonOrNull } from '../json.ts'
import { realResolve, sessionIdSlug } from '../util.ts'

/** What a session marker starts with, in a workspace's description. */
export const MARKER_PREFIX = 'agent-seat:'

/** The text a workspace's description carries to name the caller session id it was opened for. */
export function cmuxSessionMarker(sessionId: string): string {
  return `${MARKER_PREFIX}${sessionIdSlug(sessionId)}`
}

/** Argv for `cmux workspace create` — pure, so a test can pin it. */
export function cmuxCreateArgv(req: CommandRequest): string[] {
  return [
    'workspace',
    'create',
    '--name',
    req.title,
    ...(req.sessionId === undefined ? [] : ['--description', cmuxSessionMarker(req.sessionId)]),
    '--cwd',
    req.cwd,
    '--command',
    commandLine(req),
    // Per `cmux new-workspace --help` the default is already false; explicit so the person's view is never taken.
    '--focus',
    'false',
  ]
}

/** Argv for `cmux sessions list` (hook store, no socket). `--cwd` is a text filter, so results are re-filtered exactly. */
export function cmuxSessionsArgv(cwd: string): string[] {
  return ['sessions', 'list', '--cwd', cwd, '--json']
}

/** Argv for `cmux --json workspace list` (needs the socket). */
export function cmuxWorkspaceListArgv(): string[] {
  return ['--json', 'workspace', 'list']
}

/** `workspace/surface` handle -> flags targeting that terminal explicitly (never the caller's own). */
function targetFlags(handle: string): string[] {
  const [workspace, surface] = handle.split('/')
  return [
    '--workspace',
    workspace ?? '',
    ...(surface !== undefined && surface !== '' ? ['--surface', surface] : []),
  ]
}

/**
 * `cmux send` types the text (its `\n`, `\r` and `\t` escape sequences are
 * interpreted as keys, so `send` refuses text containing them,
 * {@link cmuxTextIsUnsafe}); a separate `send-key enter` submits.
 */
export function cmuxSendArgv(handle: string, text: string): string[] {
  return ['send', ...targetFlags(handle), '--', text]
}

export function cmuxSendEnterArgv(handle: string): string[] {
  return ['send-key', ...targetFlags(handle), '--', 'enter']
}

export function cmuxFocusArgv(handle: string): string[] {
  return ['workspace', 'select', handle.split('/')[0] ?? '']
}

/** `cmux workspace close <workspace>` (per `cmux workspace --help`); closes the whole workspace. */
export function cmuxCloseArgv(handle: string): string[] {
  return ['workspace', 'close', handle.split('/')[0] ?? '']
}

/**
 * `cmux set-progress <0-1> [--label <text>] --workspace <workspace>`: the bar on the workspace's
 * row in the sidebar. `fraction` is held to 0-1 and written with at most four decimals.
 */
export function cmuxSetProgressArgv(handle: string, fraction: number, label?: string): string[] {
  const held = Math.round(Math.min(1, Math.max(0, fraction)) * 10_000) / 10_000
  return [
    'set-progress',
    String(held),
    ...(label === undefined || label === '' ? [] : ['--label', label]),
    '--workspace',
    handle.split('/')[0] ?? '',
  ]
}

export function cmuxReadScreenArgv(handle: string): string[] {
  return ['read-screen', ...targetFlags(handle)]
}

/**
 * Whether `text` would be typed as a key press rather than as text: a real
 * newline, or a backslash-n / -r / -t sequence, which `cmux send` turns into
 * Enter or Tab. cmux's `set-buffer` / `paste-buffer` exist, but whether a
 * paste is bracketed is not observable without the control socket, so such text
 * is refused rather than risking a partial prompt being submitted.
 */
export function cmuxTextIsUnsafe(text: string): boolean {
  return /[\r\n]|\\[nrt]/.test(text)
}

/**
 * Parses `cmux sessions list --json`: `{sessions: [{agent, cwd, workspace_id,
 * surface_id, ...}]}`. DOCS-ONLY field names (the store was empty when
 * observed; only the envelope was seen). Records are saved hook state, so a
 * match can be stale; a failed send then falls through to the next route.
 */
export function parseCmuxSessions(stdout: string, cwd: string): FoundSession[] {
  const want = realResolve(cwd)
  const parsed = parseJsonOrNull(stdout)
  const rows = isRecord(parsed) ? parsed['sessions'] : null
  if (!Array.isArray(rows)) return []
  const found: FoundSession[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const rowCwd = nonEmptyString(row['cwd']) ?? nonEmptyString(row['launch_cwd'])
    if (rowCwd === null || realResolve(rowCwd) !== want) continue
    const workspace = nonEmptyString(row['workspace_id'])
    if (workspace === null) continue
    const agent = row['agent']
    const surface = nonEmptyString(row['surface_id'])
    found.push({
      cwd,
      harness: harnessOrNull(agent),
      alive: true,
      lastOutputAt: null,
      handle: surface === null ? workspace : `${workspace}/${surface}`,
    })
  }
  return found
}

/** Parses `cmux --json workspace list`: an array (or `{workspaces}`) of `{ref|id, cwd|current_directory}`. DOCS-ONLY shape. */
export function parseCmuxWorkspaces(stdout: string, cwd: string): FoundSession[] {
  const want = realResolve(cwd)
  const parsed = parseJsonOrNull(stdout)
  const rows = Array.isArray(parsed) ? parsed : isRecord(parsed) ? parsed['workspaces'] : null
  if (!Array.isArray(rows)) return []
  const found: FoundSession[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const rowCwd = nonEmptyString(row['cwd']) ?? nonEmptyString(row['current_directory'])
    const ref = nonEmptyString(row['ref']) ?? nonEmptyString(row['id'])
    if (rowCwd === null || realResolve(rowCwd) !== want || ref === null) continue
    found.push({ cwd, harness: null, alive: true, lastOutputAt: null, handle: ref })
  }
  return found
}
