/**
 * Line scanners for the block parser: each reads the text of one line from a
 * position, or a paragraph's text for a link reference definition. Every
 * marker is ASCII, so a scan over UTF-16 units never splits a character.
 */

const SPACE = 32
const TAB = 9
const NEWLINE = 10

export function isSpaceOrTab(code: number): boolean {
  return code === SPACE || code === TAB
}

/** Whether `s[from..]` is spaces and tabs only. */
export function restIsBlank(s: string, from: number): boolean {
  for (let i = from; i < s.length; i++) {
    if (!isSpaceOrTab(s.charCodeAt(i))) return false
  }
  return true
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}

/** How long the run of `code` at `s[at]` is. */
function runOf(s: string, at: number, code: number): number {
  let end = at
  while (end < s.length && s.charCodeAt(end) === code) end++
  return end - at
}

/** `#{1,6}` then a space, a tab or the end of the line: an ATX heading's opening. */
export function atxHeading(s: string, at: number): boolean {
  const run = runOf(s, at, 35)
  if (run < 1 || run > 6) return false
  const next = at + run
  return next >= s.length || isSpaceOrTab(s.charCodeAt(next))
}

/** An opening code fence: its character and length, or `null`. */
export function openingFence(s: string, at: number): { char: number; length: number } | null {
  const char = s.charCodeAt(at)
  if (char !== 96 && char !== 126) return null
  const length = runOf(s, at, char)
  if (length < 3) return null
  // A backtick fence's info string may not hold a backtick.
  if (char === 96 && s.indexOf('`', at + length) !== -1) return null
  return { char, length }
}

/** The length of a closing fence of `char` at `s[at]`, followed by spaces and tabs only, or 0. */
export function closingFence(s: string, at: number, char: number): number {
  const length = runOf(s, at, char)
  return length >= 3 && restIsBlank(s, at + length) ? length : 0
}

/**
 * `***`, `---` or `___`, three or more, with spaces and tabs between: a
 * thematic break. Gives -1 for one, or else where the scan stopped: at a
 * character that is not the mark, a space or a tab, or at the end of the line
 * when there are too few marks. A start before that index with the same mark
 * stops at the same place, so a caller need not scan from it again.
 */
export function thematicBreak(s: string, at: number): number {
  const mark = s.charCodeAt(at)
  if (mark !== 42 && mark !== 45 && mark !== 95) return at
  let count = 0
  for (let i = at; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code === mark) count++
    else if (!isSpaceOrTab(code)) return i
  }
  return count >= 3 ? -1 : s.length
}

/** `=+` or `-+`, then spaces and tabs only: a setext heading underline. */
export function setextUnderline(s: string, at: number): boolean {
  const mark = s.charCodeAt(at)
  if (mark !== 61 && mark !== 45) return false
  return restIsBlank(s, at + runOf(s, at, mark))
}

/** A list marker at `s[at]`. */
export interface ListMarker {
  /** The bullet character, or the ordered delimiter. */
  marker: '-' | '+' | '*' | '.' | ')'
  start: number | null
  /** The marker's length in characters. */
  length: number
}

/** A bullet or ordered list marker at `s[at]`, followed by a space, a tab or the end of the line. */
export function listMarker(s: string, at: number): ListMarker | null {
  const first = s.charCodeAt(at)
  let marker: ListMarker
  if (first === 45 || first === 43 || first === 42) {
    marker = { marker: s[at] as '-' | '+' | '*', start: null, length: 1 }
  } else if (isAsciiDigit(first)) {
    let end = at
    while (end < s.length && isAsciiDigit(s.charCodeAt(end))) end++
    const delimiter = s[end]
    if (end - at > 9 || (delimiter !== '.' && delimiter !== ')')) return null
    marker = { marker: delimiter, start: Number(s.slice(at, end)), length: end - at + 1 }
  } else {
    return null
  }
  const next = at + marker.length
  return next >= s.length || isSpaceOrTab(s.charCodeAt(next)) ? marker : null
}

// HTML blocks --------------------------------------------------------------

