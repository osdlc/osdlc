import { STATS_SECTION } from './splice.ts'

/** The first line of the PR comment {@link statsComment} builds, which finds it again. */
export const STATS_COMMENT_MARKER = '<!-- code-stats:comment -->'

/** Longest comment body {@link statsComment} builds: GitHub refuses one over 65536 characters. */
export const COMMENT_LIMIT = 60_000

/**
 * The body of the PR comment that holds `block`: the marker, the statistics
 * heading and the block. A block that would make it longer than `limit` is
 * cut at a line end, with a line saying how to print the whole table.
 */
export function statsComment(block: string, limit: number = COMMENT_LIMIT): string {
  const head = `${STATS_COMMENT_MARKER}\n${STATS_SECTION.heading}\n\n`
  const whole = `${head}${block.trimEnd()}\n`
  if (whole.length <= limit) return whole
  const cut =
    '\n\n_The table is cut to fit a comment. `code-stats diff <pr> --detail` prints all of it._\n'
  const room = whole.slice(0, Math.max(head.length, limit - cut.length))
  const end = room.lastIndexOf('\n')
  return `${room.slice(0, end < head.length ? room.length : end)}${cut}`
}
