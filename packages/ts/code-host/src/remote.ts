/**
 * Reading and showing a git remote's URL. Both the adapter selection and the
 * auth checks go through here, so they agree on what a remote names, and no
 * message of theirs shows a credential that is written into the URL.
 *
 * Not on the package entry.
 */

import { parseRemoteUrl, type RemoteCoordinate } from '@osdlc/typed-git'

/** A `scheme://` URL with no query, whose only `@`, if any, ends the user part before the first `/`. */
const PLAIN_URL = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?[^/@]*\/[^@?#]*$/i

/** The scp form with a user, `git@host:owner/repo`, with no query. */
const SCP_FORM = /^[^@:/\\]*@[^@:/\\?#]+:[^@?#]*$/

/**
 * {@link parseRemoteUrl}, but null where part of a credential could be read as
 * the host, owner or repository: a `scheme://` URL with an `@` after its user
 * part or with a query, and text with no scheme that holds an `@`, `?` or `#`
 * and is not the scp form, such as `user:password@host/owner/repo`. Neither GitHub
 * nor Forgejo allows `@`, `?` or `#` in an owner or repository name.
 */
export function readRemote(url: string): RemoteCoordinate | null {
  const text = url.trim()
  if (text.includes('://') ? !PLAIN_URL.test(text) : /[@?#]/.test(text) && !SCP_FORM.test(text))
    return null
  return parseRemoteUrl(text)
}

/**
 * `url` with `***` in place of its user name, password and query, to show or
 * log. An error's `message` or a check's `detail` can end up in a terminal, a
 * crash report or a log line, and none of those should see a credential.
 *
 * Too little is shown rather than too much. Everything up to the last `@`
 * goes, because a password can hold an unescaped `@` or `/`, so an `@` in the
 * path hides the host too. With a `?` or `#` before that `@`, nothing tells a
 * password from a query, so all of it goes. The scp form `git@host:owner/repo`
 * stays whole: ssh takes no password there.
 */
export function redactRemoteUrl(url: string): string {
  const scheme = /^\s*[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0]
  if (scheme === undefined && SCP_FORM.test(url.trim())) return url
  const rest = url.slice(scheme?.length ?? 0)
  const last = rest.lastIndexOf('@')
  const query = rest.search(/[?#]/)
  if (query !== -1 && query < last) return `${scheme ?? ''}***`
  const shown = query === -1 ? rest : `${rest.slice(0, query + 1)}***`
  return `${scheme ?? ''}${last === -1 ? shown : `***${shown.slice(last)}`}`
}
