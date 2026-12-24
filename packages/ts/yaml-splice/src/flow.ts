/**
 * Path edits inside flow collections (`{a: 1}`, `[x, y]`). A port of the Rust
 * crate's `path/flow.rs`.
 *
 * A flow element is a bracketed, comma-separated value, so each edit is one
 * replacement, insertion or deletion inside the brackets. New values are
 * written in flow style, on one line.
 */
import { keyEq } from './edit.ts'
import {
  type Cx,
  type Edits,
  MERGED,
  ambiguousAt,
  conflictAt,
  mismatch,
  missingKey,
  nest,
  notFound,
  unsupported,
} from './path.ts'
import { flowKey, flowText } from './render.ts'
import { rangeIsStringKey } from './resolve.ts'
import {
  type FlowElem,
  type Range,
  flowElems,
  flowValueHasComment,
  hasComment,
  isBareKey,
  skipNode,
} from './spans.ts'
import { trim, trimEndChars, trimStartChars } from './text.ts'
import { type YamlValue, isEmptyCollection, sameValue } from './value.ts'

const elemStart = (e: FlowElem): number => e.key?.range.start ?? e.valueRange.start

const isStringKeyElem = (cx: Cx, e: FlowElem, key: string): boolean =>
  e.key !== undefined &&
  rangeIsStringKey(cx.src, e.key.range.start, e.key.range.end) &&
  keyEq(e.key.text, key, cx.opts)

/** The value an element holds in `child`. */
function elemValue(child: YamlValue, elems: readonly FlowElem[], i: number): YamlValue | undefined {
  if (child instanceof Map) {
    const k = elems[i]?.key
    return k === undefined ? undefined : child.get(k.text)
  }
  return Array.isArray(child) ? child[i] : undefined
}

/**
 * Handles the segment at `depth`, which addresses an element of the flow
 * collection that starts at event `openIdx` and reads as `child`.
 */
export function walkFlow(cx: Cx, openIdx: number, child: YamlValue, depth: number): Edits {
  const isMap = child instanceof Map
  const elems = flowElems(cx.events, cx.src, openIdx, isMap)
  if (elems === undefined)
    throw unsupported(cx, 'this flow collection has a shape that is not edited')
  const last = depth + 1 === cx.path.length
  const seg = cx.path[depth]
  let found: number | undefined
  if (typeof seg === 'string' && isMap) {
    if (seg === '<<') throw unsupported(cx, 'a merge key (`<<`) is not edited')
    const hits = elems.flatMap((e, i) => (isStringKeyElem(cx, e, seg) ? [i] : []))
    if (hits.length > 1) {
      const at = elems[hits[0] as number]?.key?.range ?? { start: 0, end: 0 }
      throw ambiguousAt(cx, seg, at)
    }
    found = hits[0]
  } else if (typeof seg === 'number' && Array.isArray(child)) {
    found = seg < elems.length ? seg : undefined
  } else if (isMap) {
    throw mismatch(cx, depth, 'a mapping')
  } else {
    throw mismatch(cx, depth, 'a sequence')
  }
  if (found === undefined) return absent(cx, elems, depth, last)
  if (last) return leaf(cx, openIdx, elems, found, child)
  return descend(cx, elems[found] as FlowElem, elemValue(child, elems, found) ?? null, depth)
}

function descend(cx: Cx, elem: FlowElem, value: YamlValue, depth: number): Edits {
  if (cx.events[elem.valueIdx]?.kind === 'alias')
    throw unsupported(cx, 'the path goes through an alias')
  const next = depth + 1
  if (value === null || isEmptyCollection(value)) return vivify(cx, elem, depth)
  if (value instanceof Map || Array.isArray(value)) return walkFlow(cx, elem.valueIdx, value, next)
  throw mismatch(cx, next, 'a scalar')
}

