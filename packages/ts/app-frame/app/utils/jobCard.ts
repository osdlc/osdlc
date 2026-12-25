/**
 * How far a job has come: `done` of `total`. With no `total` the card draws no
 * progress bar.
 *
 * @experimental
 */
export interface JobCardProgress {
  done: number
  total: number | null
  msg?: string | null
}

/**
 * The subset of `a-host-transport-package`'s `JobStatus` that
 * `toJobCardInfo` reads. Declared structurally so the neutral frame takes no
 * dependency on a host package; a real `JobStatus` satisfies it without
 * either side importing the other. Field names and nullability mirror
 * `JobStatus`.
 *
 * @experimental
 */
export interface JobCardSource {
  state: string
  started_at: number | null
  finished_at: number | null
  exit_code: number | null
  error: string | null
  progress: JobCardProgress | null
}

/**
 * `cancelled` is a terminal state like `ok` and `error`, not a transient one:
 * the platform writes it only once a job asked to stop has actually ended.
 *
 * @experimental
 */
export type JobCardState = 'idle' | 'running' | 'ok' | 'error' | 'cancelled'

/**
 * What `ShellJobCard` shows of a job. Its times are ISO 8601 strings.
 * {@link toJobCardInfo} makes it from a host's job status.
 *
 * @experimental
 */
export interface JobCardInfo {
  state: JobCardState
  startedAt?: string
  finishedAt?: string
  exitCode?: number | null
  error?: string | null
  progress?: JobCardProgress
}

/**
 * JobStatus → the shape ShellJobCard's `job` prop wants.
 *
 * @experimental
 */
export function toJobCardInfo(j: JobCardSource | null | undefined): JobCardInfo | undefined {
  if (!j) return undefined
  // Unrecognised states fold to `idle`, so a state the backend adds renders as
  // "nothing is happening" rather than failing. The wire types `state` as a
  // plain string, so this list is hand-maintained.
  const known: JobCardState[] = ['running', 'ok', 'error', 'cancelled']
  const state: JobCardState = (known as string[]).includes(j.state)
    ? (j.state as JobCardState)
    : 'idle'
  return {
    state,
    startedAt: j.started_at != null ? new Date(j.started_at).toISOString() : undefined,
    finishedAt: j.finished_at != null ? new Date(j.finished_at).toISOString() : undefined,
    exitCode: j.exit_code,
    error: j.error,
    progress: j.progress ?? undefined,
  }
}
