/**
 * Obsidian dialect syntax as a Lezer markdown extension (the dialect
 * extends `@codemirror/lang-markdown`'s parser — it never re-parses the
 * document itself). Adds four inline constructs to the tree:
 *
 * - `Wikilink`  — `[[Target]]`, `[[Target|alias]]`, with `WikilinkMark`,
 *   `WikilinkTarget`, and `WikilinkAlias` children.
 * - `Embed`     — `![[Target]]`, same children plus the leading `!` mark.
 * - `HashTag`   — `#tag`, `#nested/tag`, by the `@osdlc/markdown-tags` rule
 *   for the configured dialect.
 * - `Highlight` — `==text==`, delimiter-paired like the built-in
 *   Strikethrough extension but with no rule about punctuation beside a
 *   delimiter, with `HighlightMark` children.
 *
 * Everything downstream (decorations, clicks, autocomplete guards) reads
 * these nodes from `syntaxTree(state)`.
 */

import type { InlineContext, InlineParser, MarkdownConfig } from '@lezer/markdown'
import { DEFAULT_TAG_DIALECT, type TagDialect, tagAt } from '@osdlc/markdown-tags'

const BANG = 33
const HASH = 35
const EQ = 61
const LBRACKET = 91
const RBRACKET = 93
const PIPE = 124
const NEWLINE = 10

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' }

function parseHighlight(cx: InlineContext, next: number, pos: number): number {
  if (next !== EQ || cx.char(pos + 1) !== EQ || cx.char(pos + 2) === EQ) return -1
  const before = pos > cx.offset ? cx.slice(pos - 1, pos) : ''
  const after = pos + 2 < cx.end ? cx.slice(pos + 2, pos + 3) : ''
  const spaceBefore = /\s/.test(before) || before === ''
  const spaceAfter = /\s/.test(after) || after === ''
  // Open when followed by content, close when preceded by content.
  return cx.addDelimiter(HighlightDelim, pos, pos + 2, !spaceAfter, !spaceBefore)
}

/**
 * Parse `[[target|alias]]` (and `![[…]]` when entered at the `!`). Scans the
 * inline character stream for the closing `]]`; bails on nesting, newlines,
 * or empty brackets, letting the built-in Link/Image parsers have the text.
 * `[[|alias]]` still gives a node, one with no `WikilinkTarget`.
 */
function parseWikilink(cx: InlineContext, next: number, pos: number): number {
  const embed = next === BANG
  if (embed && (cx.char(pos + 1) !== LBRACKET || cx.char(pos + 2) !== LBRACKET)) return -1
  if (!embed && (next !== LBRACKET || cx.char(pos + 1) !== LBRACKET)) return -1

  const open = embed ? pos + 1 : pos
  let pipe = -1
  let close = -1
  for (let i = open + 2; i < cx.end - 1; i++) {
    const ch = cx.char(i)
    if (ch === RBRACKET && cx.char(i + 1) === RBRACKET) {
      close = i
      break
    }
    if (ch === LBRACKET || ch === NEWLINE) return -1
    if (ch === PIPE && pipe < 0) pipe = i
  }
  if (close < 0 || close === open + 2) return -1

  const children = []
  if (embed) children.push(cx.elt('WikilinkMark', pos, pos + 1))
  children.push(cx.elt('WikilinkMark', open, open + 2))
  const targetEnd = pipe >= 0 ? pipe : close
  if (targetEnd > open + 2) children.push(cx.elt('WikilinkTarget', open + 2, targetEnd))
  if (pipe >= 0) {
    children.push(cx.elt('WikilinkMark', pipe, pipe + 1))
    if (close > pipe + 1) children.push(cx.elt('WikilinkAlias', pipe + 1, close))
  }
  children.push(cx.elt('WikilinkMark', close, close + 2))
  return cx.addElement(cx.elt(embed ? 'Embed' : 'Wikilink', pos, close + 2, children))
}

/**
 * Parse `#tag` with `tagAt` from `@osdlc/markdown-tags`, so live preview
 * and the reading view tag the same text. Lezer has already claimed code and
 * link destinations, so the rule alone is enough. The text handed to `tagAt`
 * starts up to two units before the `#`, so it can read the code point there.
 */
function tagParser(dialect: TagDialect): InlineParser['parse'] {
  return (cx: InlineContext, next: number, pos: number): number => {
    if (next !== HASH) return -1
    const from = Math.max(cx.offset, pos - 2)
    const tag = tagAt(cx.slice(from, cx.end), pos - from, dialect)
    if (tag === null) return -1
    return cx.addElement(cx.elt('HashTag', pos, pos + 1 + tag.length))
  }
}

const DOLLAR = 36
const SPACE = 32
const TAB = 9

