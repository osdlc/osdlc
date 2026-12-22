/**
 * The order names are listed in.
 *
 * Runtime-agnostic: pure.
 */

/**
 * Compare two names. The locale is fixed, so one folder lists the same way on
 * every machine: plain `localeCompare` follows the host's locale, and Estonian,
 * for example, puts `z` before `t`. Two different names the locale holds equal,
 * such as one name in two Unicode normal forms, compare by their code units.
 */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, 'en') || (a < b ? -1 : a > b ? 1 : 0)
}
