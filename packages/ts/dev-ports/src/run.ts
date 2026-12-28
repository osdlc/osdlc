/**
 * Run a command while this process holds its port leases.
 *
 * A lease is reclaimed once every pid recorded in it is gone. `dev-ports run`
 * takes the leases, starts the child, records the child's pid in them, waits
 * for the child, then releases. So a hard kill of run alone does not free a
 * port the child still uses.
 */
import { constants } from 'node:os'

import {
  managedProcessRunner,
  type ManagedProcessHandle,
  type ManagedProcessRunner,
} from '@osdlc/command-seam'
import { warn } from './output.ts'

// The child shares this process group, so the terminal already delivers
// SIGINT and SIGHUP to it. Forwarding them too would deliver them twice.
const FORWARDED = ['SIGTERM'] as const
const IGNORED = ['SIGINT', 'SIGHUP'] as const

export type RunHoldingOptions = {
  /** Variables merged over this process's environment for the child. */
  env: Record<string, string>
  /** Called once the child is gone, whatever way it ended. */
  release: () => void
  /** Called with the child's pid once it has started. Must not throw. */
  onSpawn?: (pid: number) => void
  cwd?: string
  /** Tests pass a fake. */
  runner?: (binary: string) => ManagedProcessRunner
}

/**
 * Start `command`, wait for it, and return the exit code to pass on: the
 * child's own code, `128 + n` when signal `n` killed it, or 127 when it could
 * not be started.
 */
export async function runHolding(
  command: string,
  args: string[],
  opts: RunHoldingOptions,
): Promise<number> {
  let child: ManagedProcessHandle | undefined
  const forward = (signal: NodeJS.Signals): void => child?.kill(signal)
  // A listener replaces the default action, so this process stays alive to
  // release the leases after the child exits.
  const ignore = (): void => {}
  try {
    // Same process group as this one, so the terminal's Ctrl-C reaches the
    // child directly and an interactive child keeps the terminal.
    child = (opts.runner ?? managedProcessRunner)(command).run(args, {
      cwd: opts.cwd ?? process.cwd(),
      env: opts.env,
    })
    for (const s of FORWARDED) process.on(s, forward)
    for (const s of IGNORED) process.on(s, ignore)
    if (child.pid > 0) opts.onSpawn?.(child.pid)
    const exit = await child.exited
    if (exit.reason === 'spawn') {
      warn(`dev-ports run: could not start '${command}': ${exit.error ?? 'spawn failed'}`)
      return 127
    }
    if (exit.signal) return 128 + (constants.signals[exit.signal] ?? 0)
    return exit.exitCode
  } finally {
    for (const s of FORWARDED) process.off(s, forward)
    for (const s of IGNORED) process.off(s, ignore)
    opts.release()
  }
}
