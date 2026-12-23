/**
 * The text mechanics behind in-document find, split so the half that is only
 * string arithmetic can be tested without a DOM.
 *
 * `mdFoldForFind` and `mdFindMatchesIn` are the string half. The rest reads the
 * rendered document: one `TreeWalker` builds its searchable text plus the map
 * back to the text nodes it came from, and `mdFindRange` turns a match into a
 * range.
 *
 * ## Why ranges and never elements
 *
 * Reading-mode matches are painted with the CSS Custom Highlight API over
 * ranges, and the rendered DOM is never touched. That is not a style
 * preference. `@osdlc/markdown-render-vue` renders text nodes as plain
 * strings inside VNodes, so Vue owns them — splitting one to wrap a match in a
 * `<mark>` breaks its patching on the next render. Wrapping would also perturb
 * line wrapping, which moves every block's `getBoundingClientRect()`, which is
 * what a host's scroll memory anchors on.
 *
 * ## Why the fold is spelled out the long way
 *
 * Both engines have to agree on what matches, or "the same bar over all three
 * modes" is a lie the reader catches the first time a phrase they can see is
 * findable in source and not in the document. The editing modes go through
 * `@codemirror/search`'s `SearchCursor`, which folds the document one CODE
 * POINT at a time as `NFKD` then `toLowerCase`, and folds the query whole.
 * This does the same, in the same order, and snaps every match outward to
 * source code-point boundaries exactly as `SearchCursor` does — so `a b`
 * finds a non-breaking space, `file` finds an `ﬁ` ligature, and `A` finds a
 * full-width `Ａ`, in reading mode as well as in the editor.
 *
 * It follows that reading mode inherits the cursor's misses too: `istanbul`
 * does not find `İstanbul`, because `NFKD` leaves a combining dot behind in
 * one and not the other. That is a miss both engines make together, which is
 * the property being bought here.
 */

import { RENDER_CHROME_SELECTOR } from '@osdlc/markdown-render-vue'

/**
 * How many matches a query is allowed to have before the bar stops counting.
 *
 * Every match becomes a `StaticRange` handed to the highlight registry, and
 * the engine resolves each one against the document when it paints. An
 * unbounded count on a query like "e" is a standing cost for a number nobody
 * reads. Past the cap the bar says `2000+` and stops; the matches it did find
 * still cycle.
 *
 * @experimental
 */
export const MD_FIND_MAX_MATCHES = 2000

/**
 * One match, in ORIGINAL (unfolded) coordinates.
 *
 * @experimental
 */
export interface MdFindMatch {
  start: number
  length: number
}

/**
 * A haystack folded for matching, plus the way back to where it came from.
 *
 * `starts`/`ends` are `null` in the case that is essentially every document:
 * no code point changed length under the fold, so a folded offset IS an
 * original offset and there is nothing to remember. They appear only once a
 * real expansion happens, and then they carry, per folded UTF-16 unit, the
 * original bounds of the source code point that produced it.
 *
 * @experimental
 */
export interface MdFoldedText {
  folded: string
  starts: number[] | null
  ends: number[] | null
  /** Length of the original text, so a match at the very end can be closed. */
  sourceLength: number
}

/** `NFKD` then `toLowerCase`, in `SearchCursor`'s order. */
function fold(value: string): string {
  return value.normalize('NFKD').toLowerCase()
}

/**
 * Fold `text` once, keeping the offset map only if the fold ever drifts.
 *
 * The fast path is two whole-string operations instead of one per character,
 * and it is guarded rather than assumed. It is taken only when `NFKD` is a
 * no-op, lowercasing preserves length — so every unit stays at its own index —
 * and there is no capital sigma, which is the one character whose lowercase
 * depends on the characters around it (`Σ` is `ς` at the end of a word and `σ`
 * inside one). With those three true, whole-string folding and the per-code-
 * point folding below cannot disagree.
 *
 * @experimental
 */
