/**
 * The file patterns of `x-files`: which files a type's folder may hold besides its records.
 *
 * A pattern is made of parts joined by `/`. In a part, `*` matches any run of characters and `?`
 * matches one character; neither matches `/`. `{n}` matches a number: one or more of the digits 0 to
 * 9. A part that is `**` matches any number of path parts, none included. Every other character
 * matches itself, with the same case.
 *
 * A pattern with no `/` matches a file's name, at any depth. A pattern with a `/`, or `**` alone,
 * matches the file's whole path.
 */

/** Tells whether a file, by its path with `/` from the folder the pattern starts at, matches. */
export type FileMatcher = (path: string) => boolean

/** Why `pattern` is not a file pattern, or undefined when it is one. */
export function filePatternProblem(pattern: string): string | undefined {
  if (pattern === '') return 'must not be empty'
  if (pattern.includes('\\')) return 'must not hold a backslash; parts are joined by /'
  if (pattern.startsWith('/')) return 'must not start with /; it is a path from the folder'
  for (const part of pattern.split('/')) {
    if (part === '') return 'must not hold an empty part, such as a//b or a trailing /'
    if (part === '.' || part === '..') return `must not hold the part ${part}`
    if (part.includes('**') && part !== '**') return '** must be a whole part, as in a/**/b'
  }
  return undefined
}

/** What each wildcard matches, as a regular expression. */
const WILDCARDS = new Map([
  ['*', '[^/]*'],
  ['?', '[^/]'],
  ['{n}', '[0-9]+'],
])

/** One part of a pattern, as a test of one part of a path. */
function partMatcher(part: string): (name: string) => boolean {
  const source = part
    .split(/(\{n\}|[*?])/)
    .map((piece) => WILDCARDS.get(piece) ?? piece.replace(/[\\^$.|+()[\]{}]/g, '\\$&'))
    .join('')
  const re = new RegExp(`^${source}$`, 'u')
  return (name) => re.test(name)
}

/**
 * Compile `pattern`, which {@link filePatternProblem} has passed.
 *
 * @example
 * fileMatcher('*.sql')('a/b/query.sql') // true: a name, at any depth
 * fileMatcher('results/*.csv')('results/counts.csv') // true
 * fileMatcher('item-{n}.md')('item-12.md') // true, and false for item-draft.md
 * fileMatcher('results/*.csv')('old/results/counts.csv') // false: a path, from the folder
 */
export function fileMatcher(pattern: string): FileMatcher {
  if (!pattern.includes('/') && pattern !== '**') {
    const name = partMatcher(pattern)
    return (path) => name(path.slice(path.lastIndexOf('/') + 1))
  }
  const parts = pattern.split('/').map((p) => (p === '**' ? undefined : partMatcher(p)))
  const from = (p: number, names: string[], n: number): boolean => {
    if (p === parts.length) return n === names.length
    const part = parts[p]
    if (part === undefined) {
      for (let skip = n; skip <= names.length; skip++) if (from(p + 1, names, skip)) return true
      return false
    }
    const name = names[n]
    return name !== undefined && part(name) && from(p + 1, names, n + 1)
  }
  return (path) => from(0, path.split('/'), 0)
}
