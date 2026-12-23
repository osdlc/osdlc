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

/**
 * The text of a thrown value: a typed-git or typed-gh failure's full output when it has one. The
 * output of a call that succeeded but could not be read is no error text, so the message leads it.
 */
export function errText(e: unknown): string {
  const failure = (e as { failure?: { kind?: unknown; detail?: unknown } } | null)?.failure
  const message = e instanceof Error ? e.message : String(e)
  const detail = typeof failure?.detail === 'string' ? failure.detail.trim() : ''
  if (detail === '') return message
  return failure?.kind === 'unreadable' ? `${message} ${detail}` : detail
}
