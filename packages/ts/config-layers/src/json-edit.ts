/**
 * Sets or removes one key in JSON text and leaves the rest of the text as it
 * is. `setPath` and `unsetPath` (`edit.ts`) use it for text that is a JSON
 * object; they check the text before the edit and read the result back.
 *
 * The `yaml` package reads JSON and gives the source range of each key and
 * value, so no second parser is needed.
 */

import { isMap, type Pair, type Scalar, type YAMLMap } from 'yaml'

import { nest } from './value.ts'

/** A key of a JSON object as `yaml` parses it: always a string, always with a value. */
type Member = Pair<Scalar<string>, { range: [number, number, number] }>

/** An object in the text. Its members are in the order the text has them. */
type JsonMap = YAMLMap<Member['key'], NonNullable<Member['value']>> & {
  range: [number, number, number]
}

/** How the text around a value is laid out, for a value written in its place to match. */
type Layout =
  /** The value's key starts a line, with this indent. */
  | { indent: string }
  /** The value's key follows something else on its line; `gap` is the space after a `:` or `,`. */
  | { gap: string }

/**
 * `text` with `value` at `path`. A missing parent, and one that is not an
 * object, becomes an object. A new key goes after its object's last one.
 *
 * @param root - The object `text` holds, as `yaml` parsed it.
 */
export function setInJson(
  text: string,
  root: YAMLMap,
  path: readonly string[],
  value: unknown,
): string {
  let map = root as JsonMap
  let range = map.range
  let layout: Layout = { indent: '' }
  for (const [depth, key] of path.entries()) {
    const last = map.items.length - 1
    if (last === -1) return put(text, range, nest(path.slice(depth), value), layout)
    const i = indexOf(map, key)
    if (i === -1) {
      const end = map.items[last]!.value!.range[1]
      layout = layoutOf(text, map, last)
      const lead = 'indent' in layout ? eolOf(text) + layout.indent : layout.gap
      const colon = 'indent' in layout ? ' ' : layout.gap
      const added = render(text, nest(path.slice(depth + 1), value), layout)
      return `${text.slice(0, end)},${lead}${JSON.stringify(key)}:${colon}${added}${text.slice(end)}`
    }
    layout = layoutOf(text, map, i)
    const at = map.items[i]!.value!
    range = at.range
    if (!isMap(at) || depth === path.length - 1) {
      return put(text, range, nest(path.slice(depth + 1), value), layout)
    }
    map = at as JsonMap
  }
  return text
}

/**
 * `text` without the key at `path`, nor any parent that leaves empty. The
 * outermost object stays, as `{}`.
 *
 * @param root - The object `text` holds, as `yaml` parsed it. `path` is in it.
 */
export function unsetInJson(text: string, root: YAMLMap, path: readonly string[]): string {
  const maps = [root as JsonMap]
  for (const key of path.slice(0, -1)) {
    const map = maps.at(-1)!
    maps.push(map.items[indexOf(map, key)]!.value as unknown as JsonMap)
  }
  while (maps.length > 1 && maps.at(-1)!.items.length === 1) maps.pop()
  const map = maps.at(-1)!
  if (map.items.length === 1) return put(text, map.range, {}, { indent: '' })

  const i = indexOf(map, path[maps.length - 1]!)
  const next = map.items[i + 1]
  const [start, end] = next
    ? [map.items[i]!.key.range![0], next.key.range![0]]
    : [map.items[i - 1]!.value!.range[1], map.items[i]!.value!.range[1]]
  return text.slice(0, start) + text.slice(end)
}

function indexOf(map: JsonMap, key: string): number {
  return map.items.findIndex((member) => member.key.value === key)
}

/** `text` with `value` in the place of `range`. */
function put(
  text: string,
  [start, end]: readonly [number, number, number],
  value: unknown,
  layout: Layout,
): string {
  return text.slice(0, start) + render(text, value, layout) + text.slice(end)
}

/** How `map`'s member `i` is laid out. */
function layoutOf(text: string, map: JsonMap, i: number): Layout {
  const { key, value } = map.items[i]!
  const before = i === 0 ? map.range[0] + 1 : map.items[i - 1]!.value!.range[1]
  const line = /\n([ \t]*)$/.exec(text.slice(before, key.range![0]))
  if (line) return { indent: line[1]! }
  return { gap: text.slice(key.range![1], value!.range[0]).endsWith(' ') ? ' ' : '' }
}

/** `value` as JSON that fits `text` at a place laid out as `layout`. */
function render(text: string, value: unknown, layout: Layout): string {
  if ('gap' in layout) {
    if (layout.gap === '') return JSON.stringify(value)
    // A line break in this JSON is always layout: in a string it is written `\n`.
    return JSON.stringify(value, null, 1).replace(/,\n */g, ', ').replace(/\n */g, '')
  }
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? '  '
  return JSON.stringify(value, null, unit).replaceAll('\n', eolOf(text) + layout.indent)
}

function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}
