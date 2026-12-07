/** The refusals of an edit batch. */

/**
 * Why an edit was refused. `InvalidEdit` is an edit that is not well formed
 * (an unknown tag, a missing `value`, a path segment that is not a string or a
 * non-negative integer, a string with a lone surrogate); the others are the
 * family's error kinds, in PascalCase. A minor release may add a code, so a
 * `switch` over it needs a `default` branch.
 */
export type EditErrorCode =
  | 'InvalidEdit'
  | 'InvalidUtf8'
  | 'MalformedYaml'
  | 'UnsupportedDocument'
  | 'RootNotMapping'
  | 'AmbiguousKey'
  | 'MissingKey'
  | 'KeyConflict'
  | 'UnrenderableValue'
  | 'PathNotFound'
  | 'PathTypeMismatch'
  | 'UnsupportedPath'
  | 'InvalidResult'

/**
 * A byte span `[start, end)` into the input, BOM included. `RootNotMapping`,
 * `AmbiguousKey` and `KeyConflict` carry one; `UnsupportedDocument` carries
 * one for a directive.
 */
export interface EditSpan {
  readonly start: number
  readonly end: number
}

/** A typed refusal of an edit batch: `code` (mirrored on `name`) and, where known, `span`. */
export class EditError extends Error {
  /** The refusal, mirrored onto `name` so `err.name` is the code. */
  readonly code: EditErrorCode
  /**
   * Where the refusal happened, when the code carries a location. `declare`
   * emits no field, so the property is absent rather than `undefined`.
   */
  declare readonly span?: EditSpan

  constructor(code: EditErrorCode, message: string, span?: EditSpan) {
    super(message)
    this.name = code
    this.code = code
    // Assigned only when present, so `span` stays optional under a caller's
    // `exactOptionalPropertyTypes`.
    if (span !== undefined) (this as { span?: EditSpan }).span = span
  }
}
