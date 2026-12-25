/**
 * The `window` host's wait ({@link WaitRequest}). The host opens a window through another app and
 * gets no handle on it, so the window's own shell line reports back through two files in a
 * folder made for that one wait: `pid`, the shell that runs the command, and `exit`, the
 * command's exit status once it has ended.
 */

import { mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { shellQuote } from '@osdlc/command-seam'
import { readProcessTable } from '@osdlc/process-table'

import { WAIT_TIMEOUT_EXIT, type WaitRequest } from '../contract.ts'
import { pidAlive } from '../util.ts'

/** How long the wait pauses between looks at the folder. */
const POLL_MS = 500
/** How long the command has to end after a hangup, at the deadline, before it is killed. */
const HANGUP_GRACE_MS = 3_000
/** How long a process table that cannot be read is tried again. */
const TABLE_RETRY_MS = 3_000
/** The pause between looks during either. */
const GRACE_POLL_MS = 100

/**
 * `shellCommand` as a line that reports to `dir`, for a POSIX shell. It runs in a subshell, not
 * under `sh -c`, so a harness that is an alias or a function of the person's shell still runs.
 * The subshell outlives the signals that end the command (Ctrl-C, or the hangup of a closed
 * window), so it can still write the status. When `dir` is gone the command does not start: the
 * look at `pid` after writing it is for a `dir` that went while it was being written.
 */
export function windowWaitCommand(shellCommand: string, dir: string): string {
  const pid = shellQuote(join(dir, 'pid'))
  const exit = shellQuote(join(dir, 'exit'))
  // `$PPID` of a child is the subshell; its own `$$` is the shell around it.
  return `( trap : HUP INT QUIT TERM; sh -c 'echo $PPID' > ${pid} && [ -e ${pid} ] && ${shellCommand}; echo $? > ${exit} )`
}

/** A new folder only this user can read, for one wait. */
export function makeWaitDir(): string {
  return mkdtempSync(join(tmpdir(), 'agent-seat-window-'))
}

export function removeWaitDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Left for the system to clear, with the rest of its temp folder.
  }
}

/** The number a line of the window wrote, or null while it is not there in full. */
function readNumber(dir: string, name: string): number | null {
  try {
    const text = readFileSync(join(dir, name), 'utf8')
    return /^\d+\n$/.test(text) ? Number(text) : null
  } catch {
    return null
  }
}

/**
 * Takes the folder away from a window that has not reported, so that it does not start its command,
 * and returns the shell of one that did just before. The folder is moved, not removed: the shell
 * looks for its `pid` after writing it, so one that found it there has left it to be read here.
 */
function closeWaitDir(dir: string): number | null {
  const moved = `${dir}-ended`
  try {
    renameSync(dir, moved)
  } catch {
    // Gone already.
    return null
  }
  const shell = readNumber(moved, 'pid')
  removeWaitDir(moved)
  return shell
}

/** The processes under `root` in the process table, without it; null when the table cannot be read. */
function descendants(root: number): number[] | null {
  const table = readProcessTable()
  if (table === null) return null
  const rows = [...table.rows.values()]
  const found = new Set([root])
  // A table can list a child before its parent, so go over it until nothing is added.
  for (let before = 0; before !== found.size;) {
    before = found.size
    for (const { pid, ppid } of rows) if (found.has(ppid)) found.add(pid)
  }
  found.delete(root)
  return [...found]
}

/** Signals each process, and returns those this user may not signal. One that has ended is passed over. */
function signal(pids: Iterable<number>, name: 'SIGHUP' | 'SIGKILL'): number[] {
  const refused: number[] = []
  for (const pid of pids) {
    try {
      process.kill(pid, name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') refused.push(pid)
    }
  }
  return refused
}

/** The pause and the clock (epoch ms) of a wait; tests replace them. */
export interface WaitClock {
  sleep(ms: number): void
  now(): number
}

/**
 * {@link descendants} of the window's `shell`, trying again for {@link TABLE_RETRY_MS}; none when
 * the shell has ended.
 *
 * @throws when the table cannot be read and the shell runs on, since what it runs is then unknown.
 */
function findCommand(shell: number, clock: WaitClock): number[] {
  const until = clock.now() + TABLE_RETRY_MS
  for (;;) {
    const found = descendants(shell)
    if (found !== null) return found
    if (!pidAlive(shell)) return []
    if (clock.now() >= until) {
      throw new Error(
        `the wait reached its deadline, but the process table could not be read, so what runs under the window's shell (pid ${shell}) was not stopped`,
      )
    }
    clock.sleep(GRACE_POLL_MS)
  }
}

/**
 * Ends the command of the window reporting to `dir`: a hangup, as closing the window sends, and a
 * kill for what is left after {@link HANGUP_GRACE_MS}. The window itself stays. `known` is the
 * shell that runs the command, or null when it has not reported.
 *
 * @throws when the command cannot be found ({@link findCommand}). Its shell is left alone then:
 * without it nothing would lead to the command. Also when a process of it is another user's, as
 * under `sudo`, and could not be killed.
 */
function stopCommand(dir: string, known: number | null, clock: WaitClock): void {
  const shell = known ?? closeWaitDir(dir)
  if (shell === null) return
  const running = findCommand(shell, clock)
  signal(running, 'SIGHUP')
  const until = clock.now() + HANGUP_GRACE_MS
  // The subshell has ended once it has reported; until then it may be about to start the command.
  const open = (): boolean => readNumber(dir, 'exit') === null && pidAlive(shell)
  while ((open() || running.some(pidAlive)) && clock.now() < until) clock.sleep(GRACE_POLL_MS)
  // The subshell first, so that it starts nothing more.
  const left = open() ? [shell, ...findCommand(shell, clock)] : []
  const refused = signal(new Set([...left, ...running.filter(pidAlive)]), 'SIGKILL')
  if (refused.length > 0) {
    throw new Error(
      `the wait reached its deadline, but this user may not stop what the window's command started (pid ${refused.join(', ')})`,
    )
  }
}

/**
 * Holds until the command of the window reporting to `dir` ends, and returns its exit status. A
 * window whose shell was killed before it could report gives 1. At `wait.timeoutMs` the command
 * is stopped and {@link WAIT_TIMEOUT_EXIT} comes back.
 *
 * @throws when the command could not be stopped at the deadline.
 */
export function waitForWindow(dir: string, wait: WaitRequest, clock: WaitClock): number {
  const deadline = wait.timeoutMs === undefined ? Infinity : clock.now() + wait.timeoutMs
  // Kept once read, so that the command is still found when something clears the temp folder.
  let shell: number | null = null
  for (;;) {
    // Asked before the status is read: a shell that ended after reporting is then not "killed".
    shell ??= readNumber(dir, 'pid')
    const gone = shell !== null && !pidAlive(shell)
    const status = readNumber(dir, 'exit')
    if (status !== null) return status
    if (gone) return 1
    const left = deadline - clock.now()
    if (left <= 0) {
      stopCommand(dir, shell, clock)
      wait.onDeadline?.()
      return WAIT_TIMEOUT_EXIT
    }
    clock.sleep(Math.min(POLL_MS, left))
  }
}
