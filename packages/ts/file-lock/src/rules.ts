/** Ready-made staleness rules for `claimLock`. */

import type { HeldLock, LockContent, StaleRule } from './held.ts'
import { checkToleranceMs, sameProcess } from './process-start.ts'

/**
 * True when a process with `pid` exists. Signal 0 checks without delivering
 * anything; `EPERM` means the process exists and belongs to another user,
 * which counts as alive. A pid that is not a positive integer is not alive.
 */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Options for {@link holderGone}. */
export interface HolderGoneOptions {
  /** The liveness probe. Default {@link pidAlive}. */
  alive?: ((pid: number) => boolean) | undefined
  /**
   * The start-time probe for holders recorded with `startedAt`. Default
   * `processStartedAt`. A Linux `processIdentity` is checked against
   * `/proc` and does not use it; see `SameProcessOptions.startedAt`.
   *
   * @experimental
   */
  startedAt?: ((pid: number) => number | null) | undefined
  /**
   * How long after a recorded instant a holder's process may have started
   * and still be the holder, in ms. Default 2000. See
   * `SameProcessOptions.toleranceMs`. `holderGone` throws a `RangeError`
   * when it is not a finite number of 0 or more.
   *
   * @experimental
   */
  toleranceMs?: number | undefined
}

/**
 * A holder as `holderGone` reads it: a pid, or a pid with the start time it
 * was recorded with, as `sameProcess` takes it. Record
 * `processIdentity(process.pid)`; a start time in a form `sameProcess` cannot
 * read is ignored, and the holder is then judged on its pid alone.
 *
 * @experimental
 */
export type Holder = number | { pid: number; startedAt?: string | number | undefined }

/**
 * Stale once no holder that `holders` reads from the content is alive. Values
 * that are neither a number nor `{ pid }` name no live holder. A file that is
 * not a JSON object was not written by `claimLock`, so this rule never judges
 * it stale: it belongs to some other program and is left alone.
 *
 * See {@link Holder}.
 *
 * @throws RangeError when `options.toleranceMs` is not a finite number of 0
 *   or more.
 */
export function holderGone<F extends object = Record<string, unknown>>(
  holders: (content: LockContent<F>) => readonly unknown[],
  options: HolderGoneOptions = {},
): StaleRule<F> {
  checkToleranceMs(options.toleranceMs)
  const alive = options.alive ?? pidAlive
  const live = (holder: unknown): boolean => {
    if (typeof holder === 'number') return alive(holder)
    if (typeof holder !== 'object' || holder === null) return false
    const { pid, startedAt } = holder as { pid?: unknown; startedAt?: unknown }
    if (typeof pid !== 'number') return false
    if (typeof startedAt !== 'string' && typeof startedAt !== 'number') return alive(pid)
    return sameProcess(pid, startedAt, {
      alive,
      startedAt: options.startedAt,
      toleranceMs: options.toleranceMs,
    })
  }
  return (held: HeldLock<F>) => {
    if (held.content === null) return false
    return !holders(held.content).some(live)
  }
}

/**
 * Stale once the lock has not been written or touched for more than `ms`
 * milliseconds. A live holder whose work outlasts `ms` loses the lock, so
 * keep `ms` far above the longest hold, or refresh the lock with `touchLock`.
 */
export function untouchedFor<F extends object = Record<string, unknown>>(
  ms: number,
  now: () => number = Date.now,
): StaleRule<F> {
  return (held: HeldLock<F>) => now() - held.mtimeMs > ms
}
