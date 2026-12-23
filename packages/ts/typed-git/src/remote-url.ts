/**
 * Host-agnostic reading of a git remote URL into its coordinate.
 *
 * `parseGitUrl` (git-url.ts) is built on `hosted-git-info`, which knows only a
 * fixed list of hosts and answers null for a self-hosted Forgejo or Gitea. A
 * remote read from a checkout's own config is always a clone URL (scp-style or
 * `scheme://`), so this parses that shape for any host and needs no
 * dependency. That is why `Git.remoteOwnerRepo` uses it rather than
 * `parseGitUrl`, and why it is on the `./client` entry.
 */

/** A remote clone URL split into where it lives and what it names. */
export interface RemoteCoordinate {
  owner: string
  repo: string
  host: string
  /** The port of an `http(s)://` remote, or null. scp-style has none; `ssh://` ports are not carried. */
  port: number | null
}

/**
 * The host and path of git's scp-like form, `[user@]host:path`, or null. git
 * reads a remote as that form when a colon comes before any slash and no
 * `://` follows it. With no user, a single letter before the colon is a
 * Windows drive (`C:/x`, `C:\\x`), not a host: git reads it so on Windows
 * only, and this reads it so on every platform, so a remote means the same
 * wherever it is read. Not on the package entry.
 */
export function scpParts(url: string): { host: string; path: string } | null {
  if (url.includes('://')) return null
  const m = /^(?:([^@/:\\]+)@)?([^@/:\\]+):(.+)$/.exec(url)
  if (m === null) return null
  const [, user, host, path] = m
  if (user === undefined && /^[A-Za-z]$/.test(host!)) return null
  return { host: host!, path: path! }
}

/**
 * Parses `[user@]host:owner/repo.git` (scp-style, {@link scpParts}) and
 * `scheme://[user@]host[:port]/owner/repo[.git]`. The last two path segments
 * are the owner and repo, so a nested group (`group/sub/repo`) answers
 * `owner: "sub"`. Returns null for anything else (a local path, a Windows
 * drive path such as `C:/x` on any platform, a `file://` URL, a single path
 * segment).
 *
 * In the `scheme://` form the host starts after the last `@` before the path,
 * so an unescaped `@` in a user or password puts no part of it in `host`. An
 * unescaped `/` ends the user part, as in any URL. A URL with nothing between
 * that `@` and the path names no host, and is null.
 *
 * Only an `http(s)://` port is read. An `ssh://` port is dropped, so `port` is
 * null for `ssh://git@host:2222/owner/repo.git`.
 */
export function parseRemoteUrl(url: string): RemoteCoordinate | null {
  const trimmed = url.trim()
  // `file://localhost/srv/git/a/b.git` is a local path, not a forge coordinate.
  if (/^file:/i.test(trimmed)) return null
  const scp = scpParts(trimmed)
  const uri = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/]*@)?([^@/:]+)(?::(\d+))?\/(.+)$/i.exec(trimmed)
  if (scp === null && uri === null) return null
  const host = scp?.host ?? uri![1]!
  // `scp` has no port syntax: its `:` separates host and path.
  const port =
    uri !== null && /^https?:/i.test(trimmed) && uri[2] !== undefined ? Number(uri[2]) : null
  const rest = scp?.path ?? uri![3]!
  // Trim the slashes first, so `repo.git/` loses its `.git` too.
  const path = rest.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  const parts = path.split('/').filter((p) => p !== '')
  if (parts.length < 2) return null
  return { host, port, owner: parts[parts.length - 2]!, repo: parts[parts.length - 1]! }
}