export function mdFoldForFind(text: string): MdFoldedText {
  const normalized = text.normalize('NFKD')
  if (normalized === text && !text.includes('Σ')) {
    const lower = text.toLowerCase()
    if (lower.length === text.length) {
      return { folded: lower, starts: null, ends: null, sourceLength: text.length }
    }
  }

  // Past the fast path, the map is always built. Everything that gets here
  // has already failed one of its three guarantees, which is exactly the
  // condition under which a folded offset stops being an original one.
  const parts: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  let at = 0

  // `for…of` iterates CODE POINTS, which is the unit `SearchCursor` folds in.
  for (const character of text) {
    const size = character.length
    const folded = fold(character)
    for (let i = 0; i < folded.length; i += 1) {
      starts.push(at)
      ends.push(at + size)
    }
    parts.push(folded)
    at += size
  }

  return { folded: parts.join(''), starts, ends, sourceLength: text.length }
}

/**
 * Every non-overlapping match of `needle` in an already-folded haystack,
 * stopping at `limit`.
 *
 * Matches are found in FOLDED coordinates and reported in original ones; the
 * next search resumes after the source character a match ended in. A match
 * that begins or ends inside a character which expanded under the fold is
 * widened to that character's bounds — the same widening
 * `SearchCursor` performs, and the reason a `café` in the document highlights
 * whole when the query was `cafe`.
 *
 * @experimental
 */
export function mdFindMatchesIn(
  folded: MdFoldedText,
  needle: string,
  limit: number = MD_FIND_MAX_MATCHES,
): MdFindMatch[] {
  const matches: MdFindMatch[] = []
  if (!needle || limit <= 0) return matches
  const target = fold(needle)
  if (!target) return matches

  const haystack = folded.folded
  const { starts, ends } = folded
  let at = haystack.indexOf(target)
  while (at !== -1) {
    const to = at + target.length
    const start = starts ? starts[at]! : at
    const end = ends ? ends[to - 1]! : to
    matches.push({ start, length: end - start })
    if (matches.length >= limit) break
    // Resume after the source character the match ended in, as `SearchCursor`
    // does. Stepping by folded units alone would let the rest of a character
    // that expanded (`…` → `...`) match again and widen to the same range.
    let next = to
    if (starts) while (next < starts.length && starts[next]! < end) next += 1
    at = haystack.indexOf(target, next)
  }
  return matches
}

/**
 * Fold and match in one call — the whole matcher, for a caller with a string.
 *
 * @experimental
 */
export function mdFindMatches(
  haystack: string,
  needle: string,
  limit: number = MD_FIND_MAX_MATCHES,
): MdFindMatch[] {
  return mdFindMatchesIn(mdFoldForFind(haystack), needle, limit)
}

/**
 * What a walk of the rendered document must not read.
 *
 * The `markdown-*` half comes from the renderer itself
 * (`RENDER_CHROME_SELECTOR`), which is where it belongs: every one of those
 * classes is internal to that package, and a list maintained here would let a
 * rename there change find's behaviour with nothing failing anywhere. That
 * constant covers the fold toggles, the code-fence and table chrome, the
 * copy confirmations, the synthesized column names, the embed placeholders and
 * KaTeX's clipped MathML twin — and deliberately does NOT cover
 * `.markdown-table-sort`, which is a button wrapping a header cell's real text.
 *
 * `script` and `style` are added here rather than there because they are not
 * the renderer's chrome — they are elements no walker should ever read,
 * whatever put them in the document.
 */
const SKIP_SELECTOR = `${RENDER_CHROME_SELECTOR},script,style`

/**
 * Elements whose start breaks the text run.
 *
 * A boundary on ENTERING each of these is enough to keep a match from
 * straddling two blocks: `<p>…end.</p><p>Start…</p>` becomes `…end.\nStart…`,
 * so "end.start" matches nothing. An inline element inserts no boundary, which
 * is what lets `he<strong>ll</strong>o` still match "hello".
 */
const BLOCK_TAGS = new Set(
  (
    'ADDRESS ARTICLE ASIDE BLOCKQUOTE BR CANVAS DD DETAILS DIV DL DT FIELDSET FIGCAPTION ' +
    'FIGURE FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OBSIDIAN-EMBED OL P PRE ' +
    'SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL'
  ).split(' '),
)

