/**
 * Selecting part of a note the way an Obsidian link fragment does: `[[Note#Heading]]`,
 * `[[Note#Parent#Child]]` and `[[Note#^block-id]]`. A port of the Rust crate's `select` module.
 *
 * This reads the body as lines, not through the `DocTree` projection, because the two answer
 * different questions. The tree makes the first H1 the document title, while a link fragment
 * treats every heading the same: `#Title` selects the H1 section like any other heading. The
 * rules are Obsidian's:
 *
 * - **A heading** is an ATX heading (`#` to `######`, then whitespace, then text), up to three
 *   spaces in. A closing `#` run counts only after a space or tab, so `## Learn C#` is the
 *   heading `Learn C#`. Headings inside fenced code are not headings. A fence opens on a line of
 *   three or more backticks or tildes, up to three spaces in, and closes on a line of at least as
 *   many of the same character, whatever follows them: the rules of some agent-skill renderers,
 *   as the `@osdlc/markdown-link` fence scan, `Fences`, reads them under `'skill-export'`.
 * - **A section** is its heading line through the line before the next heading of the same or a
 *   shallower level, so subsections come with it.
 * - **A heading path** (`Parent#Child`) names the heading by its last segment. The segments
 *   before it must be the nearest headings above it, in order (plain heading ancestry: an H1 is
 *   an ancestor like any other heading). The first heading that matches wins.
 * - **A selector** is first tried as one heading's whole text, since a heading may contain `#`.
 *   Only when no heading has that text is it split on `#` into a path.
 * - **A block** `^id` is labelled by a marker at the end of a line (after whitespace) or alone
 *   on a line, outside fenced code. Here fences follow CommonMark, inside list items and block
 *   quotes too, as `Fences` reads them under `'commonmark'`, the scan the Rust crate uses. It
 *   does not track lazy continuation lines: a paragraph line not indented to its list item ends
 *   the item, so a fence indented under the item after it opens outside the item. Alone on its
 *   line, a marker labels the paragraph, list or fenced code above it, blank lines skipped. At
 *   the end of a list item it labels that one item. At the end of any other line it labels the
 *   paragraph the line ends. A paragraph, list or fenced code is walked back to a blank line or a heading,
 *   and neither ends the walk inside fenced code. A marker on a heading line, or alone on the
 *   line right under a heading, selects just that heading. The marker is never part of the
 *   selection.
 *
 * Every selection is trimmed of surrounding whitespace. The `*Range` functions give the
 * selection as UTF-16 offsets into the body, which index a JavaScript string (the Rust crate
 * gives byte offsets). The others give the text, which is the same characters with each `\r\n`
 * read as `\n`. Whitespace here is Unicode's `White_Space`, as Rust's `char::is_whitespace`
 * reads it: unlike JavaScript's `\s`, U+0085 counts and U+FEFF does not.
 */

import { type CodeRules, Fences } from '@osdlc/markdown-link'

/** A selection's UTF-16 offsets into the body: `body.slice(start, end)` is its source. */
export interface BodyRange {
  start: number
  end: number
}

/** An ATX heading line's level, 1 to 6, and its text. */
export interface AtxHeading {
  depth: number
  text: string
}

/** One body line: its text (terminator and a trailing `\r` stripped) and where it starts. */
interface Line {
  text: string
  start: number
}

/** Unicode's `White_Space`: each is one UTF-16 unit, so `charCodeAt` reads it whole. */
function isWhiteSpace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  )
}

function trimStartLength(s: string): number {
  let i = 0
  while (i < s.length && isWhiteSpace(s.charCodeAt(i))) i++
  return i
}

function trimEndLength(s: string): number {
  let end = s.length
  while (end > 0 && isWhiteSpace(s.charCodeAt(end - 1))) end--
  return end
}

function trimEnd(s: string): string {
  return s.slice(0, trimEndLength(s))
}

function trim(s: string): string {
  const end = trimEndLength(s)
  return s.slice(Math.min(trimStartLength(s), end), end)
}

function linesOf(body: string): Line[] {
  const out: Line[] = []
  let start = 0
  for (const raw of body.split('\n')) {
    out.push({ text: raw.endsWith('\r') ? raw.slice(0, -1) : raw, start })
    start += raw.length + 1
  }
  return out
}

/** The range `start`..`end` of `body`, with leading and trailing whitespace dropped. */
function trimmed(body: string, start: number, end: number): BodyRange {
  const slice = body.slice(start, end)
  const from = start + trimStartLength(slice)
  const to = start + trimEndLength(slice)
  return { start: from, end: Math.max(to, from) }
}

