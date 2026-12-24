/**
 * The source ranges around keys, items and values, found from the event
 * stream ({@link Ev}). A port of the span half of the Rust crate's
 * `parse.rs`: the splice needs the bytes one value occupies, so it can replace
 * exactly those and keep every other byte.
 *
 * Offsets are UTF-16 indices into the text the events were read from.
 */
import type { Ev } from './read.ts'
import { readDocument } from './read.ts'
import { rangeIsStringKey } from './resolve.ts'
import { lineStart, trim, trimEnd, trimEndChars, trimStart } from './text.ts'
import type { YamlValue } from './value.ts'

/** A half-open range `[start, end)`. */
export interface Range {
  readonly start: number
  readonly end: number
}

/** A key and the ranges around its value. */
export interface KeySpan {
  /** The key's text: quotes removed, escapes resolved. */
  readonly key: string
  /** The key token. */
  readonly keyRange: Range
  /**
   * Just past the `:` that assigns the key. The splice replaces from here,
   * not from the value's start: the whitespace between is part of the layout,
   * since a scalar wants `key: v` and a block collection `key:\n  - v`.
   */
  readonly assignEnd: number
  /** The value alone, without a trailing comment or line break. Empty for `key:`. */
  readonly valueRange: Range
}

/** A document read, with the spans of its top-level keys. */
export interface Parsed {
  /** The value. An empty or comments-only document is `null`. */
  readonly root: YamlValue
  readonly events: readonly Ev[]
  /** One per top-level key, in source order. Empty when the root is not a mapping. */
  readonly topLevel: readonly KeySpan[]
}

/** Reads `src` and finds its top-level spans. Throws a `YamlLoadError`. */
export function parseWithSpans(src: string): Parsed {
  const { value, events } = readDocument(src)
  const root = events.findIndex((e) => e.kind === 'mapStart')
  const topLevel =
    value instanceof Map && root >= 0
      ? mapEntries(events, src, root, src.length).map((e) => e.span)
      : []
  return { root: value, events, topLevel }
}

/** Whether a key span addresses a string key (`1:` and `true:` do not). */
export const isStringKey = (src: string, span: KeySpan): boolean =>
  rangeIsStringKey(src, span.keyRange.start, span.keyRange.end)

/** The index just past the node that starts at event `i`. */
export function skipNode(events: readonly Ev[], i: number): number {
  const ev = events[i] as Ev
  if (ev.kind === 'seqStart') {
    let j = i + 1
    while (j < events.length && events[j]?.kind !== 'seqEnd') j = skipNode(events, j)
    return j + 1
  }
  if (ev.kind === 'mapStart') {
    let j = i + 1
    while (j < events.length && events[j]?.kind !== 'mapEnd') {
      const afterKey = skipNode(events, j)
      if (afterKey >= events.length || events[afterKey]?.kind === 'mapEnd') {
        j = afterKey
        break
      }
      j = skipNode(events, afterKey)
    }
    return j + 1
  }
  return i + 1
}

/** A scalar-keyed entry of a mapping: its spans, and the event that starts its value. */
export interface MapEntry {
  readonly span: KeySpan
  readonly valueIdx: number
}

const isLeaf = (e: Ev): boolean => e.kind === 'scalar' || e.kind === 'alias'

/** The largest of `xs`, or `fallback` for none. A loop, not `Math.max(...xs)`,
 * which overflows the stack on a collection of about 100,000 items. */
function maxOf(xs: number[], fallback: number): number {
  if (xs.length === 0) return fallback
  let max = xs[0]!
  for (const x of xs) if (x > max) max = x
  return max
}

/**
 * The entries of the mapping that starts at event `mapIdx`, in source order.
 * `hardStop` is where the last entry's value must end by: the start of the
 * mapping's next sibling, or the end of the source. An entry whose key is not
 * a scalar is left out.
 */
