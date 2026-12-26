import { classifyLines } from './classify.ts'
import { splitLines } from './split.ts'
import type { ClassifyOptions, LineInfo, LineKind } from './types.ts'

/** One line of the source, as {@link lines} gives it. */
export interface Line {
  /** The line's index, counted from 0. */
  readonly index: number
  /** The line's text, without its line ending. */
  readonly text: string
  /** Where the line starts in the source, as a UTF-16 index. */
  readonly start: number
  /** Where the line's text ends in the source, before its line ending, as a UTF-16 index. */
  readonly end: number
  readonly info: LineInfo
}

/** Options for {@link lines}. */
export interface LinesOptions extends ClassifyOptions {
  /** The kinds of line to leave out. */
  readonly skip?: readonly LineKind[]
}

/**
 * The lines of `source` with what {@link classifyLines} says about each,
 * leaving out the kinds in `skip`.
 *
 * @example
 * ```ts
 * const text = '# A\n\n```\n# not a heading\n```\n'
 * for (const line of lines(text, { skip: ['code-fence', 'fenced-code'] })) {
 *   console.log(line.index, line.text)
 * }
 * // 0 '# A'
 * // 1 ''
 * ```
 */
export function* lines(
  source: string,
  options: LinesOptions = {},
): Generator<Line, void, undefined> {
  const infos = classifyLines(source, options)
  const skip = new Set(options.skip ?? [])
  const spans = splitLines(source)
  for (let index = 0; index < spans.length; index++) {
    const info = infos[index]!
    if (skip.has(info.kind)) continue
    const { start, end } = spans[index]!
    yield { index, text: source.slice(start, end), start, end, info }
  }
}
