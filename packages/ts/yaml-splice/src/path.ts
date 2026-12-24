/**
 * Path edits: `SetPath`, `RemovePath` and `RenamePath`. A port of the Rust
 * crate's `path.rs`.
 *
 * A path edit walks down from the root one segment at a time, reading the
 * spans of each collection on the way, and rewrites only the addressed node's
 * bytes. An edit is a list of replacements. Before the result is returned it
 * is read again and compared with the document as the same edit applied in
 * memory, so a wrong span is a refusal, never damaged output.
 */
import { EditError } from './errors.ts'
import {
  type Options,
  type Segment,
  asRead,
  byteSpan,
  invalid,
  invalidFrom,
  keyEq,
  set,
} from './edit.ts'
import { walkFlow } from './flow.ts'
import type { Ev } from './read.ts'
import { keyToken, renderValue } from './render.ts'
import {
  type ItemSpan,
  type KeySpan,
  type MapEntry,
  type Parsed,
  type Range,
  blockHeader,
  isStringKey,
  mapEntries,
  parseWithSpans,
  seqItems,
  skipNode,
} from './spans.ts'
import { type Splice, applyEol, itemEdit, valueAssignment, valueEdit } from './splice.ts'
import { byteLen, lineStart, trim, trimEnd, trimEndChars, trimStart } from './text.ts'
import { type YamlValue, isCollection, isEmptyCollection, sameValue, valueEq } from './value.ts'

/** What a path edit does at its last segment. */
export type Op =
  | { readonly kind: 'set'; readonly value: YamlValue }
  | { readonly kind: 'remove' }
  | { readonly kind: 'rename'; readonly to: string }

/** Replacements, in ascending order, that do not overlap. */
export type Edits = Splice[]

export interface Cx {
  readonly src: string
  readonly events: readonly Ev[]
  readonly path: readonly Segment[]
  readonly op: Op
  readonly opts: Options
  readonly eol: string
  readonly bomLen: number
}

/** What encloses a collection: an entry's value, or an item (by its `-`). */
type Parent = { readonly entry: KeySpan } | { readonly dash: number }

/** Where an emptied collection's `{}` or `[]` is written. */
const parentAfter = (p: Parent): number => ('entry' in p ? p.entry.assignEnd : p.dash + 1)

/** The offset of the key or `-` the collection hangs from. */
const parentAt = (p: Parent): number => ('entry' in p ? p.entry.keyRange.start : p.dash)

/** A place that holds a value. */
type Slot = { readonly entry: KeySpan } | { readonly item: ItemSpan }

const slotParent = (s: Slot): Parent => ('entry' in s ? { entry: s.entry } : { dash: s.item.dash })
const slotValueStart = (s: Slot): number =>
  'entry' in s ? s.entry.valueRange.start : s.item.valueRange.start

/** Applies one path edit to `current`: the new text and whether it changed. */
export function apply(
  current: string,
  parsed: Parsed,
  path: readonly Segment[],
  op: Op,
  opts: Options,
  eol: string,
  bomLen: number,
): [string, boolean] {
  const cx: Cx = { src: current, events: parsed.events, path, op, opts, eol, bomLen }
  if (path.length === 0) throw unsupported(cx, 'the path is empty')
  const first = path[0]
  if (typeof first !== 'string') throw mismatch(cx, 0, 'a mapping')

  // An absent first key is the top level's own append.
  const hits = parsed.topLevel.filter((k) => isStringKey(current, k) && keyEq(k.key, first, opts))
  const root = cx.events.findIndex((e) => e.kind === 'mapStart')
  let edits: Edits
  if (hits.length === 0) {
    if (op.kind !== 'set') throw notFound(cx, 0)
    const nested = nest(cx, 1, op.value)
    const [next, changed] = set(current, parsed, first, nested, opts, eol, bomLen)
    return finish(cx, parsed, next, changed)
  } else if (root >= 0) {
    if (current[(cx.events[root] as Ev).start] === '{') {
      throw unsupported(cx, 'a flow mapping as the document root is not edited')
    }
    if (!(parsed.root instanceof Map)) throw mismatch(cx, 0, 'a scalar')
    edits = walkMap(cx, root, current.length, undefined, parsed.root, 0)
  } else {
    throw notFound(cx, 0)
  }
  if (edits.length === 0) return [current, false]
  return finish(cx, parsed, spliceAll(current, edits), true)
}

