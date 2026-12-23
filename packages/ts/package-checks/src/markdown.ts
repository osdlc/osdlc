/**
 * The markdown reader both shape checks share, so a TypeScript and a Rust
 * README are judged by one rule. `first-release` reads changelogs with it.
 */

/** The lines of `text`, whether they end in LF or CRLF. */
export const linesOf = (text: string): string[] => text.split(/\r?\n/)

/**
 * Every `## ` section of a markdown file, in order: the text after `## `, and
 * the lines up to the next such heading. Lines inside a fenced code block are
 * not headings. Only a fence at the start of a line opens a block; as in
 * CommonMark, one of the same character, at least as long and with nothing
 * after it, closes it.
 */
export function sections(markdown: string): { heading: string; body: string }[] {
  const found: { heading: string; lines: string[] }[] = []
  let fence: string | null = null
  for (const line of linesOf(markdown)) {
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) fence = null
    } else {
      fence = /^(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] ?? null
      if (line.startsWith('## ')) {
        found.push({ heading: line.slice(3).trimEnd(), lines: [] })
        continue
      }
    }
    found.at(-1)?.lines.push(line)
  }
  return found.map(({ heading, lines }) => ({ heading, body: lines.join('\n') }))
}

/** The body of the first `## <heading>` section of a markdown file, or null. See {@link sections}. */
export const section = (markdown: string, heading: string): string | null =>
  sections(markdown).find((s) => s.heading === heading)?.body ?? null

/**
 * True when a line of `text` has `command` and the package `name` as a whole
 * word: `@x/ui-kit` does not name `@x/ui`, while `@x/ui@1` does.
 */
export function showsInstall(text: string, command: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const word = new RegExp(`(?<![\\w@/.-])${escaped}(?![\\w/-]|\\.\\w)`)
  return linesOf(text).some((line) => line.includes(command) && word.test(line))
}
