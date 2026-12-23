/**
 * Secret redaction, shared by every reader that returns MCP servers.
 *
 * MCP `env` and header values, and the user part and query values of a URL,
 * read {@link REDACTED} unless a caller asks for the values. Credential files
 * are never read for their values; see the providers.
 *
 * Runtime-agnostic: pure.
 */

import { asObject } from '../json.ts'

/** The text that replaces a secret value. */
export const REDACTED = '<redacted>'

/**
 * Redact the secret parts of every URL in `url`: the whole user part
 * (`user:password@` or a token used as the username, `token@`), and the value
 * of every query parameter. The user part ends at the last `@` before the first
 * `/`, `?`, `#` or space, so an `@` in a password does not end it. Works on the
 * text, so a URL with a `${VAR}` template (which `new URL` rejects) is covered
 * too.
 */
export function redactUrl(url: string): string {
  return url
    .replace(/(\/\/)[^/\s?#]+@/g, `$1${REDACTED}@`)
    .replace(/([?&][^=&#\s]+=)[^&#\s]*/g, `$1${REDACTED}`)
}

/** The string entries of an object, each value replaced with {@link REDACTED} when `redact` is set. */
export function stringRecord(value: unknown, redact: boolean): Record<string, string> {
  const obj = asObject(value)
  if (!obj) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') out[k] = redact ? REDACTED : v
  }
  return out
}

/** A flag whose value is a secret: `--` and a name that contains one of these words. */
const SECRET_FLAG = /^--[^=\s]*(token|secret|key|password|auth)/i

/** An HTTP credential header written as one argument, such as `Authorization: Bearer x` or `-HAuthorization: Bearer x`. */
const AUTH_HEADER = /^((?:-H|[^]*?\b)authorization\s*:\s*)[^]+$/i

/** A bearer credential written as one argument, such as `Bearer x`. */
const BEARER = /^(bearer\s+)[^]+$/i

/** A `KEY=value` argument: the key is all the text before the first `=`, without a space. */
const ASSIGNMENT = /^([^\s=]+)=/
const SECRET_KEY_NAME = /token|secret|key|password/i
/** A key that is the start of a URL or of a header, whose own rule applies. */
const NOT_A_KEY = /:\/\/|(?:^-H|\b)authorization:/i

/**
 * Redact the arguments of an MCP command that look like secrets:
 *   - every URL (`scheme://…`) through {@link redactUrl};
 *   - the value of a `--flag` whose name contains `token`, `secret`, `key`,
 *     `password` or `auth` (ignoring case), in both the `--flag value` and
 *     `--flag=value` forms. A next argument that starts with `--` is another
 *     flag, not the value, and is kept;
 *   - the value of a `KEY=value` argument whose `KEY` contains `token`,
 *     `secret`, `key` or `password`, ignoring case. `KEY` is all the text
 *     before the first `=`, so `X-Api-Key=x` and `-token=x` count; text with a
 *     space or `://` in it is no `KEY`;
 *   - the value of an `Authorization:` header argument, also when it is
 *     written onto its `-H` flag, and the token of a
 *     `Bearer <token>` argument.
 * Every other argument is returned as written.
 */
export function redactArgs(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const eq = arg.indexOf('=')
    const flag = eq < 0 ? arg : arg.slice(0, eq)
    if (SECRET_FLAG.test(flag)) {
      if (eq >= 0) out.push(`${arg.slice(0, eq)}=${REDACTED}`)
      else {
        out.push(arg)
        if (i + 1 < args.length && !args[i + 1]!.startsWith('--')) {
          out.push(REDACTED)
          i++
        }
      }
      continue
    }
    const key = ASSIGNMENT.exec(arg)?.[1]
    if (key !== undefined && SECRET_KEY_NAME.test(key) && !NOT_A_KEY.test(key)) {
      out.push(`${redactUrl(key)}=${REDACTED}`)
      continue
    }
    const header = AUTH_HEADER.exec(arg) ?? BEARER.exec(arg)
    if (header) {
      out.push(`${redactUrl(header[1]!)}${REDACTED}`)
      continue
    }
    out.push(arg.includes('://') ? redactUrl(arg) : arg)
  }
  return out
}
