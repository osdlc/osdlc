/**
 * Lines of code as the model carries them: a compact summary on a package or repo node's
 * `props.loc`. `own` leaves out packages nested inside; `total` is everything beneath the
 * node's directory.
 *
 * The line counts cover source and test files only (the source and tests file groups), so docs, instructions, generated, vendored and other files never inflate them;
 * `byRole` shows those apart. `logic` is the headline: code lines that are not boilerplate.
 *
 * @experimental
 */
export interface LocStats {
  /** Source and test files. */
  files: number
  logic: number
  boilerplate: number
  comment: number
  /** Doc comments and docstrings. */
  doc: number
  blank: number
  /** Logic lines per programming or markup language, largest first, at most eight. */
  byLanguage: { language: string; logic: number }[]
  /** One entry per file group present, in the order of the file groups. */
  byRole: { role: string; files: number; lines: number }[]
}

/**
 * The lines of code of a node: `own` leaves out nested packages, `total` counts everything beneath.
 *
 * @experimental
 */
export interface NodeLoc {
  own: LocStats
  total: LocStats
}