/** The text from the start of line `from` to the end of line `to`'s text, trimmed. */
function span(body: string, lines: Line[], from: number, to: number): BodyRange {
  return trimmed(body, lines[from]!.start, lines[to]!.start + lines[to]!.text.length)
}

/** The text of `range` in `body`, `\r\n` read as `\n`. */
function textOf(body: string, range: BodyRange): string {
  return body.slice(range.start, range.end).replaceAll('\r\n', '\n')
}

/**
 * An ATX heading's level and text: `^ {0,3}(#{1,6})\s+(.+?)\s*$`, with a closing `#` run
 * stripped when a space or tab precedes it. A bare `##` or `## ` is not a heading. `##  `
 * (whitespace for text) is one with empty text, which ends sections but is never selected.
 *
 * For example, `atxHeading('## Learn C#')` is `{ depth: 2, text: 'Learn C#' }`.
 */
export function atxHeading(line: string): AtxHeading | undefined {
  let indent = 0
  while (indent < 3 && line.charCodeAt(indent) === 0x20) indent++
  const rest = line.slice(indent)
  let hashes = 0
  while (rest.charCodeAt(hashes) === 0x23) hashes++
  if (hashes === 0 || hashes > 6) return undefined
  const after = rest.slice(hashes)
  if (after.length < 2 || !isWhiteSpace(after.charCodeAt(0))) return undefined
  return { depth: hashes, text: withoutClosingHashes(trim(after)) }
}

/**
 * Drops a closing `#` run, which CommonMark counts only when a space or tab precedes it (or it
 * is the whole text): `Learn C#` keeps its `#`.
 */
function withoutClosingHashes(text: string): string {
  let end = text.length
  while (end > 0 && text.charCodeAt(end - 1) === 0x23) end--
  const before = text.slice(0, end)
  if (before === '' || before.endsWith(' ') || before.endsWith('\t')) return trimEnd(before)
  return text
}

/**
 * Whether each line is part of fenced code by `rules`, its marker lines included: the
 * `@osdlc/markdown-link` fence scan, `Fences`, one line at a time.
 */
function fenced(lines: Line[], rules: CodeRules): boolean[] {
  const fences = new Fences(rules)
  return lines.map((line) => fences.line(line.text) !== 'outside')
}

/** `atxHeading` for each line, `undefined` inside fenced code. */
function liveHeadings(lines: Line[]): Array<AtxHeading | undefined> {
  const inFence = fenced(lines, 'skill-export')
  return lines.map((line, i) => (inFence[i] ? undefined : atxHeading(line.text)))
}

function selectHeadingPathIn(
  body: string,
  lines: Line[],
  headings: Array<AtxHeading | undefined>,
  wanted: readonly string[],
): BodyRange | undefined {
  // The open heading at each level, so the ancestry is known when a candidate appears.
  const ancestry: Array<string | undefined> = Array.from({ length: 6 })
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]
    if (heading === undefined) continue
    const { depth, text } = heading
    ancestry[depth - 1] = text
    for (let deeper = depth; deeper < 6; deeper++) ancestry[deeper] = undefined
    // A heading with no text ends sections but is never selected.
    if (text === '' || wanted[wanted.length - 1] !== text) continue
    if (wanted.length > 1) {
      const ancestors = ancestry
        .slice(0, depth)
        .filter((t): t is string => t !== undefined && t !== '')
      const tailStart = Math.max(0, ancestors.length - wanted.length)
      if (ancestors.slice(tailStart).join('#') !== wanted.join('#')) continue
    }
    let end = index + 1
    while (end < lines.length) {
      const next = headings[end]
      if (next !== undefined && next.depth <= depth) break
      end++
    }
    return span(body, lines, index, end - 1)
  }
  return undefined
}

/**
 * The section of the first heading whose text is `path`'s last segment and whose nearest
 * ancestors are the segments before it, as a range of `body`. Segments are compared exactly, as
 * given. An empty `path` selects nothing.
 */
export function selectHeadingPathRange(
  body: string,
  path: readonly string[],
): BodyRange | undefined {
  const lines = linesOf(body)
  return selectHeadingPathIn(body, lines, liveHeadings(lines), path)
}

/** `selectHeadingPathRange` as text. For example, `selectHeadingPath(body, ['Guide', 'Setup'])`. */
export function selectHeadingPath(body: string, path: readonly string[]): string | undefined {
  const range = selectHeadingPathRange(body, path)
  return range && textOf(body, range)
}

/**
 * The section a link fragment's heading selector names, as a range of `body`: the whole trimmed
 * selector as one heading's text first, then the selector split on `#` (empty segments dropped,
 * each trimmed) as a heading path.
 */
