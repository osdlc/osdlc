/**
 * Test helper: `x` without the reader-facing explanations the core attaches
 * (`explain`, `heldBecause`, `noteExplain`), at any depth, so a test can
 * compare the rest exactly. Tests about an explanation check it on its own.
 */

const EXPLAINED = new Set(['explain', 'heldBecause', 'noteExplain'])

export function plain<T>(x: T): T {
  if (Array.isArray(x)) return x.map(plain) as T
  if (typeof x === 'object' && x !== null && Object.getPrototypeOf(x) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(x)
        .filter(([key]) => !EXPLAINED.has(key))
        .map(([key, value]) => [key, plain(value)]),
    ) as T
  }
  return x
}