export function mapEntries(
  events: readonly Ev[],
  src: string,
  mapIdx: number,
  hardStop: number,
): MapEntry[] {
  interface Raw {
    key: string
    keyRange: Range
    valueIdx: number
    valueStart: number
    /** The end of the last scalar or alias in the value: nothing before it is a comment. */
    valueScalarEnd: number
    /** The end of the furthest event in the value, which may run into the next key. */
    valueEventEnd: number
  }
  const raws: Raw[] = []
  let i = mapIdx + 1
  while (i < events.length && events[i]?.kind !== 'mapEnd') {
    const keyEv = events[i] as Ev
    if (keyEv.kind !== 'scalar') {
      // A complex key: skip it and its value. Splicing one is out of scope.
      i = skipNode(events, skipNode(events, i))
      continue
    }
    const keyRange = { start: keyEv.start, end: keyEv.end }
    const valueIdx = i + 1
    if (valueIdx >= events.length) break
    const valueStart = (events[valueIdx] as Ev).start
    const after = skipNode(events, valueIdx)
    const subtree = events.slice(valueIdx, after)
    const valueScalarEnd = maxOf(
      subtree.filter(isLeaf).map((e) => scalarEnd(src, e)),
      valueStart,
    )
    const valueEventEnd = maxOf(
      subtree.map((e) => e.end),
      valueStart,
    )
    raws.push({ key: keyEv.text, keyRange, valueIdx, valueStart, valueScalarEnd, valueEventEnd })
    i = after
  }
  return raws.map((raw, idx) => {
    const next = raws[idx + 1]
    const stop = next === undefined ? Math.min(hardStop, src.length) : next.keyRange.start
    const end = trimValueEnd(src, stop, raw.valueScalarEnd, raw.valueEventEnd)
    return {
      span: {
        key: raw.key,
        keyRange: raw.keyRange,
        assignEnd: assignEnd(src, raw.keyRange.end, raw.valueStart),
        valueRange: { start: raw.valueStart, end: Math.max(end, raw.valueStart) },
      },
      valueIdx: raw.valueIdx,
    }
  })
}

/** One item of a block sequence. */
export interface ItemSpan {
  /** The offset of the `-` that starts the item. */
  readonly dash: number
  /** The event that starts the item's value. */
  readonly valueIdx: number
  /** The value, without a trailing comment or line break. */
  readonly valueRange: Range
}

/**
 * The items of the block sequence that starts at event `seqIdx`, bounded like
 * {@link mapEntries}. `undefined` for a shape whose spans are not known: an
 * item with no value, or one whose `-` is not found.
 */
export function seqItems(
  events: readonly Ev[],
  src: string,
  seqIdx: number,
  hardStop: number,
): ItemSpan[] | undefined {
  interface Raw {
    dash: number
    valueIdx: number
    start: number
    scalarEnd: number
    eventEnd: number
  }
  const raws: Raw[] = []
  let i = seqIdx + 1
  while (i < events.length && events[i]?.kind !== 'seqEnd') {
    const ev = events[i] as Ev
    const start = ev.start
    if (ev.kind === 'scalar' && ev.start === ev.end) return undefined
    const dash = dashBefore(src, start)
    if (dash === undefined) return undefined
    const after = skipNode(events, i)
    const subtree = events.slice(i, after)
    raws.push({
      dash,
      valueIdx: i,
      start,
      scalarEnd: maxOf(
        subtree.filter(isLeaf).map((e) => scalarEnd(src, e)),
        start,
      ),
      eventEnd: maxOf(
        subtree.map((e) => e.end),
        start,
      ),
    })
    i = after
  }
  const stop = Math.min(hardStop, src.length)
  return raws.map((r, n) => {
    const limit = raws[n + 1]?.dash ?? stop
    const end = trimValueEnd(src, limit, r.scalarEnd, r.eventEnd)
    return {
      dash: r.dash,
      valueIdx: r.valueIdx,
      valueRange: { start: r.start, end: Math.max(end, r.start) },
    }
  })
}

/** One element of a flow collection: an item of `[a, b]`, or a pair of `{a: 1}`. */
export interface FlowElem {
  /** The key and its range, in a mapping. */
  readonly key: { readonly text: string; readonly range: Range } | undefined
  /** The event that starts the value. */
  readonly valueIdx: number
  /**
   * The value: the scalar, or the collection with its brackets. Empty, at the
   * end of the key, for a key with no `:` (`{a, b: 1}`).
   */
  readonly valueRange: Range
}

/** Whether an element is a key with no `:` and no value. */
export const isBareKey = (e: FlowElem): boolean =>
  e.key !== undefined &&
  e.valueRange.start === e.key.range.end &&
  e.valueRange.end === e.key.range.end

