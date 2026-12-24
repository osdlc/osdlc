/**
 * Reading a remote into the repository it names when its host is an SSH
 * config alias, and deciding whether two remotes name one repository.
 *
 * `parseRemoteRepo` takes a host as written. A remote such as
 * `git@github-work:acme/widgets.git` names a `Host` entry in the SSH config,
 * the usual setup for two accounts on one forge, and only ssh knows the host
 * behind it. {@link readRemote} asks `ssh -G`, as `gh` does.
 */

import { homedir } from 'node:os'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'

import { canonicalHost, parseRemoteRepo, type RemoteRepo } from './git-url.ts'
import { parseRemoteUrl, scpParts } from './remote-url.ts'

/** A repository to match: owner and repo, and its host when that is known. */
export type RepoCoordinate = Pick<RemoteRepo, 'owner' | 'repo'> & { host?: string | undefined }

/** Looks up the host an SSH config alias stands for; null when it stands for none. */
export type SshAliasResolver = (alias: string) => string | null

/**
 * One label of an alias: letters, digits, `_` and `-`, with `-` at neither end,
 * at most 63 characters. A DNS label in any letter case, plus `_`, which SSH
 * config aliases such as `github_work` use and which is neither shell syntax
 * nor option syntax.
 */
const ALIAS_LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i

/**
 * Whether `host` is a plain host name: at most 253 characters of labels
 * ({@link ALIAS_LABEL}) joined by `.`. Only such a name is passed to ssh.
 */
function plainHostName(host: string): boolean {
  return host.length <= 253 && host.split('.').every((label) => ALIAS_LABEL.test(label))
}

/**
 * A resolver that asks `ssh -G` for the host an alias stands for, and caches
 * each answer for the life of the resolver. Null when ssh is missing, fails,
 * or maps the alias to itself.
 *
 * An alias that is not a plain host name (labels of letters, digits, `_` and
 * `-`, joined by `.`) is null with no ssh call, so a remote's host reaches
 * ssh only when it can hold no shell syntax. `ssh -G` reads the person's
 * config, and an OpenSSH before 9.6 expands the host into a `Match exec`
 * command there unchecked; a checkout's own config chooses its remote's host.
 *
 * `runner` runs `ssh`. It defaults to command-seam's `spawnRunner`, which
 * finds `ssh` on absolute `PATH` entries only, as the git clients do for
 * `git`. ssh runs from the home directory with a 5 s limit, so a slow or
 * prompting config cannot hang the caller.
 */
export function sshAliasResolver(
  runner: CommandRunner = spawnRunner('ssh', { absolutePathOnly: true }),
): SshAliasResolver {
  const cache = new Map<string, string | null>()
  return (alias) => {
    const cached = cache.get(alias)
    if (cached !== undefined) return cached
    if (!plainHostName(alias)) return null
    // `--`, though a plain host name never starts with `-`.
    const out = runner.run(['-G', '--', alias], { cwd: homedir(), timeoutMs: 5_000 })
    // `$` under the `m` flag matches before a `\r` as well as a `\n`, and `\S` stops before it,
    // so CRLF output needs no `\r?`.
    const named = out.exitCode === 0 ? /^hostname (\S+)$/m.exec(out.stdout)?.[1] : undefined
    const host = named === undefined || named.toLowerCase() === alias.toLowerCase() ? null : named
    cache.set(alias, host)
    return host
  }
}

/** The resolver {@link readRemote} uses unless given another, so its cache lasts the process. */
const defaultResolver: SshAliasResolver = sshAliasResolver()

/**
 * Whether `url` is an SSH remote: `ssh://…` (or git's `git+ssh://` and
 * `ssh+git://` spellings), or the scp-like `[user@]host:path`
 * form git reads when a colon comes before any slash. With no user, a single
 * letter before the colon is a Windows drive (`C:/x`, `C:\\x`), on every
 * platform, as git reads it on Windows.
 */
export function isSshRemote(url: string): boolean {
  if (/^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(url)) return true
  return scpParts(url) !== null
}

/**
 * A remote URL read as `{host, owner, repo}`, as {@link parseRemoteRepo}
 * reads it, but with an SSH config alias replaced by the host ssh's config
 * gives for it (`git@github-work:o/r.git` or `git@github.com-work:o/r.git`).
 * The result is what the same URL written with the resolved host reads as:
 * the host lower-cased, `ssh.github.com` as `github.com` and
 * `www.gitlab.com` as `gitlab.com`, and a GitLab nested group whole in
 * `owner` (`group/sub`).
 *
 * ssh is asked only for an SSH remote whose host is not `github.com`, and for
 * the host as the URL writes it, since ssh's `Host` patterns are matched by
 * letter case. The
 * hosts of other URL schemes are taken as written, and an alias ssh cannot
 * resolve keeps its own name, as does one {@link sshAliasResolver} does not
 * pass to ssh because it is not a plain host name. Pass `resolveAlias` to answer without ssh; the
 * default runs `ssh -G` through {@link sshAliasResolver}.
 */
export function readRemote(
  url: string,
  resolveAlias: SshAliasResolver = defaultResolver,
): RemoteRepo | null {
  const remote = parseRemoteRepo(url)
  if (remote === null || remote.host === 'github.com' || !isSshRemote(url)) return remote
  // ssh matches `Host` patterns by letter case, and `remote.host` is lower-cased.
  const written = parseRemoteUrl(url)?.host
  const alias =
    written !== undefined && canonicalHost(written) === remote.host ? written : remote.host
  const target = resolveAlias(alias)
  if (target === null) return remote
  // Read the URL again with only the host replaced: hosted-git-info did not
  // know the alias host, so `remote` kept only the last two path segments.
  const path = sshPath(url)
  const parsed = path === null ? null : parseRemoteRepo(`ssh://git@${target}/${path}`)
  return parsed ?? { ...remote, host: canonicalHost(target) }
}

/**
 * The repository path of an SSH remote, without a leading `/`: the part
 * after the host of `ssh://[user@]host[:port]/path` (and its `git+ssh://`
 * and `ssh+git://` spellings), or after the colon of `[user@]host:path`.
 */
function sshPath(url: string): string | null {
  const text = url.trim()
  const path = (
    /^(?:ssh|git\+ssh|ssh\+git):\/\/(?:[^@/]+@)?[^/]+\/(.+)$/i.exec(text)?.[1] ??
    scpParts(text)?.path
  )?.replace(/^\/+/, '')
  return path === undefined || path === '' ? null : path
}

/**
 * Whether `a` and `b` name one repository: owner and repo in any letter case,
 * and the host too when both name one.
 */
export function sameRepo(a: RepoCoordinate, b: RepoCoordinate): boolean {
  if (a.host !== undefined && b.host !== undefined && a.host.toLowerCase() !== b.host.toLowerCase())
    return false
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase()
  )
}
