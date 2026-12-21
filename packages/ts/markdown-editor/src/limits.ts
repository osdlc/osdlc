/**
 * The large-file guard's limit and byte counter, free of CodeMirror imports so
 * a host can read the limit without loading the editor (`./limits` export).
 */

/** UTF-8 byte size above which the guard engages, absent `sourceModeThreshold`. */
export const DEFAULT_SOURCE_MODE_THRESHOLD = 600_000

/** UTF-8 byte length of `s`, allocation-free (no TextEncoder). */
export function utf8ByteLength(s: string): number {
  let bytes = 0
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code < 0xdc00 && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1)
      if (next >= 0xdc00 && next < 0xe000) {
        // Surrogate pair: one astral code point, four bytes.
        bytes += 4
        i++
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}