/** An empty value on the way is replaced by the collection the rest of the path asks for. */
function vivify(cx: Cx, elem: FlowElem, depth: number): Edits {
  const next = depth + 1
  const lastNext = next + 1 === cx.path.length
  switch (cx.op.kind) {
    case 'set':
      return replace(cx, elem, nest(cx, next, cx.op.value))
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

/**
 * `value` in the place of an element's value, after a `:` of its own for a key
 * that has none. A comment inside the old value is a refusal, so none is lost.
 */
function replace(cx: Cx, elem: FlowElem, value: YamlValue): Edits {
  if (flowValueHasComment(cx.events, cx.src, elem)) {
    throw unsupported(cx, 'a comment inside the flow collection')
  }
  return [{ range: elem.valueRange, text: `${isBareKey(elem) ? ': ' : ''}${flowText(value)}` }]
}

/** The last segment names an element that exists. */
function leaf(
  cx: Cx,
  openIdx: number,
  elems: readonly FlowElem[],
  i: number,
  child: YamlValue,
): Edits {
  const elem = elems[i] as FlowElem
  switch (cx.op.kind) {
    case 'set': {
      const current = elemValue(child, elems, i)
      if (current !== undefined && sameValue(current, cx.op.value)) return []
      return replace(cx, elem, cx.op.value)
    }
    case 'remove':
      return remove(cx, openIdx, elems, i)
    case 'rename': {
      const to = cx.op.to
      if (elem.key === undefined) throw mismatch(cx, cx.path.length - 1, 'a mapping')
      const conflict = elems.find((e, j) => j !== i && isStringKeyElem(cx, e, to))
      if (conflict?.key !== undefined) throw conflictAt(cx, to, conflict.key.range)
      const text = flowKey(to)
      const range = elem.key.range
      if (cx.src.slice(range.start, range.end) === text) return []
      return [{ range, text }]
    }
  }
}

/** The last segment names an element that is not there. */
function absent(cx: Cx, elems: readonly FlowElem[], depth: number, last: boolean): Edits {
  if (cx.op.kind !== 'set' && elems.some((e) => e.key?.text === '<<')) throw unsupported(cx, MERGED)
  const seg = cx.path[depth] as string | number
  switch (cx.op.kind) {
    case 'set': {
      if (typeof seg === 'string') {
        return append(cx, elems, `${flowKey(seg)}: ${flowText(nest(cx, depth + 1, cx.op.value))}`)
      }
      if (seg === elems.length) return append(cx, elems, flowText(nest(cx, depth + 1, cx.op.value)))
      break
    }
    case 'remove':
      if (last) return []
      break
    case 'rename':
      if (last && typeof seg === 'string') throw missingKey(seg)
      break
  }
  throw notFound(cx, depth)
}

/** Where `]`, `}`, a line feed or a carriage return first follows `from`, or the end. */
function closeOrBreak(src: string, from: number): number {
  const i = src.slice(from).search(/[\]}\n\r]/)
  return i < 0 ? src.length : from + i
}

/**
 * A new element after the last one. A collection written one element to a
 * line gets its new element on a line of its own, at the same indent.
 */
function append(cx: Cx, elems: readonly FlowElem[], text: string): Edits {
  const last = elems[elems.length - 1]
  if (last === undefined) throw unsupported(cx, 'the flow collection has no editable element')
  const start = elemStart(last)
  const lineStart = cx.src.lastIndexOf('\n', start - 1) + 1
  const lead = cx.src.slice(lineStart, start)
  const sep = trim(lead) === '' && lineStart > 0 ? `,${cx.eol}${lead}` : ', '
  const at = last.valueRange.end
  if (cx.src.slice(at, closeOrBreak(cx.src, at)).includes('#')) {
    throw unsupported(cx, 'a comment after the last element')
  }
  return [{ range: { start: at, end: at }, text: `${sep}${text}` }]
}

/**
 * Removes an element and one separator. The only element leaves `{}` or
 * `[]`. A comment inside the removed stretch is a refusal, so none is lost.
 */
function remove(cx: Cx, openIdx: number, elems: readonly FlowElem[], i: number): Edits {
  const src = cx.src
  const elem = elems[i] as FlowElem
  const hasHash = (r: Range): boolean => hasComment(src.slice(r.start, r.end))
  let range: Range
  if (elems.length === 1) {
    const open = (cx.events[openIdx]?.start ?? 0) + 1
    const close = cx.events[skipNode(cx.events, openIdx) - 1]?.start ?? 0
    if (src[close] !== '}' && src[close] !== ']') {
      throw unsupported(cx, 'a flow collection whose end was not found')
    }
    const rest = src.slice(open, elemStart(elem)) + src.slice(elem.valueRange.end, close)
    if (trimEndChars(trimStartChars(rest, ' \t\r\n,'), ' \t\r\n,') !== '') {
      throw unsupported(cx, 'a comment inside the flow collection')
    }
    range = { start: open, end: close }
  } else if (i === 0) {
    range = { start: elemStart(elem), end: elemStart(elems[1] as FlowElem) }
  } else {
    range = { start: (elems[i - 1] as FlowElem).valueRange.end, end: elem.valueRange.end }
  }
  // A `#` in a scalar is text. Between elements, between a key and its value,
  // or between the scalars of a nested collection it may be a comment.
  const keyGap =
    elem.key !== undefined && hasHash({ start: elem.key.range.end, end: elem.valueRange.start })
  const nested = flowValueHasComment(cx.events, src, elem)
  let separator: boolean
  if (elems.length === 1) separator = false
  else if (i === 0)
    separator = hasHash({ start: elem.valueRange.end, end: elemStart(elems[1] as FlowElem) })
  else {
    // The element's own trailing `, # note` would be left behind.
    const after = elem.valueRange.end
    const next = elems[i + 1]
    const stop = next === undefined ? closeOrBreak(src, after) : elemStart(next)
    separator =
      hasHash({ start: (elems[i - 1] as FlowElem).valueRange.end, end: elemStart(elem) }) ||
      hasHash({ start: after, end: stop })
  }
  if (keyGap || nested || separator) throw unsupported(cx, 'a comment inside the flow collection')
  return [{ range, text: '' }]
}
