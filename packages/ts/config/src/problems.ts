/**
 * What a reader reports when a file does not follow the spec. Every
 * implementation of the spec reports the same `kind` for the same fault, so
 * the conformance suite compares kinds and never message text.
 */

/**
 * Every problem kind the spec names.
 * @experimental
 */
export const PROBLEM_KINDS = [
  /** The text is not YAML. */
  'yaml',
  /** The document is not a mapping. */
  'not_mapping',
  /** The file cannot be read. */
  'unreadable',
  /** `version` is not an integer of at least 1, or is newer than this reader. */
  'unsupported_version',
  /** A key the spec does not define, inside a section or (when refused) at the top. */
  'unknown_key',
  /** A value of the wrong type or shape. */
  'invalid',
  /** A name that is not lowercase words joined by `-`. */
  'invalid_name',
  /** A path that does not stay inside the project. */
  'invalid_path',
  /** A repository that is not written `host/owner/name`. */
  'invalid_repo',
  /** A step runs a workflow the file does not define. */
  'unknown_workflow',
  /** Workflows run each other in a loop. */
  'workflow_cycle',
  /** A portfolio lists the same member twice. */
  'duplicate_member',
  /** Portfolios list each other in a loop. */
  'portfolio_cycle',
  /** A portfolio names another that cannot be found. */
  'portfolio_not_found',
  /** The personal file sets a key that only the project file may set. */
  'local_not_allowed',
] as const

/**
 * One of {@link PROBLEM_KINDS}.
 * @experimental
 */
export type ProblemKind = (typeof PROBLEM_KINDS)[number]

/**
 * One fault in a config file: its kind, the dotted key path (`(root)` for the
 * file as a whole) and a sentence for a person.
 * @experimental
 */
export interface ConfigProblem {
  kind: ProblemKind
  path: string
  message: string
}

/**
 * The result of checking a file: the value, or every problem found.
 * @experimental
 */
export type Checked<T> = { ok: true; value: T } | { ok: false; problems: ConfigProblem[] }

/**
 * Thrown by the functions that read from disk when a file has problems.
 * `exitCode` is 14, the code `@osdlc/config-layers` gives an invalid config.
 * @experimental
 */
export class ConfigProblemsError extends Error {
  /** The file or files read, the project file first. Empty when none could be found. */
  readonly files: string[]
  readonly problems: ConfigProblem[]
  readonly exitCode = 14
  constructor(files: string[], problems: ConfigProblem[]) {
    super(
      (files.length === 0
        ? 'the osdlc config cannot be read:\n'
        : `${files.join(' + ')} ${files.length > 1 ? 'do' : 'does'} not follow the osdlc config spec:\n`) +
        problems.map((p) => `  ${p.path}: ${p.message} (${p.kind})`).join('\n'),
    )
    this.name = 'ConfigProblemsError'
    this.files = files
    this.problems = problems
  }
}
