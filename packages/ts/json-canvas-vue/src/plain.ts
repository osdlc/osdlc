import { toRaw } from 'vue'

/**
 * Plain data from the host without the reactive proxies in it, at any depth. A
 * host that keeps a canvas in a `ref` or a `reactive` object hands over a proxy
 * of it, or builds a new object around proxies of its parts. Left in, they
 * would be in every snapshot: `structuredClone` and IndexedDB refuse a proxy,
 * and freezing the snapshot can make a nested one throw. A value that holds no
 * proxy comes back as it is, not copied.
 */
export function withoutProxies<T>(value: T, parents: readonly unknown[] = []): T {
  const raw = toRaw(value)
  // A canvas is JSON, but nothing checked that: do not follow a cycle.
  if (!isPlain(raw) || parents.includes(raw)) return raw
  const inside = [...parents, raw]
  // The children are read through `value`: a reactive object hands out the value of a ref it
  // holds, and its raw object the ref itself.
  if (Array.isArray(raw)) {
    const items = (value as unknown[]).map((item) => withoutProxies(item, inside))
    return items.every((item, i) => Object.is(item, raw[i])) ? raw : (items as T)
  }
  const entries = Object.entries(value as object).map(
    ([key, item]) => [key, withoutProxies(item, inside)] as const,
  )
  const same = entries.every(([key, item]) =>
    Object.is(item, (raw as Record<string, unknown>)[key]),
  )
  return same ? raw : { ...raw, ...Object.fromEntries(entries) }
}

/** An array or an object literal, the two containers JSON has. */
function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return Array.isArray(value) || prototype === Object.prototype || prototype === null
}
