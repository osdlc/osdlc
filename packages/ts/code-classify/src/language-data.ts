/**
 * The shape of one row of the generated language table.
 *
 * @experimental
 */

export type LanguageType = 'programming' | 'markup' | 'data' | 'prose'

/** @experimental */
export interface QuoteRule {
  start: string
  end: string
  ignoreEscape?: boolean
  doc?: boolean
}

/** @experimental */
export interface LanguageData {
  /** scc's language name, e.g. `TypeScript`. */
  name: string
  type: LanguageType
  /** Lower-case, without the leading dot; may hold a dot (`d.ts`). */
  extensions: readonly string[]
  /** Lower-case whole file names. */
  filenames: readonly string[]
  lineComment: readonly string[]
  blockComment: readonly (readonly [string, string])[]
  nestedBlock: boolean
  quotes: readonly QuoteRule[]
  docLine: readonly string[]
  docBlock: readonly (readonly [string, string])[]
  /** Interpreter names a `#!` line may give. */
  shebangs: readonly string[]
  /** Plain `"`/`'` strings may continue past the end of a line. */
  multilineStrings: boolean
}
