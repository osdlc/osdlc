/**
 * A new GUI terminal window: open one running the command and return at once,
 * leaving the person in a window of their own (the `terminal` host, by
 * contrast, runs in the caller's TTY and blocks). The window is opened by an
 * opener ({@link WindowOpener}): the built-in one drives Terminal.app through `osascript`; a caller
 * supplies another (an iTerm or Ghostty launcher) as a function from the shell
 * command to the argv that opens it.
 *
 * The host keeps no state and cannot find, focus, send to or close the window
 * afterwards. Asked to wait (`CommandRequest.wait`), it holds until the
 * command in the window ends (`./window-wait.ts`).
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  commandString,
  failureText,
  ran,
  resolveRunner,
  type CommandRunner,
} from '@osdlc/command-seam'

import { supportsPlatform, type CommandRequest, type Host } from '../contract.ts'
import { sessionViaTerminal } from '../harness.ts'
import { commandLine } from '../command-line.ts'
import { sleepSync, tempCwd } from '../util.ts'
import { makeWaitDir, removeWaitDir, waitForWindow, windowWaitCommand } from './window-wait.ts'

export const TERMINAL_APP_PATH = '/System/Applications/Utilities/Terminal.app'

/** How a window is opened: whether it can be here, and the argv that opens one. */
export interface WindowOpener {
  /** Whether the app this opener drives is on this machine. */
  available(): boolean
  /**
   * The argv that opens a new window running `shellCommand` ({@link windowShellCommand}
   * of the request, inside a line that reports its end when the request waits), run through the
   * host's runner. It returns once the window is open. The request is given for its title and focus.
   */
  argv(shellCommand: string, req: CommandRequest): string[]
}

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

/** The built-in opener: Terminal.app through `osascript` (macOS). */
export function makeTerminalAppOpener(
  opts: { exists?: ((path: string) => boolean) | undefined } = {},
): WindowOpener {
  const exists = opts.exists ?? existsSync
  return {
    available: () => exists(TERMINAL_APP_PATH),
    argv: (shellCommand, req) => terminalAppArgv(shellCommand, req),
  }
}

/**
 * Builds the window host; see the module doc.
 */
export function makeWindowHost(
  opts: {
    runner?: CommandRunner | undefined
    opener?: WindowOpener | undefined
    /** The platforms the host runs on; default macOS for the built-in opener, any for a supplied one. */
    platforms?: readonly NodeJS.Platform[] | 'all' | undefined
    /** The wait poll's pause and clock (epoch ms); tests replace them. */
    sleep?: ((ms: number) => void) | undefined
    now?: (() => number) | undefined
  } = {},
): Host {
  const opener = opts.opener ?? makeTerminalAppOpener()
  const platforms = opts.platforms ?? (opts.opener === undefined ? ['darwin'] : 'all')
  const clock = { sleep: opts.sleep ?? sleepSync, now: opts.now ?? Date.now }

  /** Opens a window running `shellCommand` for `req`. */
  const open = (shellCommand: string, req: CommandRequest): void => {
    const argv = opener.argv(shellCommand, req)
    const [bin] = argv
    if (bin === undefined) throw new Error('window opener returned an empty argv')
    const res = resolveRunner(bin, opts.runner).run(argv.slice(1), {
      // Not `req.cwd`: the window does its own `cd`, so a missing directory shows in the window.
      cwd: tempCwd(),
      timeoutMs: 120_000,
    })
    if (!ran(res)) throw new Error(`opening a window failed: ${failureText(res)}`)
  }

  return {
    name: 'window',
    platforms,
    available() {
      return supportsPlatform({ platforms }) && opener.available()
    },
    terminal(req) {
      const command = windowShellCommand(req)
      if (req.wait === undefined) {
        open(command, req)
        return 0
      }
      const dir = makeWaitDir()
      try {
        open(windowWaitCommand(command, dir), req)
        return waitForWindow(dir, req.wait, clock)
      } finally {
        removeWaitDir(dir)
      }
    },
    session: sessionViaTerminal,
  }
}

/** The production window host: Terminal.app. */
export const windowHost: Host = makeWindowHost()