/** The character standing in for a block break. A query can never contain it. */
const BOUNDARY = '\n'

/** One text node's slice of the concatenated text. */
interface FindSegment {
  node: Text
  start: number
  end: number
}

/**
 * The document's searchable text, folded once, plus the map back to its nodes.
 *
 * @experimental
 */
export interface MdFindText {
  text: string
  folded: MdFoldedText
  segments: FindSegment[]
}

/**
 * Concatenate the searchable text under `root`, remembering where each piece
 * came from, and fold it once for matching.
 *
 * `FILTER_REJECT` is the reason this is a `TreeWalker` and not a hand-rolled
 * recursion: rejecting an element prunes its whole subtree in one answer, so
 * the skip list costs one `matches()` per chrome element rather than a walk
 * through everything inside it.
 *
 * The fold happens here, not per keystroke — it is the one genuinely
 * O(document) step, and the query changes far more often than the document
 * does.
 *
 * @experimental
 */
export function mdCollectFindText(root: HTMLElement): MdFindText {
  const segments: FindSegment[] = []
  const parts: string[] = []
  let length = 0

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
      return (node as Element).matches(SKIP_SELECTOR)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
    },
  })

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (BLOCK_TAGS.has((node as Element).tagName)) {
        parts.push(BOUNDARY)
        length += BOUNDARY.length
      }
      continue
    }
    const value = node.nodeValue ?? ''
    if (!value) continue
    segments.push({ node: node as Text, start: length, end: length + value.length })
    parts.push(value)
    length += value.length
  }

  const text = parts.join('')
  return { text, folded: mdFoldForFind(text), segments }
}

/** The segment holding `offset`, or `-1`. */
function segmentAt(segments: FindSegment[], offset: number): number {
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const segment = segments[mid]!
    if (offset < segment.start) high = mid - 1
    else if (offset >= segment.end) low = mid + 1
    else return mid
  }
  return -1
}

/**
 * The range covering one match.
 *
 * A `StaticRange`, not a live `Range`, and the difference is the whole
 * performance story of this feature: a live `Range` is updated by the engine
 * on every DOM mutation, so two thousand of them held open across a document's
 * lifetime is a standing cost on every edit. A `StaticRange` is four fields.
 * The highlight registry takes either, and silently ignores a stale one — and
 * these are rebuilt from scratch on every signal that could stale them (a
 * re-render, a fold toggle, a document change) rather than relied on to
 * follow.
 *
 * A match can span several text nodes — `he<strong>ll</strong>o` is three —
 * but never a block boundary, because the boundary character is one a query
 * cannot contain. So the walk forward from the starting segment is short and
 * always lands inside a contiguous run.
 *
 * @experimental
 */
export function mdFindRange(source: MdFindText, match: MdFindMatch): StaticRange | null {
  const first = segmentAt(source.segments, match.start)
  if (first === -1) return null
  const end = match.start + match.length
  let last = first
  while (last < source.segments.length && source.segments[last]!.end < end) last += 1
  const startSegment = source.segments[first]!
  const endSegment = source.segments[last]
  if (!endSegment || end < endSegment.start) return null

  return new StaticRange({
    startContainer: startSegment.node,
    startOffset: match.start - startSegment.start,
    endContainer: endSegment.node,
    endOffset: end - endSegment.start,
  })
}

/**
 * Where a static range sits on screen right now, or `null` if it is no longer
 * in the document.
 *
 * The one live `Range` this feature makes, built on demand for the ACTIVE
 * match only and dropped again — measuring is the one thing a `StaticRange`
 * cannot do, and it is needed for exactly one range out of up to
 * {@link MD_FIND_MAX_MATCHES}.
 *
 * @experimental
 */
export function mdRangeRect(range: StaticRange): DOMRect | null {
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) return null
  const live = document.createRange()
  try {
    live.setStart(range.startContainer, range.startOffset)
    live.setEnd(range.endContainer, range.endOffset)
  } catch {
    // The node shrank under the offset between building the range and reading
    // it. Nothing to scroll to; the next rebuild will produce a valid one.
    return null
  }
  return live.getBoundingClientRect()
}