/** Refuses a result that does not read as the edit asked for. */
function finish(cx: Cx, parsed: Parsed, next: string, changed: boolean): [string, boolean] {
  if (!changed) return [next, false]
  const want = applyModel(parsed.root, cx.path, cx.op, cx.opts)
  if (want === MODEL_FAIL) throw invalid('the edit cannot be applied in memory')
  let after: YamlValue
  try {
    after = parseWithSpans(asRead(next, cx.bomLen)).root
  } catch (err) {
    throw invalidFrom(err)
  }
  if (!valueEq(after, want, true))
    throw invalid('the edited document would not read back as the edit asked')
  return [next, true]
}

function spliceAll(src: string, edits: Edits): string {
  let out = src
  for (let i = edits.length - 1; i >= 0; i--) {
    const { range, text } = edits[i] as Splice
    out = out.slice(0, range.start) + text + out.slice(range.end)
  }
  return out
}

// --- errors -------------------------------------------------------------------------

/** A path as text, for messages: `a.b[0]`. */
export function pathText(path: readonly Segment[]): string {
  let out = ''
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`
    else out += out === '' ? seg : `.${seg}`
  }
  return out
}

export function notFound(cx: Cx, segment: number): EditError {
  return new EditError(
    'PathNotFound',
    `path ${pathText(cx.path)} not found: nothing at segment ${segment}`,
  )
}

export function mismatch(cx: Cx, segment: number, found: string): EditError {
  return new EditError(
    'PathTypeMismatch',
    `path ${pathText(cx.path)} does not fit the document: segment ${segment} steps into ${found}`,
  )
}

export function unsupported(cx: Cx, message: string): EditError {
  return new EditError('UnsupportedPath', `path ${pathText(cx.path)} is not supported: ${message}`)
}

export function ambiguousAt(cx: Cx, key: string, range: Range): EditError {
  return new EditError(
    'AmbiguousKey',
    `key ${JSON.stringify(key)} is ambiguous: it resolves to more than one existing key`,
    byteSpan(cx.src, range, cx.bomLen),
  )
}

export function conflictAt(cx: Cx, key: string, range: Range): EditError {
  return new EditError(
    'KeyConflict',
    `rename destination key ${JSON.stringify(key)} already exists`,
    byteSpan(cx.src, range, cx.bomLen),
  )
}

export const missingKey = (key: string): EditError =>
  new EditError('MissingKey', `key ${JSON.stringify(key)} is not present`)

/** Why an absent key of a mapping with a `<<` is not taken as absent. */
export const MERGED = 'the mapping merges keys (`<<`) that may hold it'

// --- the walk -----------------------------------------------------------------------

/** The segment at `depth` names a key of the block mapping that starts at event `mapIdx`. */
function walkMap(
  cx: Cx,
  mapIdx: number,
  hardStop: number,
  parent: Parent | undefined,
  m: Map<string, YamlValue>,
  depth: number,
): Edits {
  const key = cx.path[depth]
  if (typeof key !== 'string') throw mismatch(cx, depth, 'a mapping')
  if (key === '<<') throw unsupported(cx, 'a merge key (`<<`) is not edited')
  const entries = mapEntries(cx.events, cx.src, mapIdx, hardStop)
  const hits = entries.flatMap((e, i) =>
    isStringKey(cx.src, e.span) && keyEq(e.span.key, key, cx.opts) ? [i] : [],
  )
  const [i] = hits
  if (hits.length > 1) throw ambiguousAt(cx, key, (entries[i as number] as MapEntry).span.keyRange)
  const last = depth + 1 === cx.path.length
  if (i === undefined) return absent(cx, entries, key, parent, depth, last)
  if (last) return leaf(cx, entries, i, parent, m)
  const entry = entries[i] as MapEntry
  const childStop = entries[i + 1]?.span.keyRange.start ?? hardStop
  const child = m.get(entry.span.key) ?? null
  return stepInto(cx, { entry: entry.span }, entry.valueIdx, childStop, child, depth)
}

/** The key is not in the mapping. */
function absent(
  cx: Cx,
  entries: MapEntry[],
  key: string,
  parent: Parent | undefined,
  depth: number,
  last: boolean,
): Edits {
  if (cx.op.kind !== 'set' && entries.some((e) => e.span.key === '<<')) {
    throw unsupported(cx, MERGED)
  }
  switch (cx.op.kind) {
    case 'set':
      return appendEntryLine(cx, entries, key, nest(cx, depth + 1, cx.op.value), parent)
    case 'remove':
      if (last) return []
      break
    case 'rename':
      if (last) throw missingKey(key)
      break
  }
  throw notFound(cx, depth)
}

/** The slot is there and more segments follow: step into its value. */
function stepInto(
  cx: Cx,
  slot: Slot,
  valueIdx: number,
  childStop: number,
  child: YamlValue,
  depth: number,
): Edits {
  if (cx.events[valueIdx]?.kind === 'alias') throw unsupported(cx, 'the path goes through an alias')
  const next = depth + 1
  if (child === null || isEmptyCollection(child)) return vivify(cx, slot, depth)
  if (child instanceof Map) {
    if (cx.src[slotValueStart(slot)] === '{') return walkFlow(cx, valueIdx, child, next)
    return walkMap(cx, valueIdx, childStop, slotParent(slot), child, next)
  }
  if (Array.isArray(child)) {
    if (typeof cx.path[next] === 'string') throw mismatch(cx, next, 'a sequence')
    if (cx.src[slotValueStart(slot)] === '[') return walkFlow(cx, valueIdx, child, next)
    return walkSeq(cx, valueIdx, childStop, slotParent(slot), child, next)
  }
  throw mismatch(cx, next, 'a scalar')
}

/**
 * An empty parent on the way (`a:`, `a: ~`, `a: {}`, `a: []`): a `set` writes
 * the collection the rest of the path needs in its place.
 */
function vivify(cx: Cx, slot: Slot, depth: number): Edits {
  const next = depth + 1
  const lastNext = next + 1 === cx.path.length
  switch (cx.op.kind) {
    case 'set':
      return [replaceSlot(cx, slot, nest(cx, next, cx.op.value))]
    case 'remove':
      if (lastNext) return []
      break
    case 'rename':
      if (lastNext) {
        const seg = cx.path[next]
        if (typeof seg === 'string') throw missingKey(seg)
        throw mismatch(cx, next, 'a mapping')
      }
      break
  }
  throw notFound(cx, next)
}

/** The segment at `depth` names an item of the block sequence that starts at event `seqIdx`. */
function walkSeq(
  cx: Cx,
  seqIdx: number,
  hardStop: number,
  parent: Parent,
  vals: YamlValue[],
  depth: number,
): Edits {
  const i = cx.path[depth]
  if (typeof i !== 'number') throw mismatch(cx, depth, 'a sequence')
  const items = seqItems(cx.events, cx.src, seqIdx, hardStop)
  if (items === undefined) {
    throw unsupported(
      cx,
      'a sequence with an item that is empty, or whose `-` is not found, is not edited',
    )
  }
  const last = depth + 1 === cx.path.length
  const item = items[i]
  if (item !== undefined) {
    if (!last) {
      const stop = items[i + 1]?.dash ?? hardStop
      return stepInto(cx, { item }, item.valueIdx, stop, vals[i] ?? null, depth)
    }
    switch (cx.op.kind) {
      case 'set': {
        const existing = vals[i]
        if (existing !== undefined && sameValue(existing, cx.op.value)) return []
        return [replaceItem(cx, item, cx.op.value)]
      }
      case 'remove':
        return removeItem(cx, items, i, parent)
      case 'rename':
        throw mismatch(cx, depth, 'a sequence')
    }
  }
  switch (cx.op.kind) {
    case 'set':
      // One past the end appends; anything further is a gap.
      if (i === items.length) return appendItem(cx, items, nest(cx, depth + 1, cx.op.value), parent)
      break
    case 'remove':
      if (last) return []
      break
    case 'rename':
      if (last) throw mismatch(cx, depth, 'a sequence')
      break
  }
  throw notFound(cx, depth)
}

/** The last segment names an existing key. */
function leaf(
  cx: Cx,
  entries: MapEntry[],
  i: number,
  parent: Parent | undefined,
  m: Map<string, YamlValue>,
): Edits {
  const span = (entries[i] as MapEntry).span
  switch (cx.op.kind) {
    case 'set': {
      const existing = m.get(span.key)
      if (existing !== undefined && sameValue(existing, cx.op.value)) return []
      return [replaceValue(cx, span, cx.op.value)]
    }
    case 'remove':
      return remove(cx, entries, i, parent, m)
    case 'rename': {
      const to = cx.op.to
      const c = entries.find(
        (e, j) => j !== i && isStringKey(cx.src, e.span) && keyEq(e.span.key, to, cx.opts),
      )
      if (c !== undefined) throw conflictAt(cx, to, c.span.keyRange)
      const text = keyToken(to)
      if (cx.src.slice(span.keyRange.start, span.keyRange.end) === text) return []
      return [{ range: span.keyRange, text }]
    }
  }
}

// --- writing ------------------------------------------------------------------------

/**
 * The column of `pos` as spaces: a key's own column, which differs from its
 * line's indent for the first key of a `- key:` item. Counted in characters,
 * as YAML counts indentation: a non-ASCII anchor name can come before the key.
 */
function column(src: string, pos: number): string {
  return ' '.repeat(colAt(src, pos))
}

const colAt = (src: string, pos: number): number =>
  Array.from(src.slice(lineStart(src, pos), pos)).length

/** Just past the line break that ends the line holding `pos`, or the end. */
function lineEndAfter(src: string, pos: number): number {
  const nl = src.indexOf('\n', pos)
  return nl < 0 ? src.length : nl + 1
}

function replaceValue(cx: Cx, span: KeySpan, value: YamlValue): Splice {
  return valueEdit(
    cx.src,
    span,
    valueAssignment(value, column(cx.src, span.keyRange.start), cx.eol),
  )
}

function replaceSlot(cx: Cx, slot: Slot, value: YamlValue): Splice {
  return 'entry' in slot ? replaceValue(cx, slot.entry, value) : replaceItem(cx, slot.item, value)
}

/** An item's value whose first line starts at column `col`: later lines sit under the first. */
function itemText(cx: Cx, col: number, value: YamlValue): string {
  let rendered = renderValue(value)
  if (rendered.endsWith('\n')) rendered = rendered.slice(0, -1)
  const pad = ' '.repeat(col)
  const out = rendered
    .split('\n')
    .map((line, n) => (n > 0 && line !== '' ? pad + line : line))
    .join('\n')
  return applyEol(out, cx.eol)
}

function replaceItem(cx: Cx, item: ItemSpan, value: YamlValue): Splice {
  let start = item.valueRange.start
  // An anchor or a tag before the old value stays, but not in front of a
  // compact collection, where it would belong to the first key.
  const lead = cx.src.slice(item.dash + 1, start)
  if (isCollection(value) && !isEmptyCollection(value) && !lead.includes('\n')) {
    start -= trimStart(lead).length
  }
  const text = itemText(cx, colAt(cx.src, start), value)
  // The value replaces what follows the `-`; a `KeySpan` carries what keeps a
  // trailing comment.
  const span: KeySpan = {
    key: '',
    keyRange: { start: item.dash, end: item.dash + 1 },
    assignEnd: start,
    valueRange: item.valueRange,
  }
  return itemEdit(cx.src, span, text)
}

/**
 * Where the entry whose key starts at `key` begins on its line: at the `?` of
 * an explicit key, or at an anchor or a tag before the key.
 */
function entryStart(src: string, key: number): number {
  const line = lineStart(src, key)
  for (let start = key; ;) {
    const lead = /(?:^|[ \t])((?:\?|[&!][^ \t]*)[ \t]+)$/.exec(src.slice(line, start))
    if (lead === null) return start
    start -= (lead[1] as string).length
  }
}

/** A new key after the last entry of a block mapping, at the keys' column. */
function appendEntryLine(
  cx: Cx,
  entries: MapEntry[],
  key: string,
  value: YamlValue,
  parent: Parent | undefined,
): Edits {
  const first = entries[0]
  const last = entries[entries.length - 1]
  if (first === undefined || last === undefined)
    throw unsupported(cx, 'the mapping has no editable key')
  const indent = column(cx.src, entryStart(cx.src, first.span.keyRange.start))
  const line = `${indent}${keyToken(key)}:${valueAssignment(value, indent, cx.eol)}`
  const after = Math.max(last.span.valueRange.end, last.span.keyRange.end)
  return insertLine(cx, after, last.valueIdx, indent.length, parent, line)
}

/** A new item after the last item of a block sequence, at the `-` column. */
function appendItem(cx: Cx, items: ItemSpan[], value: YamlValue, parent: Parent): Edits {
  const first = items[0]
  const last = items[items.length - 1]
  if (first === undefined || last === undefined)
    throw unsupported(cx, 'the sequence has no editable item')
  const col = colAt(cx.src, first.dash)
  const line = `${' '.repeat(col)}- ${itemText(cx, col + 2, value)}`
  return insertLine(cx, last.valueRange.end, last.valueIdx, col, parent, line)
}

/**
 * Inserts `line` after the block whose last value ends at `after` and starts
 * at event `lastIdx`, in a collection whose children sit at column `childCol`.
 * It goes after the comment lines that follow at the children's column or
 * deeper (and deeper than the parent): they belong to the block. Blank lines
 * and less indented comments stay after it. A keep-chomped (`|+`) last value
 * owns its trailing blank lines. A document with no final line break gets none.
 */
function insertLine(
  cx: Cx,
  after: number,
  lastIdx: number,
  childCol: number,
  parent: Parent | undefined,
  line: string,
): Edits {
  const src = cx.src
  const parentCol = parent === undefined ? 0 : colAt(src, parentAt(parent))
  let p = lineEndAfter(src, after)
  if (keepsTrailingBlanks(cx, lastIdx)) {
    while (isBlankLine(src, p)) p = lineEndAfter(src, p)
  }
  let q = p
  while (q < src.length) {
    const lineEnd = lineEndAfter(src, q)
    const text = src.slice(q, lineEnd)
    const trimmed = trimStart(text)
    const indent = byteLen(text) - byteLen(trimmed)
    if (trimmed === '') q = lineEnd
    else if (trimmed.startsWith('#') && indent >= childCol && indent > parentCol) {
      p = lineEnd
      q = lineEnd
    } else break
  }
  const text = p >= src.length && !src.endsWith('\n') ? cx.eol + line : line + cx.eol
  return [{ range: { start: p, end: p }, text }]
}

/** Whether anything but blanks precedes `pos` on its line. */
const sharesLine = (src: string, pos: number): boolean =>
  trim(src.slice(lineStart(src, pos), pos)) !== ''

const isBlankLine = (src: string, pos: number): boolean =>
  pos < src.length && trim(src.slice(pos, lineEndAfter(src, pos))) === ''

/** Whether the last scalar of the value at event `valueIdx` is a keep-chomped (`+`) block scalar. */
function keepsTrailingBlanks(cx: Cx, valueIdx: number): boolean {
  const end = skipNode(cx.events, valueIdx)
  const ev = cx.events
    .slice(valueIdx, end)
    .reverse()
    .find((e) => e.kind === 'scalar' || e.kind === 'alias')
  return ev !== undefined && blockHeader(cx.src, ev).includes('+')
}

/**
 * Removes a key and its lines. The first key of a `- key:` item keeps the
 * `-`: the next key moves up to it, or the `-` stays alone over a comment
 * line. The only key of a nested mapping leaves `{}`.
 */
function remove(
  cx: Cx,
  entries: MapEntry[],
  i: number,
  parent: Parent | undefined,
  m: Map<string, YamlValue>,
): Edits {
  const src = cx.src
  const span = (entries[i] as MapEntry).span
  const keyStart = span.keyRange.start
  const after = Math.max(span.valueRange.end, span.keyRange.end)
  const only = entries.length === 1 && m.size === 1
  if (sharesLine(src, keyStart)) {
    if (only)
      return [{ range: { start: keyStart, end: Math.max(after, span.assignEnd) }, text: '{}' }]
    const next = entries[i + 1]
    if (next === undefined) throw unsupported(cx, 'the first key of a list item')
    const gap = src.slice(after, next.span.keyRange.start)
    const nl = gap.indexOf('\n')
    const rest = nl < 0 ? '' : gap.slice(nl + 1)
    // Only blanks follow the key's line: the key and its comment go, and the
    // next key moves up to the `-`.
    if (trim(rest) === '')
      return [{ range: { start: keyStart, end: next.span.keyRange.start }, text: '' }]
    // A comment line lies between and stays; the rest of the `-` line goes.
    const dash = trimEnd(src.slice(0, keyStart)).length
    const lineEnd = lineEndAfter(src, after)
    const end = trimEndChars(src.slice(0, lineEnd), '\r\n').length
    return [{ range: { start: dash, end }, text: '' }]
  }
  return cutLines(cx, keyStart, after, only ? parent : undefined, '{}')
}

/**
 * The whole lines from the one holding `from` to the end of the one holding
 * `to`, cut out. When they held a parent's last child, `empty` is written
 * after the parent's `:` or `-`.
 */
function cutLines(
  cx: Cx,
  from: number,
  to: number,
  emptied: Parent | undefined,
  empty: string,
): Edits {
  const src = cx.src
  let start = lineStart(src, from)
  const end = lineEndAfter(src, to)
  if (emptied === undefined) return [{ range: { start, end }, text: '' }]
  // Without a final line break, the break before the removed line goes too,
  // or `a: {}` would gain one.
  if (end === src.length && !src.endsWith('\n')) {
    const before = src.slice(0, start)
    start -= before.endsWith('\r\n') ? 2 : before.endsWith('\n') ? 1 : 0
  }
  const at = afterProperties(src, parentAfter(emptied))
  return [
    { range: { start: at, end: at }, text: ` ${empty}` },
    { range: { start: Math.max(start, at), end }, text: '' },
  ]
}

/** Removes a sequence item and its lines. The only item leaves `[]`. */
function removeItem(cx: Cx, items: ItemSpan[], i: number, parent: Parent): Edits {
  const item = items[i] as ItemSpan
  if (sharesLine(cx.src, item.dash))
    throw unsupported(cx, 'an item that shares its line with another `-`')
  const only = items.length === 1
  return cutLines(
    cx,
    item.dash,
    Math.max(item.valueRange.end, item.dash),
    only ? parent : undefined,
    '[]',
  )
}

/** The offset after any anchor or tag that follows `pos` on its line. */
function afterProperties(src: string, posIn: number): number {
  let pos = posIn
  for (;;) {
    const rest = src.slice(pos)
    const token = rest.replace(/^[ \t]+/, '')
    if (!token.startsWith('&') && !token.startsWith('!')) return pos
    const len = token.search(/[ \t\r\n]/)
    pos += rest.length - token.length + (len < 0 ? token.length : len)
  }
}

/** The value the rest of the path builds, from the segment at `from`. */
export function nest(cx: Cx, from: number, value: YamlValue): YamlValue {
  let out = value
  for (let n = cx.path.length - 1; n >= from; n--) {
    const seg = cx.path[n] as Segment
    if (typeof seg === 'string') out = new Map([[seg, out]])
    else if (seg === 0) out = [out]
    else throw notFound(cx, n)
  }
  return out
}

// --- the edit applied in memory -------------------------------------------------------

const MODEL_FAIL = Symbol('model-fail')
type Model = YamlValue | typeof MODEL_FAIL

/** `op` applied to a copy of `root`, to compare the written bytes with. */
function applyModel(root: YamlValue, path: readonly Segment[], op: Op, opts: Options): Model {
  switch (op.kind) {
    case 'set':
      return modelSet(root, path, op.value, opts)
    case 'remove':
      return modelRemove(root, path, opts)
    case 'rename':
      return modelRename(root, path, op.to, opts)
  }
}

const findKey = (m: Map<string, YamlValue>, key: string, opts: Options): string | undefined =>
  [...m.keys()].find((k) => keyEq(k, key, opts))

function modelSet(
  nodeIn: YamlValue,
  path: readonly Segment[],
  value: YamlValue,
  opts: Options,
): Model {
  const [seg, ...rest] = path
  if (seg === undefined) return MODEL_FAIL
  let node = nodeIn
  if (node === null || isEmptyCollection(node)) node = typeof seg === 'string' ? new Map() : []
  if (node instanceof Map && typeof seg === 'string') {
    const m = new Map(node)
    const key = findKey(m, seg, opts)
    if (rest.length === 0) {
      m.set(key ?? seg, value)
      return m
    }
    const child = key === undefined ? null : (m.get(key) as YamlValue)
    const next = modelSet(child, rest, value, opts)
    if (next === MODEL_FAIL) return MODEL_FAIL
    m.set(key ?? seg, next)
    return m
  }
  if (Array.isArray(node) && typeof seg === 'number') {
    const items = [...node]
    if (rest.length === 0) {
      if (seg < items.length) items[seg] = value
      else if (seg === items.length) items.push(value)
      else return MODEL_FAIL
      return items
    }
    if (seg === items.length) items.push(null)
    if (seg >= items.length) return MODEL_FAIL
    const next = modelSet(items[seg] as YamlValue, rest, value, opts)
    if (next === MODEL_FAIL) return MODEL_FAIL
    items[seg] = next
    return items
  }
  return MODEL_FAIL
}

function modelRemove(node: YamlValue, path: readonly Segment[], opts: Options): YamlValue {
  const [seg, ...rest] = path
  if (seg === undefined) return node
  if (node instanceof Map && typeof seg === 'string') {
    const key = findKey(node, seg, opts)
    if (key === undefined) return node
    const m = new Map(node)
    if (rest.length === 0) m.delete(key)
    else m.set(key, modelRemove(m.get(key) as YamlValue, rest, opts))
    return m
  }
  if (Array.isArray(node) && typeof seg === 'number' && seg < node.length) {
    const items = [...node]
    if (rest.length === 0) items.splice(seg, 1)
    else items[seg] = modelRemove(items[seg] as YamlValue, rest, opts)
    return items
  }
  return node
}

function modelRename(node: YamlValue, path: readonly Segment[], to: string, opts: Options): Model {
  const [seg, ...rest] = path
  if (seg === undefined) return MODEL_FAIL
  if (rest.length > 0) {
    if (node instanceof Map && typeof seg === 'string') {
      const key = findKey(node, seg, opts)
      if (key === undefined) return MODEL_FAIL
      const next = modelRename(node.get(key) as YamlValue, rest, to, opts)
      if (next === MODEL_FAIL) return MODEL_FAIL
      return new Map(node).set(key, next)
    }
    if (Array.isArray(node) && typeof seg === 'number' && seg < node.length) {
      const next = modelRename(node[seg] as YamlValue, rest, to, opts)
      if (next === MODEL_FAIL) return MODEL_FAIL
      const items = [...node]
      items[seg] = next
      return items
    }
    return MODEL_FAIL
  }
  if (!(node instanceof Map) || typeof seg !== 'string') return MODEL_FAIL
  const from = findKey(node, seg, opts)
  if (from === undefined) return MODEL_FAIL
  // A later entry with the new name overwrites in place, as the crate's
  // `Mapping` collects.
  return new Map([...node].map(([k, v]) => [k === from ? to : k, v]))
}
