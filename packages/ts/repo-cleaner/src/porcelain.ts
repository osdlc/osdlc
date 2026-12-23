/**
 * Reading `git status --porcelain` (v1) lines.
 *
 * @module
 */

/**
 * The path of one `git status --porcelain` (v1) line: the destination of a
 * rename or copy, and a path git quoted (a space, a non-ASCII byte) unquoted.
 */
export function porcelainPath(line: string): string {
  const path = line.slice(3)
  // Either column: a file moved with `git add -N` is ` R`.
  const moved = /^.?[RC]/.test(line)
  if (!moved && !path.startsWith('"')) return path
  const [first, rest] = readPorcelainPath(path)
  return moved && rest.startsWith(' -> ') ? readPorcelainPath(rest.slice(4))[0] : first
}

const UTF8 = new TextEncoder()

/** The first path of a rename or copy, or a quoted path, unquoted, and what follows it. */
function readPorcelainPath(text: string): [string, string] {
  if (!text.startsWith('"')) {
    const arrow = text.indexOf(' -> ')
    return arrow < 0 ? [text, ''] : [text.slice(0, arrow), text.slice(arrow)]
  }
  // A C-style string: `\ooo` octal bytes, which together spell UTF-8, and
  // the usual single-letter escapes.
  const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 }
  const bytes: number[] = []
  let i = 1
  while (i < text.length && text[i] !== '"') {
    if (text[i] !== '\\') {
      const c = String.fromCodePoint(text.codePointAt(i)!)
      bytes.push(...UTF8.encode(c))
      i += c.length
    } else if (/^[0-7]{3}$/.test(text.slice(i + 1, i + 4))) {
      bytes.push(parseInt(text.slice(i + 1, i + 4), 8))
      i += 4
    } else {
      const e = text[i + 1] ?? ''
      bytes.push(ESCAPES[e] ?? e.charCodeAt(0))
      i += 2
    }
  }
  return [new TextDecoder().decode(new Uint8Array(bytes)), text.slice(i + 1)]
}