function mathSpace(code: number): boolean {
  return code === SPACE || code === TAB || code === NEWLINE
}

/**
 * Parse `$…$` (InlineMath) and `$$…$$` (BlockMath) at a `$`.
 *
 * `$$…$$`: the closing `$$` may sit past newlines within the same inline
 * context (paragraph); the content must contain a non-whitespace character,
 * so `$$$$` and `$$ $$` stay plain text.
 *
 * `$…$`: the character after the opening `$` must be non-space, and only the
 * FIRST subsequent `$` is considered as the closer — if it is preceded by a
 * space the opener fails outright, no further scanning. That asymmetry is
 * what keeps prices plain: in `costs $5 and … costs $10`, the `$` before
 * `10` is space-preceded, so `$5` never opens math; in `like $7 …, while
 * $x + y$`, the `$7` opener sees the space-preceded `$x` dollar and fails,
 * leaving exactly `$x + y$` as math. No newline inside inline math.
 *
 * `\$` escaping: an opener `\$` is consumed by the built-in Escape parser
 * before this one ever sees the `$`, but a `\$` INSIDE a scan is treated as
 * a plain candidate closer — this parser is escape-unaware past the opener.
 */
function parseMath(cx: InlineContext, next: number, pos: number): number {
  if (next !== DOLLAR) return -1
  if (cx.char(pos + 1) === DOLLAR) {
    for (let i = pos + 2; i < cx.end - 1; i++) {
      if (cx.char(i) === DOLLAR && cx.char(i + 1) === DOLLAR) {
        if (!/\S/.test(cx.slice(pos + 2, i))) return -1
        return cx.addElement(
          cx.elt('BlockMath', pos, i + 2, [
            cx.elt('MathMark', pos, pos + 2),
            cx.elt('MathMark', i, i + 2),
          ]),
        )
      }
    }
    return -1
  }
  if (pos + 1 >= cx.end || mathSpace(cx.char(pos + 1))) return -1
  // Content starts at pos + 1 and is known non-space and non-`$`, so the
  // first candidate closer lives at pos + 2 or later and content is never empty.
  for (let i = pos + 2; i < cx.end; i++) {
    const ch = cx.char(i)
    if (ch === NEWLINE) return -1
    if (ch === DOLLAR) {
      if (mathSpace(cx.char(i - 1))) return -1
      return cx.addElement(
        cx.elt('InlineMath', pos, i + 1, [
          cx.elt('MathMark', pos, pos + 1),
          cx.elt('MathMark', i, i + 1),
        ]),
      )
    }
  }
  return -1
}

/**
 * `$…$` / `$$…$$` math as a Lezer extension: `InlineMath` and `BlockMath`
 * nodes with `MathMark` children over the delimiters. Contributed by the
 * math plugin's `syntax` field, not part of {@link markdownSyntax}.
 */
export const mathSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'InlineMath' }, { name: 'BlockMath' }, { name: 'MathMark' }],
  parseInline: [
    // Before Emphasis so a math span is claimed as one element and the
    // `_`/`*` inside it never register as emphasis delimiters.
    { name: 'Math', parse: parseMath, before: 'Emphasis' },
  ],
}

const syntaxByDialect = new Map<TagDialect, MarkdownConfig>()

/**
 * The Obsidian inline dialect with tags read in `dialect`, ready for
 * `markdown({ extensions: [...] })`. One config per dialect, built once.
 *
 * @experimental
 */
export function markdownSyntaxFor(dialect: TagDialect): MarkdownConfig {
  let config = syntaxByDialect.get(dialect)
  if (config === undefined) {
    config = buildSyntax(dialect)
    syntaxByDialect.set(dialect, config)
  }
  return config
}

function buildSyntax(dialect: TagDialect): MarkdownConfig {
  return {
    defineNodes: [
      { name: 'Wikilink' },
      { name: 'Embed' },
      { name: 'WikilinkMark' },
      { name: 'WikilinkTarget' },
      { name: 'WikilinkAlias' },
      { name: 'HashTag' },
      { name: 'Highlight' },
      { name: 'HighlightMark' },
    ],
    parseInline: [
      // Before Link so `[[` never becomes a link-start delimiter, and before
      // Image (which sits after Link) so `![[` never becomes an image.
      { name: 'Wikilink', parse: parseWikilink, before: 'Link' },
      { name: 'HashTag', parse: tagParser(dialect) },
      { name: 'Highlight', parse: parseHighlight, before: 'Emphasis' },
    ],
  }
}

/**
 * The Obsidian inline dialect with the default tag dialect, `obsidian`.
 *
 * @experimental
 */
export const markdownSyntax: MarkdownConfig = markdownSyntaxFor(DEFAULT_TAG_DIALECT)
