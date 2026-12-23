/**
 * Which repository a remote names, for matching remotes across checkouts.
 *
 * Two questions, answered differently. {@link repositoryAddress} and
 * {@link canonicalAddress} are keys: equal only where two remotes surely name
 * one repository (but for a URL's query, which they leave out), since a sweep
 * leaves out the rows of a remote whose key it has seen. {@link mayBeSameRepository} is the careful one `clean` asks before
 * it removes a worktree that a remote branch covers: true as well where the
 * names match but the hosts cannot be told apart.
 */

import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { isSshRemote, parseRemoteRepo, readRemote, type SshAliasResolver } from '@osdlc/typed-git'

import { redactUrl } from './util.ts'

/** The port each scheme uses when a URL names none. */
const DEFAULT_PORT: Record<string, string> = { http: '80', https: '443', ssh: '22', git: '9418' }

/** A `scheme://` URL with no query or fragment whose host is what follows its first `@`, if it has one. */
const PLAIN_URL =
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?(?:\[[^\]]*\]|[^@/:?#\s]+)(?::\d*)?(?:\/[^?#]*)?$/i

/**
 * `url` as given, or without its credentials, query and fragment where part of
 * them would read as the host or the path: a query, which may hold a token, or
 * a password with an `@` or a `/` that is not escaped. What is read from the
 * answer names the remote in reports.
 */
export function readableUrl(url: string): string {
  return !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || PLAIN_URL.test(url) ? url : redactUrl(url)
}

/**
 * A network URL as `host[:port]/path`, the same for `git@host:o/r.git`,
 * `ssh://git@host/o/r` and `https://host/o/r/`; the whole path is kept, so
 * nested groups stay apart, and a scheme's own default port is left out. Null
 * for a path on this machine, including `file://` and a Windows drive path.
 */
export function networkRemoteKey(url: string): string | null {
  const u = readableUrl(url.trim())
  if (/^[a-z]:[\\/]/i.test(u) || /^file:/i.test(u)) return null
  const uri = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?(\/.*)?$/i.exec(u)
  const scp = uri === null ? /^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(u) : null
  const host = uri?.[2] ?? scp?.[1]
  if (host === undefined) return null
  const named = uri?.[3]
  const port =
    named === undefined || named === DEFAULT_PORT[uri![1]!.toLowerCase()] ? '' : `:${named}`
  const path = (uri?.[4] ?? scp?.[2] ?? '').replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return `${host.toLowerCase()}${port}/${path}`
}

/**
 * The key of the repository `url` names: {@link networkRemoteKey}, with
 * github.com's other host names read as github.com. The path is lower-cased
 * only on a GitHub or GitLab host, which read `Acme/App` and `acme/app` as one
 * repository; another server may not. Null when the URL names no `owner/name`
 * on a network host.
 */
export function repositoryAddress(url: string | null): string | null {
  const remote = url === null ? null : parseRemoteRepo(readableUrl(url))
  const key = url === null ? null : networkRemoteKey(url)
  if (remote === null || key === null) return null
  // Its SSH-over-443 endpoint has a port, and is still github.com.
  if (remote.host === 'github.com') return canonicalAddress(`${remote.owner}/${remote.repo}`)
  return foldsCase(remote.host) ? key.toLowerCase() : key
}

/** Hosts known by name to be GitHub or GitLab; `gitlab` in the name is how `auto` chooses a provider too. */
function foldsCase(host: string): boolean {
  return host.includes('github') || host.includes('gitlab') || host.endsWith('.ghe.com')
}

/**
 * The key of a repository by the name its provider gives it
 * (`RemoteInfo.canonical`): `owner/name` on github.com, `host/owner/name`
 * elsewhere. Lower-cased, since only a forge that ignores case answers.
 */
export function canonicalAddress(name: string): string {
  return (name.split('/').length === 2 ? `github.com/${name}` : name).toLowerCase()
}

/** The key of a remote's repository: by its canonical name, else by its URL; null for neither. */
export function addressOf(remote: {
  canonical?: string | null | undefined
  address?: string | null | undefined
}): string | null {
  return remote.canonical == null ? (remote.address ?? null) : canonicalAddress(remote.canonical)
}

/** One name a remote's repository goes by. */
export interface RepositoryName {
  /** Lower-cased, with no port; null for a path on this machine. */
  host: string | null
  /** The path: on a host, lower-cased. */
  path: string
  /** The URL it was read from; null for a name a provider gave. */
  url: string | null
}

/** The name the remote URL `url` of the checkout at `root` gives its repository. */
export function nameFromUrl(url: string, root: string): RepositoryName {
  const key = networkRemoteKey(url)
  if (key === null) return { host: null, path: localRepository(url, root), url }
  const slash = key.indexOf('/')
  return {
    host: parseRemoteRepo(readableUrl(url))?.host ?? key.slice(0, slash).replace(/:\d+$/, ''),
    path: key.slice(slash + 1).toLowerCase(),
    url,
  }
}

/** The name `canonical` (`RemoteInfo.canonical`) gives a repository. */
export function nameFromCanonical(canonical: string): RepositoryName {
  const key = canonicalAddress(canonical)
  const slash = key.indexOf('/')
  return { host: key.slice(0, slash), path: key.slice(slash + 1), url: null }
}

/**
 * The directory a local remote URL reaches, links resolved, so every spelling
 * of it agrees. Like git, `x` means `x.git` where there is no `x`, and a
 * checkout's `.git` is the checkout.
 */
function localRepository(url: string, root: string): string {
  const u = url.trim()
  let path = u
  if (/^file:/i.test(u)) {
    path = u.replace(/^file:\/\/(localhost(?=\/))?/i, '')
    try {
      path = decodeURIComponent(path)
    } catch {
      // Not percent-encoded: the path as written.
    }
  }
  const asked = resolve(root, path)
  const found = [asked, `${asked}.git`].find((p) => existsSync(p))
  if (found === undefined) return asked
  const real = realpathSync(found)
  return existsSync(join(real, '.git')) ? realpathSync(join(real, '.git')) : real
}

/**
 * Whether two names may be one repository's. Certain when they agree on host
 * and path, once ssh's config has said what an SSH alias stands for. Also true
 * where it cannot be told: the same path on two hosts of which one looks like
 * an alias ssh did not resolve, or one path ending in the other on one host (a
 * server's SSH and web paths can differ by a prefix). A port is not compared:
 * one server's SSH and web ports differ.
 */
export function mayBeSameRepository(
  a: RepositoryName,
  b: RepositoryName,
  resolveAlias: SshAliasResolver,
): boolean {
  if (a.host === null || b.host === null) return a.host === b.host && a.path === b.path
  if (!endsIn(a.path, b.path) && !endsIn(b.path, a.path)) return false
  if (a.host === b.host) return true
  const [hostA, hostB] = [hostBehind(a, resolveAlias), hostBehind(b, resolveAlias)]
  if (hostA === hostB) return true
  // Whole paths from here on: the hosts already differ in name.
  if (a.path !== b.path) return false
  return (
    (hostA === a.host && looksLikeAlias(a, hostB)) || (hostB === b.host && looksLikeAlias(b, hostA))
  )
}

/** Forges with one host name each, `www.` and the SSH-over-443 names aside: no other host is theirs. */
const PUBLIC_FORGES = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'])

/**
 * Whether a delete through `push` may take a branch that `fetch` reads: as
 * {@link mayBeSameRepository}, and also where one whole path is on two hosts,
 * one reached by SSH and the other by HTTP, since a self-hosted server can
 * have a name for each (`ssh.corp.example` and `git.corp.example`). Only for
 * keeping work: a wrong yes costs a worktree that stays.
 */
export function mayDeleteFrom(
  push: RepositoryName,
  fetch: RepositoryName,
  resolveAlias: SshAliasResolver,
): boolean {
  if (mayBeSameRepository(push, fetch, resolveAlias)) return true
  if (push.url === null || fetch.url === null || push.path !== fetch.path) return false
  const bySshAndHttp =
    (isSshRemote(push.url) && isHttp(fetch.url)) || (isHttp(push.url) && isSshRemote(fetch.url))
  return (
    bySshAndHttp &&
    [push, fetch].every((name) => !PUBLIC_FORGES.has(hostBehind(name, resolveAlias)))
  )
}

function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

/** `path` is `tail`, or ends in it as whole segments. */
function endsIn(path: string, tail: string): boolean {
  return path === tail || path.endsWith(`/${tail}`)
}

/** The host `name`'s URL reaches: what ssh's config gives for an SSH alias, else the host as written. */
function hostBehind(name: RepositoryName, resolveAlias: SshAliasResolver): string {
  const read = name.url === null ? null : readRemote(name.url, resolveAlias)
  return read?.host ?? name.host!
}

/** An SSH host named like the usual aliases for `host`: with no dot (`work`), or holding its name (`github.com-work`). */
function looksLikeAlias(name: RepositoryName, host: string): boolean {
  if (name.url === null || !isSshRemote(name.url)) return false
  return !name.host!.includes('.') || name.host!.includes(host)
}