/**
 * The elements of the flow collection that starts at event `openIdx`.
 * `undefined` for a shape whose spans are not known: a key that is not a
 * scalar, a pair written inside a flow sequence, or a `:` with no value after
 * it (`{a: , b: 1}`).
 */
export function flowElems(
  events: readonly Ev[],
  src: string,
  openIdx: number,
  isMap: boolean,
): FlowElem[] | undefined {
  const endKind = isMap ? 'mapEnd' : 'seqEnd'
  const out: FlowElem[] = []
  let i = openIdx + 1
  while (i < events.length && events[i]?.kind !== endKind) {
    let key: FlowElem['key']
    if (isMap) {
      const ev = events[i] as Ev
      if (ev.kind !== 'scalar') return undefined
      key = { text: ev.text, range: { start: ev.start, end: scalarEnd(src, ev) } }
      i += 1
    }
    const valueIdx = i
    const first = events[valueIdx]
    if (first === undefined) return undefined
    const after = skipNode(events, valueIdx)
    const start = first.start
    const empty = first.kind === 'scalar' && first.start === first.end
    // A key with no `:`: its empty value sits right after it.
    if (empty && start === key?.range.end && src[start] !== ':') {
      out.push({ key, valueIdx, valueRange: { start, end: start } })
      i = after
      continue
    }
    const nestedPair = !isMap && first.kind === 'mapStart' && src[start] !== '{'
    if (empty || nestedPair) return undefined
    const end = maxOf(
      events.slice(valueIdx, after).map((e) => (isLeaf(e) ? scalarEnd(src, e) : e.end)),
      start,
    )
    out.push({ key, valueIdx, valueRange: { start, end } })
    i = after
  }
  return out
}

/**
 * Whether the text between two scalars of a flow collection holds a comment: a
 * `#` after a blank, a line break or an indicator, the `:` included, as in the
 * crate. Any other `#` in an anchor or a tag (`&a#b`) is part of its name.
 */
export const hasComment = (between: string): boolean => /(?:^|[ \t\r\n,:[\]{}])#/.test(between)

/** Whether a comment sits inside an element's value: a `#` outside its scalars. */
export function flowValueHasComment(events: readonly Ev[], src: string, elem: FlowElem): boolean {
  const hasHash = (from: number, to: number): boolean => hasComment(src.slice(from, to))
  let pos = elem.valueRange.start
  for (const ev of events.slice(elem.valueIdx, skipNode(events, elem.valueIdx))) {
    if (!isLeaf(ev)) continue
    if (hasHash(pos, ev.start)) return true
    pos = Math.max(pos, scalarEnd(src, ev))
  }
  return hasHash(pos, elem.valueRange.end)
}

/**
 * The offset of the `-` that starts the sequence item whose value starts at
 * `start`. The value may be on a later line, after comment lines, an anchor or
 * a tag.
 */