const RAW_TAGS = ['script', 'pre', 'textarea', 'style']

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'base',
  'basefont',
  'blockquote',
  'body',
  'caption',
  'center',
  'col',
  'colgroup',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'frame',
  'frameset',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'html',
  'iframe',
  'legend',
  'li',
  'link',
  'main',
  'menu',
  'menuitem',
  'nav',
  'noframes',
  'ol',
  'optgroup',
  'option',
  'p',
  'param',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'title',
  'tr',
  'track',
  'ul',
])

/** The end of the tag name at `s[at]`: an ASCII letter, then letters, digits and `-`. `at` when there is none. */
function tagNameEnd(s: string, at: number): number {
  if (at >= s.length || !isAsciiLetter(s.charCodeAt(at))) return at
  let end = at + 1
  while (end < s.length) {
    const code = s.charCodeAt(end)
    if (!isAsciiLetter(code) && !isAsciiDigit(code) && code !== 45) break
    end++
  }
  return end
}

/** `s` with ASCII letters lowercased and every other character as it is. */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))
}

function skipSpaceOrTab(s: string, at: number): number {
  let i = at
  while (i < s.length && isSpaceOrTab(s.charCodeAt(i))) i++
  return i
}

/** The end of a complete open tag at `s[at]` (`<` is there), or -1. */
function openTagEnd(s: string, at: number): number {
  const nameEnd = tagNameEnd(s, at + 1)
  if (nameEnd === at + 1) return -1
  let i = nameEnd
  for (;;) {
    const afterSpace = skipSpaceOrTab(s, i)
    const code = s.charCodeAt(afterSpace)
    if (code === 62) return afterSpace + 1
    if (code === 47) return s.charCodeAt(afterSpace + 1) === 62 ? afterSpace + 2 : -1
    // An attribute needs whitespace before it.
    if (afterSpace === i) return -1
    const first = s.charCodeAt(afterSpace)
    if (!(isAsciiLetter(first) || first === 95 || first === 58)) return -1
    let nameEnd2 = afterSpace + 1
    while (nameEnd2 < s.length) {
      const c = s.charCodeAt(nameEnd2)
      if (!(isAsciiLetter(c) || isAsciiDigit(c) || c === 95 || c === 46 || c === 58 || c === 45)) {
        break
      }
      nameEnd2++
    }
    i = nameEnd2
    // An optional value: `=` and an unquoted, single-quoted or double-quoted value.
    const beforeEquals = skipSpaceOrTab(s, i)
    if (s.charCodeAt(beforeEquals) === 61) {
      const v = skipSpaceOrTab(s, beforeEquals + 1)
      const quote = s.charCodeAt(v)
      if (quote === 34 || quote === 39) {
        const close = s.indexOf(quote === 34 ? '"' : "'", v + 1)
        if (close === -1) return -1
        i = close + 1
      } else {
        let end = v
        while (end < s.length) {
          const c = s.charCodeAt(end)
          if (
            isSpaceOrTab(c) ||
            c === 34 ||
            c === 39 ||
            c === 61 ||
            c === 60 ||
            c === 62 ||
            c === 96
          ) {
            break
          }
          end++
        }
        if (end === v) return -1
        i = end
      }
    }
  }
}

/** The end of a closing tag at `s[at]` (`</` is there), or -1. */
function closeTagEnd(s: string, at: number): number {
  const nameEnd = tagNameEnd(s, at + 2)
  if (nameEnd === at + 2) return -1
  const i = skipSpaceOrTab(s, nameEnd)
  return s.charCodeAt(i) === 62 ? i + 1 : -1
}

/**
 * The kind, 1 to 7, of the HTML block that `s[at..]` starts, as CommonMark
 * numbers them, or 0. Kind 7 cannot interrupt a paragraph; the caller checks
 * that.
 */
