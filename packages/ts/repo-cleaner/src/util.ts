/** Small helpers every module of the package shares. */

import { statSync } from 'node:fs'

import { failureOf } from '@osdlc/cli-tool'
import { CommandFailed } from '@osdlc/typed-git'

/** True when `path` is a directory; false for anything else, or when it cannot be read. */
export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** True when `path` is a regular file, or a link to one; false otherwise, or when it cannot be read. */
export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * True unless `path` is known to be gone: one that cannot be looked at (its
 * directory may not be entered, say) may well be there.
 */
export function mayExist(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

/**
 * `text` with every URL's credentials removed: the user-info before the last
 * `@` of a `scheme://` URL's host part (a password may hold an `@`, `?` or `#`
 * unescaped), and any query string or fragment. For a message or a name that
 * must not carry a token. Where there is no such `@`, a `:` followed by
 * anything but a port starts a password with a `/` in it, which goes up to the
 * URL's last `@`. What reads as a host, a port or a path stays: of
 * `https://me:12/x@host/`, all of it.
 */
export function redactUrl(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/gi, '$1')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)(?!\[)[^/\s@:]*:(?!\d*(?:[/\s?#]|$))\S*@/gi, '$1')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, '$1')
}

/**
 * An error as one line for a person: a failed git call's own output, or the
 * message. Takes a thrown error or a `try` door's failure, which is a
 * `Failure` rather than an `Error`; a failure's classified message reads
 * better than the raw output it was classified from. The text goes into
 * notes and report lines, so line breaks are folded into spaces and a URL
 * loses its credentials.
 */
export function errorText(err: unknown): string {
  return redactUrl(oneLine(rawErrorText(err)))
}

/**
 * Why a checkout could not be read, as {@link errorText} says it, but in git's
 * own words where it found no repository: they name the git dir it looked for,
 * while the classified message advises to make a repository.
 */
export function readErrorText(err: unknown): string {
  const failure = failureOf(err)
  const said = failure?.kind === 'not-a-repo' ? failure.detail?.trim() : undefined
  return said ? redactUrl(oneLine(said)) : errorText(err)
}

function rawErrorText(err: unknown): string {
  if (err instanceof CommandFailed) return err.detail.trim() || err.message
  if (err instanceof Error) return err.message
  const failure = failureOf(err)
  if (failure !== null) return failure.message || failure.detail?.trim() || ''
  return String(err)
}

const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim()

/** `1 commit`, `3 commits`. */
export const plural = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`

/** A glob as a regular expression: `*` stays inside a `/`-separated segment, `**` does not, `?` is one character. */
export function globRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 1
        if (glob[i + 1] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else out += '.*'
      } else out += '[^/]*'
    } else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}