function dashBefore(src: string, start: number): number | undefined {
  let ls = lineStart(src, start)
  let line = src.slice(ls, start)
  let earlier = false
  while (trim(line) === '' || (earlier && trimStart(line).startsWith('#'))) {
    if (ls === 0) return undefined
    const end = ls - 1
    ls = lineStart(src, end)
    line = trimEndChars(src.slice(ls, end), '\r')
    earlier = true
  }
  const comment = line.search(/[ \t]#/)
  if (comment >= 0) line = line.slice(0, comment)
  let head = trimEnd(line)
  // An anchor and a tag sit between the `-` and the value.
  for (;;) {
    const cut = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\t'))
    if (cut < 0) break
    const token = head.slice(cut + 1)
    if (!(token.startsWith('&') || token.startsWith('!'))) break
    head = trimEnd(head.slice(0, cut))
  }
  const before = head.slice(0, -1)
  const ok = (head.endsWith('-') && (before.endsWith(' ') || before.endsWith('\t'))) || head === '-'
  return ok ? ls + head.length - 1 : undefined
}

/**
 * The offset just past a scalar or alias event's source. The parser's span
 * end is corrected for two styles: a quoted scalar's runs on over the comment
 * after it, and a block scalar's over the line breaks and blank lines after
 * it. A block scalar with no content ends with its header (`|`, `>-`, `|2+`),
 * so a comment after the header is not part of it.
 */
export function scalarEnd(src: string, ev: Ev): number {
  if (ev.style === 'single' || ev.style === 'double') {
    const end = closingQuoteEnd(src, ev.start, ev.style === 'single' ? "'" : '"')
    return end !== undefined && end <= ev.end ? end : ev.end
  }
  if (ev.style === 'literal' || ev.style === 'folded') {
    if (/(?:^|\n)[ \t]+\n*$/.test(ev.text)) return spacesEnd(src, ev.start, ev.end)
    const end = blockScalarEnd(src, ev.start, ev.end)
    return src.slice(ev.start, end).includes('\n') ? end : ev.start + blockHeader(src, ev).length
  }
  return ev.end
}

/** The header token a block scalar's source starts with: `|` or `>` and its indicators. */
export const blockHeader = (src: string, ev: Ev): string =>
  /^[|>][-+0-9]*/.exec(src.slice(ev.start, ev.end))?.[0] ?? ''

/**
 * The end of the last line of a block scalar whose text ends in a line of
 * spaces alone. Such a line is content, though it looks blank in the source.
 * `end` can be part-way into the next key's line.
 */
function spacesEnd(src: string, start: number, end: number): number {
  let at = end < src.length ? Math.max(src.lastIndexOf('\n', end - 1) + 1, start) : end
  while (at > start && '\r\n'.includes(src[at - 1] as string)) at--
  return at
}

/**
 * `end` moved back over trailing line breaks and blank lines, never before
 * `start`. Spaces at the end of the last content line are content. The span
 * can end part-way into the next line, so blanks that run back to a line
 * break are stepped over first.
 */
function blockScalarEnd(s: string, start: number, endIn: number): number {
  let end = Math.min(endIn, s.length)
  for (;;) {
    let ws = end
    while (ws > start && (s[ws - 1] === ' ' || s[ws - 1] === '\t')) ws--
    if (ws < end && ws > start && s[ws - 1] === '\n') end = ws
    let e = end
    if (e > start && s[e - 1] === '\n') e--
    if (e > start && s[e - 1] === '\r') e--
    if (e === end) return end
    // `e` is the end of a line: go on only if that line is blank.
    const nl = e > start ? s.lastIndexOf('\n', e - 1) : -1
    const lineStart = nl >= start ? nl + 1 : start
    if (/^[ \t]*$/.test(s.slice(lineStart, e)) && lineStart > start) end = lineStart
    else return e
  }
}

/** Just past the quote that closes the quoted scalar opening at or after `from`. */
function closingQuoteEnd(s: string, from: number, quote: string): number | undefined {
  const open = s.indexOf(quote, from)
  if (open < 0) return undefined
  let i = open + 1
  while (i < s.length) {
    const c = s[i]
    if (quote === '"' && c === '\\') {
      i += 2
      continue
    }
    if (c === quote) {
      if (quote === "'" && s[i + 1] === "'") {
        i += 2
        continue
      }
      return i + 1
    }
    i += 1
  }
  return undefined
}

/** Just past the `:` between a key and its value. */
function assignEnd(src: string, keyEnd: number, valueStart: number): number {
  const limit = Math.min(Math.max(valueStart, keyEnd), src.length)
  const near = src.slice(Math.min(keyEnd, limit), limit).indexOf(':')
  if (near >= 0) return keyEnd + near + 1
  // A quoted or unusual key can put the colon past `valueStart`.
  const far = src.slice(keyEnd).indexOf(':')
  return far >= 0 ? keyEnd + far + 1 : keyEnd
}

/**
 * `end` pulled back off trailing whitespace and comments. `floor`, the end of
 * the last scalar in the value, keeps a `#` that is content from being taken
 * for a comment.
 */
function trimValueEnd(src: string, hardStopIn: number, floorIn: number, eventEnd: number): number {
  const hardStop = Math.min(hardStopIn, src.length)
  const floor = Math.min(floorIn, hardStop)
  let end = Math.min(Math.max(eventEnd, floor), hardStop)
  for (;;) {
    while (end > floor && ' \t\r\n'.includes(src[end - 1] as string)) end--
    const lineStart = Math.max(end === 0 ? 0 : src.lastIndexOf('\n', end - 1) + 1, floor)
    const rel = src.slice(lineStart, end).indexOf('#')
    if (rel < 0) break
    const hash = lineStart + rel
    const prev = src[hash - 1]
    const precededBySpace = hash === lineStart || prev === ' ' || prev === '\t' || prev === '\n'
    if (hash < floor || !precededBySpace) break
    end = hash
  }
  return end
}
