/** Reading a string that is one whole link. No imports, so the browser code shares it. */

// A Markdown link as the validator reads one: escapes in the text, and a destination in `<...>`
// or with balanced parentheses, with an optional title.
const MARKDOWN =
  /^\[((?:\\.|[^[\]\\\n])*)\]\(\s*(<[^<>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)$/
// A looser one, for a path written with bare spaces.
const LOOSE = /^\[([^\]]*)\]\(([^)]*)\)$/
const WIKI = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]$/

const unescape = (text: string): string => text.replace(/\\(.)/g, '$1')

/** A string that is one whole Markdown link or wikilink, as a reference or a frontmatter link is. */
export function parseWholeLink(value: string): { text: string; href: string } | null {
  const text = value.trim()
  const md = MARKDOWN.exec(text)
  if (md !== null) {
    const raw = md[2] as string
    const href = unescape(raw.startsWith('<') ? raw.slice(1, -1) : raw)
    return href === '' ? null : { text: unescape(md[1] as string), href }
  }
  const loose = LOOSE.exec(text)
  if (loose !== null) {
    const raw = (loose[2] as string).trim()
    const href = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1).trim() : raw
    return href === '' || /[<>]/.test(href) ? null : { text: loose[1] as string, href }
  }
  const wiki = WIKI.exec(text)
  if (wiki !== null) return { text: wiki[2] || (wiki[1] as string), href: wiki[1] as string }
  return null
}