export function selectHeadingRange(body: string, selector: string): BodyRange | undefined {
  const lines = linesOf(body)
  const headings = liveHeadings(lines)
  const path = selector
    .split('#')
    .map(trim)
    .filter((part) => part !== '')
  return (
    selectHeadingPathIn(body, lines, headings, [trim(selector)]) ??
    selectHeadingPathIn(body, lines, headings, path)
  )
}

/** `selectHeadingRange` as text. For example, `selectHeading(body, 'Guide#Setup')`. */
export function selectHeading(body: string, selector: string): string | undefined {
  const range = selectHeadingRange(body, selector)
  return range && textOf(body, range)
}

/** The block `^id` labels, as a range of `body`. The module doc gives the three shapes. */
export function selectBlockRange(body: string, id: string): BodyRange | undefined {
  const lines = linesOf(body)
  const inFence = fenced(lines, 'commonmark')
  const isHeading = (i: number): boolean => !inFence[i] && atxHeading(lines[i]!.text) !== undefined
  // The first line of the block that ends on line `end`: up to a blank line or a heading, or
  // `end` itself when it is a heading. A blank line in fenced code is part of the block, unless
  // the code ends there because the list item or quote around it does.
  const blockStart = (end: number): number => {
    let start = end
    while (
      start > 0 &&
      !isHeading(start) &&
      !isHeading(start - 1) &&
      ((inFence[start - 1]! && inFence[start]!) || trim(lines[start - 1]!.text) !== '')
    ) {
      start--
    }
    return start
  }

  for (let index = 0; index < lines.length; index++) {
    if (inFence[index]) continue
    const line = lines[index]!
    const caretAt = blockMarkerPosition(line.text, id)
    if (caretAt === undefined) continue

    if (trim(line.text) === `^${id}`) {
      let end = index - 1
      while (end >= 0 && trim(lines[end]!.text) === '') end--
      // A marker with nothing above it labels nothing.
      if (end < 0) break
      return span(body, lines, blockStart(end), end)
    }

    const cleanedEnd = line.start + trimEndLength(line.text.slice(0, caretAt))
    if (isListItem(line.text)) return trimmed(body, line.start, cleanedEnd)
    return trimmed(body, lines[blockStart(index)]!.start, cleanedEnd)
  }
  return undefined
}

/** `selectBlockRange` as text. For example, `selectBlock(body, 'install')`. */
export function selectBlock(body: string, id: string): string | undefined {
  const range = selectBlockRange(body, id)
  return range && textOf(body, range)
}

/**
 * What a link fragment selects, as a range of `body`: no fragment the whole body, `^id` a block,
 * anything else a heading selector (`selectHeadingRange`). All trimmed.
 */
export function selectFragmentRange(body: string, fragment?: string): BodyRange | undefined {
  if (fragment === undefined) return trimmed(body, 0, body.length)
  if (fragment.startsWith('^')) return selectBlockRange(body, fragment.slice(1))
  return selectHeadingRange(body, fragment)
}

/**
 * `selectFragmentRange` as text. For example, `selectFragment(body, 'Setup')`,
 * `selectFragment(body, '^install')`, or `selectFragment(body)` for the whole body.
 */
export function selectFragment(body: string, fragment?: string): string | undefined {
  const range = selectFragmentRange(body, fragment)
  return range && textOf(body, range)
}

/** `(?:^|\s)\^id\s*$`: the offset of the `^` when `line` ends with the marker. */
function blockMarkerPosition(line: string, id: string): number | undefined {
  const end = trimEnd(line)
  if (!end.endsWith(id)) return undefined
  const beforeId = end.slice(0, end.length - id.length)
  if (!beforeId.endsWith('^')) return undefined
  const beforeCaret = beforeId.slice(0, -1)
  if (beforeCaret === '' || isWhiteSpace(beforeCaret.charCodeAt(beforeCaret.length - 1))) {
    return beforeCaret.length
  }
  return undefined
}

/** `^\s*(?:[-+*]|\d+[.)])\s+`: is this line a list item? */
function isListItem(line: string): boolean {
  const rest = line.slice(trimStartLength(line))
  if (rest[0] === '-' || rest[0] === '+' || rest[0] === '*') {
    return rest.length > 1 && isWhiteSpace(rest.charCodeAt(1))
  }
  let digits = 0
  while (rest.charCodeAt(digits) >= 0x30 && rest.charCodeAt(digits) <= 0x39) digits++
  if (digits === 0) return false
  const marker = rest[digits]
  if (marker !== '.' && marker !== ')') return false
  return digits + 1 < rest.length && isWhiteSpace(rest.charCodeAt(digits + 1))
}
