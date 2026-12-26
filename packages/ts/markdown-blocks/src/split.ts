/** Where a line is in its source: `[start, end)` without the line ending, and where the next line starts. */
export interface LineSpan {
  start: number
  end: number
  next: number
}

/**
 * The lines of `source`. A line ends at `\n`, `\r\n` or `\r`, and a line
 * ending at the end of the source starts no further line. A leading byte
 * order mark is not part of the first line.
 */
export function splitLines(source: string): LineSpan[] {
  const spans: LineSpan[] = []
  let start = source.charCodeAt(0) === 0xfeff ? 1 : 0
  while (start < source.length) {
    let end = start
    while (end < source.length) {
      const code = source.charCodeAt(end)
      if (code === 10 || code === 13) break
      end++
    }
    let next = end
    if (next < source.length) {
      next += source.charCodeAt(next) === 13 && source.charCodeAt(next + 1) === 10 ? 2 : 1
    }
    spans.push({ start, end, next })
    start = next
  }
  return spans
}
