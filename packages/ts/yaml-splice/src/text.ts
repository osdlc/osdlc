/**
 * Small text helpers that keep the Rust crate's meaning where JavaScript's
 * differs.
 *
 * Offsets here are UTF-16 string indices. The edit works on a decoded string,
 * so its offsets are indices too; only the public API speaks UTF-8 bytes.
 * Where the crate measures a width in bytes (a column, an indent), the helpers
 * below measure it in UTF-8 bytes too, so both write the same padding.
 */

/**
 * Rust's `char::is_whitespace`, the Unicode `White_Space` property. It differs
 * from JavaScript's `\s`, which adds U+FEFF and leaves out U+0085.
 */
const RUST_WS = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/

export const isWs = (c: string): boolean => RUST_WS.test(c)

/** Rust's `str::trim_start`. */
export function trimStart(s: string): string {
  let i = 0
  while (i < s.length && isWs(s[i] as string)) i++
  return s.slice(i)
}

/** Rust's `str::trim_end`. */
export function trimEnd(s: string): string {
  let i = s.length
  while (i > 0 && isWs(s[i - 1] as string)) i--
  return s.slice(0, i)
}

/** Rust's `str::trim`. */
export const trim = (s: string): string => trimEnd(trimStart(s))

/** Rust's `str::split_whitespace`. */
export function splitWhitespace(s: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const c of s) {
    if (isWs(c)) {
      if (cur !== '') out.push(cur)
      cur = ''
    } else cur += c
  }
  if (cur !== '') out.push(cur)
  return out
}

/** `s` with every trailing character in `chars` removed. */
export function trimEndChars(s: string, chars: string): string {
  let i = s.length
  while (i > 0 && chars.includes(s[i - 1] as string)) i--
  return s.slice(0, i)
}

/** `s` with every leading character in `chars` removed. */
export function trimStartChars(s: string, chars: string): string {
  let i = 0
  while (i < s.length && chars.includes(s[i] as string)) i++
  return s.slice(i)
}

/** The length of `s` in UTF-8 bytes. */
export function byteLen(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/** The index of the first character of the line that `pos` is on. */
export function lineStart(s: string, pos: number): number {
  // `lastIndexOf` reads a negative start as 0, which would look at index 0.
  return pos <= 0 ? 0 : s.lastIndexOf('\n', pos - 1) + 1
}

/** Whether `s` holds a lone UTF-16 surrogate, which UTF-8 cannot encode. */
export const hasLoneSurrogate = (s: string): boolean =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)
