/**
 * The command line that opens a Terminal.app window, without the host: argv builders for a
 * caller that drives it itself. `../entries/window.ts` publishes them as `@osdlc/agent-seat/window`.
 * It imports neither zod nor the root of `@osdlc/detect-harness`, so it loads quickly;
 * `./window.ts` builds the host on it. They run nothing.
 */

import { resolve } from 'node:path'

import { commandString } from '@osdlc/command-seam/quote'

import { commandLine } from '../command-line.ts'
import type { CommandRequest } from '../contract.ts'

/** `text` as the body of an AppleScript string literal. */
function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`
}

/**
 * The shell command a window runs: `cd` to `req.cwd` (resolved against the process cwd), then
 * the request's command line ({@link commandLine}): `req.argv` under `req.env` and the session
 * id, each word quoted for a POSIX shell. The env is the POSIX form on every platform, since
 * the shell is a POSIX one.
 */
export function windowShellCommand(req: CommandRequest): string {
  const cd = commandString(['cd', resolve(req.cwd)], { shell: 'posix' })
  return `${cd} && ${commandLine(req, 'linux')}`
}

/**
 * Argv for `osascript` that opens a new Terminal.app window running `shellCommand`: `do script`
 * with no target window always opens a new one, and its interactive shell stays
 * open after the command ends. `focus: false` leaves out `activate`, but `do script` can still
 * bring Terminal forward, or launch it.
 */
export function terminalAppArgv(
  shellCommand: string,
  req?: Pick<CommandRequest, 'focus'>,
): string[] {
  const lines = [
    'tell application "Terminal"',
    ...(req?.focus === false ? [] : ['activate']),
    `do script ${appleScriptString(shellCommand)}`,
    'end tell',
  ]
  return ['osascript', ...lines.flatMap((l) => ['-e', l])]
}
