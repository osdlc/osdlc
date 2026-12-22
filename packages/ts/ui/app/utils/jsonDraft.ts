/** @experimental */
// The half-typed JSON rule: a box of JSON text keeps what is typed until it parses, and only then
// is the value written. The draft ends when the value changes from outside, so the box never shows,
// or writes back, a value the document no longer holds. Pure, so `DsSchemaRaw`, other
// JSON editors and their tests share it.

export interface JsonDraft {
  text: string
  /** The parser's message while `text` does not parse. */
  error?: string
  /**
   * `stamp` of the value the draft began over, or last wrote: `JSON.stringify`, `''` for
   * `undefined`.
   */
  from: string
}

/** A stamp for a value, `undefined` included: `JSON.stringify` gives no text for it. */
function stamp(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value)
}

/** The draft a block starts with: `JSON.stringify(value, null, 2)` as its text, over `value`. */
export function jsonDraftOf(value: unknown): JsonDraft {
  return { text: value === undefined ? '' : JSON.stringify(value, null, 2), from: stamp(value) }
}

/**
 * What typing gives. When `text` parses: its value, and a draft of `text` over that value. Else:
 * `draft` with `text` and the parser's message, over the same `from`.
 */
export function jsonDraftRead(
  text: string,
  draft: JsonDraft,
): { ok: true; value: unknown; draft: JsonDraft } | { ok: false; draft: JsonDraft } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, draft: { text, error: message, from: draft.from } }
  }
  return { ok: true, value, draft: { text, from: stamp(value) } }
}

/**
 * Whether `value` is not the one the draft began over or last wrote, `undefined` included: the
 * value changed from outside, so the draft ends and the block shows the value.
 */
export function jsonDraftStale(draft: JsonDraft, value: unknown): boolean {
  return draft.from !== stamp(value)
}
