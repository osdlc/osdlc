/**
 * How `pr-update` ends after a forwarded signal: once the run has cleaned up, or after a cap.
 */

/** How long a run that was signalled has to finish and clean up. */
export const SIGNAL_CAP_MS = 5000

/** Time for output to drain before an exit is forced, as command-seam's own exit gives it. */
export const DRAIN_MS = 500

export interface SignalExit {
  /**
   * The `exit` for `installGroupSignalForwarding`. A second call does not wait for the run. A
   * second signal while the agent is still being killed is not one: command-seam then calls
   * this once, so the run still gets its time.
   */
  exit: (code: number) => void
  /** Tell it that the run is over. */
  settled: () => void
}

/**
 * An exit that waits for the run. command-seam's default forces the exit 500 ms after the
 * repair agent is gone, and a run's cleanup is awaited, so that could end the process with a
 * rebase open, a run worktree left and a lease held. Another repository's verify can take
 * minutes, though, so the wait has a cap. The next run clears a worktree a run cut
 * off there left. A verify or a push still running is not stopped, unless the signal reached it
 * too, as Ctrl-C in a terminal does.
 */
export function signalExit(end: (code: number) => void = (code) => process.exit(code)): SignalExit {
  let over = false
  let stopped: number | undefined
  const endIn = (ms: number, code: number): void => void setTimeout(() => end(code), ms)
  return {
    exit: (code) => {
      process.exitCode = code
      endIn(over || stopped !== undefined ? DRAIN_MS : SIGNAL_CAP_MS, code)
      stopped ??= code
    },
    settled: () => {
      over = true
      if (stopped !== undefined) endIn(DRAIN_MS, stopped)
    },
  }
}
