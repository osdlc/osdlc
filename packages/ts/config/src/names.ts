/**
 * The spellings the spec fixes: where the files are, names, text, record
 * kinds, repositories and paths.
 */

/**
 * The project file, from the project root.
 * @experimental
 */
export const PROJECT_FILE = 'osdlc/project.yaml'
/**
 * One person's settings for one project, from the project root. Not committed.
 * @experimental
 */
export const LOCAL_PROJECT_FILE = 'osdlc/.local/project.yaml'
/**
 * A name: lowercase words joined by `-`, starting with a letter. A slug, a
 * workflow, a profile and a job are each a name.
 * @experimental
 */
export const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

/**
 * Text: one line. Not empty, no line break (U+000A to U+000D, U+0085, U+2028
 * and U+2029), and no whitespace (the Unicode `White_Space` characters) at
 * either end. A pattern for a regular expression in Unicode mode.
 * @experimental
 */
export const TEXT_PATTERN =
  '^\\P{White_Space}([^\\n\\u000B\\f\\r\\u0085\\u2028\\u2029]*\\P{White_Space})?$'

/**
 * A command: text that holds a character that is not whitespace. It may span
 * lines.
 * @experimental
 */
export const COMMAND_PATTERN = '\\P{White_Space}'

/**
 * An address: `http://` or `https://`, then characters with no whitespace.
 * @experimental
 */
export const ADDRESS_PATTERN = '^https?://\\P{White_Space}+$'

/**
 * A record kind, as a pack spells it: lowercase words joined by `_`.
 * @experimental
 */
export const RECORD_KIND = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/

/**
 * Whether `value` is a mapping: an object that is not a list and not `null`.
 */
export function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A repository: `host/owner/name`, with more owner segments where the host
 * has groups. The host is a domain name in lowercase, so it holds a dot. A
 * segment is letters, digits, `.`, `_` and `-`, and is not `.` or `..`, so an
 * organisation's `.github` repository is one. No scheme, no `.git` ending and
 * no trailing slash.
 * @experimental
 */
export const REPOSITORY =
  /^(?!.*\.git$)[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+(\/(?!\.{1,2}(\/|$))[A-Za-z0-9._-]+){2,}$/

/**
 * A pattern, for a JSON Schema, that a project path matches and any other
 * string does not. {@link projectPathProblem} is the check the reader runs,
 * and says why.
 * @experimental
 */
export const PROJECT_PATH_PATTERN = '^(?![/~])(?![A-Za-z]:)(?!(.*/)?\\.\\.(/|$))[^\\\\\\x00]+$'

/**
 * Why `path` is not a project path, or `null` when it is one. A project path
 * starts at the project root and stays inside it: not empty, not absolute, no
 * `~`, no `..` segment and no backslash, so it reads the same on every
 * machine.
 * @experimental
 */
export function projectPathProblem(path: string): string | null {
  if (path === '') return 'a path cannot be empty'
  if (path.includes('\0')) return 'a path cannot hold a NUL character'
  if (path.includes('\\')) return 'write a path with `/`, not a backslash'
  if (path.startsWith('/')) return 'a path starts at the project root, so it has no leading `/`'
  if (/^[A-Za-z]:/.test(path)) return 'a path starts at the project root, so it names no drive'
  if (path.startsWith('~')) return 'a path starts at the project root, so it cannot start with `~`'
  if (path.split('/').includes('..')) return 'a path stays inside the project, so it has no `..`'
  return null
}

/**
 * Whether `repo` is written `host/owner/name` ({@link REPOSITORY}).
 * @experimental
 */
export function isRepository(repo: string): boolean {
  return REPOSITORY.test(repo)
}
