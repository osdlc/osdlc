/**
 * The exit-code contract of the review-state CLI: 0 ok, 1 failure, 2 usage,
 * 3 lost a race, 4 claimed by someone else. A command throws {@link Exit}; the
 * CLI prints `{ error, ...extra }` and returns its code.
 */
export class Exit extends Error {
  readonly code: number
  readonly extra: Record<string, unknown>

  constructor(code: number, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

/** The text of a thrown value: a typed-git or typed-gh failure's full output when it has one. */
export function errText(e: unknown): string {
  const detail = (e as { failure?: { detail?: unknown } } | null)?.failure?.detail
  if (typeof detail === 'string' && detail.trim() !== '') return detail.trim()
  return e instanceof Error ? e.message : String(e)
}
