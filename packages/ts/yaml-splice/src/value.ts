/**
 * The value model: what a document reads as, and what a `Set` writes.
 *
 * Integers are `bigint`, exact at any size; floats are `number`. A mapping is
 * a `Map` with string keys, which keeps key order (a plain object would move
 * integer-like keys first). The comparisons here are the Rust crate's
 * (`edit.rs`'s `same_value` and `value_eq`).
 */

/** A value a document reads as: what {@link parseYaml} returns. */
export type YamlValue =
  null | boolean | bigint | number | string | YamlValue[] | Map<string, YamlValue>

export const isCollection = (v: YamlValue): v is YamlValue[] | Map<string, YamlValue> =>
  Array.isArray(v) || v instanceof Map

/** `true` for `{}` and `[]`, the collections the emitter writes in flow form. */
export const isEmptyCollection = (v: YamlValue): boolean =>
  Array.isArray(v) ? v.length === 0 : v instanceof Map ? v.size === 0 : false

/**
 * The text a scalar reads as when it is a mapping key: what the npm `yaml`
 * package's `toJS` makes of it. Null is the empty string, a boolean or a
 * number is `String(value)` (so `NaN`, `Infinity`, and `0` for `-0`), and a
 * string is itself. `undefined` for a collection, which cannot be a key here.
 */
export function keyText(v: YamlValue): string | undefined {
  if (v === null) return ''
  if (isCollection(v)) return undefined
  return String(v)
}

/** Value equality where `.nan` equals `.nan`, at any depth. */
export const sameValue = (a: YamlValue, b: YamlValue): boolean => valueEq(a, b, false)

/**
 * {@link sameValue}, and with `intIsFloat` a float with an integer value also
 * equals that integer: `1.0` renders as `1`, which reads back as an integer.
 */
export function valueEq(a: YamlValue, b: YamlValue, intIsFloat: boolean): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return a === b || (Number.isNaN(a) && Number.isNaN(b))
  }
  if (typeof a === 'bigint' && typeof b === 'number') return intIsFloat && Number(a) === b
  if (typeof a === 'number' && typeof b === 'bigint') return intIsFloat && a === Number(b)
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => valueEq(x, b[i] as YamlValue, intIsFloat))
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false
    const bs = [...b]
    let i = 0
    for (const [ka, va] of a) {
      const [kb, vb] = bs[i++] as [string, YamlValue]
      if (ka !== kb || !valueEq(va, vb, intIsFloat)) return false
    }
    return true
  }
  return a === b
}

/** Whether the collections of `v` nest more than `levels` deep. It goes no deeper to tell. */
export function nestsDeeperThan(v: YamlValue, levels: number): boolean {
  if (!isCollection(v)) return false
  if (levels <= 0) return true
  for (const x of v.values()) if (nestsDeeperThan(x, levels - 1)) return true
  return false
}

/** Nodes in a value, as the alias budget counts them: keys are free. */
export function countNodes(v: YamlValue): number {
  if (Array.isArray(v)) return v.reduce<number>((n, x) => n + countNodes(x), 1)
  if (v instanceof Map) {
    let n = 1
    for (const x of v.values()) n += countNodes(x)
    return n
  }
  return 1
}

/** A deep copy: an alias reads as a copy of its anchored value. */
export function copyValue(v: YamlValue): YamlValue {
  if (Array.isArray(v)) return v.map(copyValue)
  if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, copyValue(x)]))
  return v
}

/**
 * A float as the emitter writes it: JavaScript's `String(n)`, with YAML's
 * `.nan`, `.inf` and `-.inf`, and `-0` for negative zero.
 */
export function floatText(f: number): string {
  if (Number.isNaN(f)) return '.nan'
  if (f === Infinity) return '.inf'
  if (f === -Infinity) return '-.inf'
  if (Object.is(f, -0)) return '-0'
  return String(f)
}
