/**
 * `token` without line breaks, as both ways of sending it need it: curl's
 * config is read line by line, and a header value cannot hold one. A token
 * read from a CRLF `.env` file ends in one.
 *
 * Not on the package entry.
 */
export function tokenLine(token: string): string {
  return token.replace(/[\r\n]/g, '')
}
