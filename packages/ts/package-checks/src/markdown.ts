/**
 * The markdown reader both shape checks share, so a TypeScript and a Rust
 * README are judged by one rule.
 */

/** The lines of `text`, whether they end in LF or CRLF. */
export const linesOf = (text: string): string[] => text.split(/\r?\n/)

/**
 * The body of the `## <heading>` section of a markdown file, or null. Lines
 * inside a fenced code block are not headings. Only a fence at the start of a
 * line opens a block; as in CommonMark, one of the same character, at least as
 * long and with nothing after it, closes it.
 */
export function section(markdown: string, heading: string): string | null {
  const lines = linesOf(markdown)
  let fence: string | null = null
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) fence = null
      continue
    }
    const open = /^(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1]
    if (open !== undefined) fence = open
    else if (start === -1) {
      if (line.trimEnd() === `## ${heading}`) start = i + 1
    } else if (line.startsWith('## ')) {
      return lines.slice(start, i).join('\n')
    }
  }
  return start === -1 ? null : lines.slice(start).join('\n')
}

/**
 * True when a line of `text` has `command` and the package `name` as a whole
 * word: `@x/ui-kit` does not name `@x/ui`, while `@x/ui@1` does.
 */
export function showsInstall(text: string, command: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const word = new RegExp(`(?<![\\w@/.-])${escaped}(?![\\w/-]|\\.\\w)`)
  return linesOf(text).some((line) => line.includes(command) && word.test(line))
}