export function htmlBlockStart(s: string, at: number): number {
  if (s.charCodeAt(at) !== 60) return 0
  const rest = asciiLower(s.slice(at, at + 12))
  for (const tag of RAW_TAGS) {
    if (rest.startsWith(`<${tag}`)) {
      const next = at + 1 + tag.length
      const code = s.charCodeAt(next)
      if (next >= s.length || isSpaceOrTab(code) || code === 62) return 1
    }
  }
  if (rest.startsWith('<!--')) return 2
  if (rest.startsWith('<?')) return 3
  if (rest.startsWith('<!') && isAsciiLetter(s.charCodeAt(at + 2))) return 4
  if (s.startsWith('<![CDATA[', at)) return 5
  const closing = s.charCodeAt(at + 1) === 47
  const nameStart = at + (closing ? 2 : 1)
  const nameEnd = tagNameEnd(s, nameStart)
  if (nameEnd > nameStart && BLOCK_TAGS.has(asciiLower(s.slice(nameStart, nameEnd)))) {
    const code = s.charCodeAt(nameEnd)
    if (
      nameEnd >= s.length ||
      isSpaceOrTab(code) ||
      code === 62 ||
      (code === 47 && s.charCodeAt(nameEnd + 1) === 62)
    ) {
      return 6
    }
  }
  // The spec leaves open tags named pre, script, style or textarea out of
  // kind 7, but cmark, commonmark.js and micromark all take `<pre/>` as kind
  // 7, and so does this. Such a tag with a space or `>` after its name is kind
  // 1 above.
  if (nameEnd > nameStart) {
    const end = closing ? closeTagEnd(s, at) : openTagEnd(s, at)
    if (end !== -1 && restIsBlank(s, end)) return 7
  }
  return 0
}

/** Whether `line` meets the end condition of an HTML block of `kind` 1 to 5. */
export function htmlBlockEnds(line: string, kind: number): boolean {
  switch (kind) {
    case 1:
      // Without the `u` flag, `i` folds ASCII letters only, as the Rust crate does.
      return /<\/(?:script|pre|textarea|style)>/i.test(line)
    case 2:
      return line.includes('-->')
    case 3:
      return line.includes('?>')
    case 4:
      return line.includes('>')
    case 5:
      return line.includes(']]>')
    default:
      return false
  }
}

// Link reference definitions -----------------------------------------------

/** Spaces and tabs, at most one line ending, then spaces and tabs. */
function spnl(s: string, at: number): number {
  let i = skipSpaceOrTab(s, at)
  if (s.charCodeAt(i) === NEWLINE) i = skipSpaceOrTab(s, i + 1)
  return i
}

/** The end of a link label at `s[at]` (`[` is there), or -1. */
function linkLabelEnd(s: string, at: number): number {
  let chars = 0
  let solid = false
  let i = at + 1
  while (i < s.length) {
    const code = s.charCodeAt(i)
    if (code === 93) return solid && chars <= 999 ? i + 1 : -1
    if (code === 91) return -1
    if (code === 92 && i + 1 < s.length) {
      solid = true
      chars += 2
      i += 2
      continue
    }
    if (code !== SPACE && code !== TAB && code !== NEWLINE) solid = true
    // A surrogate pair is one character.
    if (code < 0xdc00 || code > 0xdfff) chars++
    i++
  }
  return -1
}

/** The end of a link destination at `s[at]`, or -1. */
function linkDestinationEnd(s: string, at: number): number {
  if (s.charCodeAt(at) === 60) {
    let i = at + 1
    while (i < s.length) {
      const code = s.charCodeAt(i)
      if (code === 62) return i + 1
      if (code === NEWLINE || code === 60) return -1
      i += code === 92 && i + 1 < s.length && s.charCodeAt(i + 1) !== NEWLINE ? 2 : 1
    }
    return -1
  }
  let depth = 0
  let i = at
  while (i < s.length) {
    const code = s.charCodeAt(i)
    if (code === 92 && i + 1 < s.length && isAsciiPunctuation(s.charCodeAt(i + 1))) {
      i += 2
    } else if (code === 40) {
      depth++
      i++
    } else if (code === 41) {
      if (depth === 0) break
      depth--
      i++
    } else if (code <= 32 || code === 127) {
      break
    } else {
      i++
    }
  }
  return i === at || depth !== 0 ? -1 : i
}

