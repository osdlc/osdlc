/** Waiting on a child process in a test. */

import { existsSync, readFileSync } from 'node:fs'

/** Poll `check` until true; throw naming `what` if it never is. */
export async function waitFor(
  what: string,
  check: () => boolean,
  ceilingMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + ceilingMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** Whether a process with this pid is still running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * The pid in `file` once a whole line is written, else 0. A shell creates the
 * file before it writes to it, and `kill(0)` signals the test's own process
 * group, which is always alive, so wait for a pid above 0.
 */
export function readPid(file: string): number {
  if (!existsSync(file)) return 0
  const m = /^(\d+)\n/.exec(readFileSync(file, 'utf8'))
  return m === null ? 0 : Number(m[1])
}
