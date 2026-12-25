/**
 * Short names for a person: a candidate's id or folder as a result card
 * shows it, with the full id kept for a hover or a fold. Plain strings, no
 * Node, so the page can use them too.
 */

/**
 * Writes an id with the home folder as `~`, as the text output does. Default: as it is.
 *
 * @experimental
 */
export type Tilde = (id: string) => string

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The folders temporary trees sit in, whose long names say nothing to a person. */
const TEMP_ROOTS = ['/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/']

/** The last part of `path`. */
export const baseName = (path: string): string => {
  const parts = path.split('/').filter((p) => p !== '')
  return parts.at(-1) ?? path
}

/**
 * `path`, short: one in a repository's `.worktrees` folder as
 * `<repo> · .worktrees/…`; one under home with `~` through `tilde`; one in a
 * temporary folder from its last generated part (a UUID, or a name of more
 * than 40 characters, as a session's) on, after `…/`, or its last three
 * parts when it has none; any other as it is.
 */
export function shortPath(path: string, tilde?: Tilde): string {
  const at = path.indexOf('/.worktrees/')
  if (at > 0) return `${baseName(path.slice(0, at))} · ${path.slice(at + 1)}`
  const home = tilde === undefined ? path : tilde(`x:${path}`).slice(2)
  if (home !== path) return home
  if (TEMP_ROOTS.some((t) => path.startsWith(t))) {
    const parts = path.split('/').filter((p) => p !== '')
    let cut = -1
    parts.forEach((p, i) => {
      if (UUID.test(p) || p.length > 40) cut = i
    })
    const rest = cut >= 0 ? parts.slice(cut + 1) : parts.length > 4 ? parts.slice(-3) : []
    return rest.length === 0 ? path : `…/${rest.join('/')}`
  }
  return path
}

/** What a short name is made from when the plan has the candidate: its ref and the folder it belongs to. */
export interface NameFacts {
  ref?: string | undefined
  at?: string | undefined
}

/**
 * Candidate `id`'s short name: a branch's as `<repo> · branch <name>`, a ref
 * with the folder it belongs to as `<folder> · <ref>`, a folder by
 * {@link shortPath}, anything else as its id without the kind.
 */
export function shortName(id: string, tilde?: Tilde, facts: NameFacts = {}): string {
  const colon = id.indexOf(':')
  if (colon < 0) return id
  const kind = id.slice(0, colon)
  const rest = id.slice(colon + 1)
  if (facts.ref !== undefined) {
    const what = kind === 'branch' ? `branch ${facts.ref}` : facts.ref
    return facts.at === undefined ? what : `${baseName(facts.at)} · ${what}`
  }
  // A git branch's id is `<kind>:<repo>:<name>`; a branch name has no `:`.
  if ((kind === 'branch' || kind === 'remote') && rest.startsWith('/')) {
    const last = rest.lastIndexOf(':')
    if (last > 0) {
      const what = kind === 'branch' ? 'branch' : 'remote branch'
      return `${baseName(rest.slice(0, last))} · ${what} ${rest.slice(last + 1)}`
    }
  }
  return rest.startsWith('/') ? shortPath(rest, tilde) : rest
}

/**
 * `text` for a person: each candidate id (`kind:/path`, no web address) by {@link shortName},
 * every other absolute path by {@link shortPath}, and each byte count
 * `N bytes` in a person's units.
 */
export function plainText(
  text: string,
  formatBytes: (bytes: number) => string,
  tilde?: Tilde,
): string {
  return text
    .replace(/(^|[\s(])([a-z][a-z-]*:\/(?!\/)[^\s'"`),;]*)/g, (_m, pre: string, id: string) => {
      return pre + shortName(id, tilde)
    })
    .replace(/(^|[\s(:'"`])(\/[^\s'"`),;]*)/g, (_m, pre: string, path: string) => {
      return pre + shortPath(path, tilde)
    })
    .replace(/\b(\d+) bytes\b/g, (_m, n: string) => formatBytes(Number(n)))
}