/** The end of a link title at `s[at]`, or -1. */
function linkTitleEnd(s: string, at: number): number {
  const open = s.charCodeAt(at)
  const close = open === 40 ? 41 : open
  if (open !== 34 && open !== 39 && open !== 40) return -1
  let i = at + 1
  while (i < s.length) {
    const code = s.charCodeAt(i)
    if (code === close) return i + 1
    if (open === 40 && code === 40) return -1
    i += code === 92 && i + 1 < s.length ? 2 : 1
  }
  return -1
}

/** Spaces and tabs, then a line ending or the end: where the next line starts, or -1. */
function lineEnd(s: string, at: number): number {
  const i = skipSpaceOrTab(s, at)
  if (i >= s.length) return i
  return s.charCodeAt(i) === NEWLINE ? i + 1 : -1
}

/**
 * The end of a link reference definition at the start of `s[at..]`, a
 * paragraph's text with each line's leading spaces and tabs taken off and
 * `\n` after each line, past the line ending it ends with; or -1.
 */
export function linkReferenceDefinitionEnd(s: string, at: number): number {
  if (s.charCodeAt(at) !== 91) return -1
  const labelEnd = linkLabelEnd(s, at)
  if (labelEnd === -1 || s.charCodeAt(labelEnd) !== 58) return -1
  const destStart = spnl(s, labelEnd + 1)
  const destEnd = linkDestinationEnd(s, destStart)
  if (destEnd === -1) return -1
  const titleStart = spnl(s, destEnd)
  if (titleStart !== destEnd) {
    const titleEnd = linkTitleEnd(s, titleStart)
    if (titleEnd !== -1) {
      const end = lineEnd(s, titleEnd)
      if (end !== -1) return end
    }
  }
  return lineEnd(s, destEnd)
}

// GFM tables ----------------------------------------------------------------

/** The text of `s[at..]` with spaces and tabs off both ends, and the pipe that opens and closes a row. */
function rowBody(s: string, at: number): { start: number; end: number } {
  let start = skipSpaceOrTab(s, at)
  let end = s.length
  while (end > start && isSpaceOrTab(s.charCodeAt(end - 1))) end--
  if (start < end && s.charCodeAt(start) === 124) start++
  if (end > start && s.charCodeAt(end - 1) === 124 && s.charCodeAt(end - 2) !== 92) end--
  return { start, end }
}

/**
 * How many cells the row `s[at..]` has, as cmark-gfm counts them: past an
 * opening pipe and the spaces after it, each run of text and each pipe that
 * follows it is a cell, so a closing pipe adds none and a lone `|` has no
 * cells. A pipe right after a backslash is text.
 */
export function rowCells(s: string, at: number): number {
  const pipeEnd = (i: number) => {
    if (s.charCodeAt(i) !== 124) return i
    let j = i + 1
    while (j < s.length && isSpaceOrTab(s.charCodeAt(j))) j++
    return j
  }
  let cells = 0
  let i = pipeEnd(at)
  while (i < s.length) {
    let cellEnd = i
    while (cellEnd < s.length) {
      const code = s.charCodeAt(cellEnd)
      if (code === 124 && (cellEnd === 0 || s.charCodeAt(cellEnd - 1) !== 92)) break
      cellEnd++
    }
    const next = pipeEnd(cellEnd)
    if (cellEnd === i && next === cellEnd) break
    cells++
    i = next
  }
  return cells
}

/** How many cells the delimiter row `s[at..]` has (`:?-+:?` each), or 0 when it is not one. */
export function delimiterRowCells(s: string, at: number): number {
  const { start, end } = rowBody(s, at)
  if (start >= end) return 0
  const body = s.slice(start, end)
  let cells = 0
  let i = 0
  for (;;) {
    let j = skipSpaceOrTab(body, i)
    if (body.charCodeAt(j) === 58) j++
    const dashes = runOf(body, j, 45)
    if (dashes === 0) return 0
    j += dashes
    if (body.charCodeAt(j) === 58) j++
    j = skipSpaceOrTab(body, j)
    cells++
    if (j >= body.length) return cells
    if (body.charCodeAt(j) !== 124) return 0
    i = j + 1
  }
}
