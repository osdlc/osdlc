/**
 * Rewrites a Go (RE2) pattern so that JavaScript and Rust read it alike.
 *
 * The three engines differ in what `\s`, `\w`, `\b`, `.` and `$` mean and in which inline flags
 * they take. This parses the pattern and writes it again with nothing left to differ on:
 *
 * - a class (`\w`, `[^"\s]`, `.`) becomes the explicit set of characters Go gives it;
 * - a case-insensitive letter becomes a class of both cases. Go also folds `k` and `s` to the
 *   Kelvin sign and the long s, which this leaves out: no key holds one;
 * - every group is numbered, not named, and inline flags are gone;
 * - in a pattern with a capture group, an unbounded quantifier outside the groups stops at
 *   {@link CONTEXT_CAP}. That text is the context around the secret. JavaScript backtracks, so
 *   without a limit a hostile line would take quadratic time. Rust does not, and there a counted
 *   run costs memory, so the Rust twin turns `{0,500}` and `{1,500}` back into `*` and `+`. So
 *   behind a longer context only Rust finds the secret. The secret itself has no cap, so a long
 *   one is redacted to its end.
 *
 * The result is in the syntax of Rust's `regex` crate, which has no other way to write three
 * assertions: `(?-u:\b)`, `(?m:^)` and `(?m:$)`. The JavaScript loader replaces those three
 * strings. They cannot be anything else in the output, where a literal `(` is always escaped.
 */

/** Sorted, disjoint, inclusive code point ranges. */
type Ranges = [from: number, to: number][]

const MAX = 0x10ffff
/** The most repetitions of an unbounded quantifier in the context around a secret. */
export const CONTEXT_CAP = 500
const code = (c: string): number => c.codePointAt(0) as number
const span = (a: string, b = a): [number, number] => [code(a), code(b)]

const DIGIT: Ranges = [span('0', '9')]
const WORD: Ranges = [span('0', '9'), span('A', 'Z'), span('_'), span('a', 'z')]
const SPACE: Ranges = [[9, 10], [12, 13], span(' ')]
const POSIX: Record<string, Ranges> = {
  alnum: [span('0', '9'), span('A', 'Z'), span('a', 'z')],
  alpha: [span('A', 'Z'), span('a', 'z')],
  digit: DIGIT,
  lower: [span('a', 'z')],
  upper: [span('A', 'Z')],
  xdigit: [span('0', '9'), span('A', 'F'), span('a', 'f')],
}

function normalize(ranges: Ranges): Ranges {
  const out: Ranges = []
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

function negate(ranges: Ranges): Ranges {
  const out: Ranges = []
  let at = 0
  for (const [from, to] of normalize(ranges)) {
    if (from > at) out.push([at, from - 1])
    at = to + 1
  }
  if (at <= MAX) out.push([at, MAX])
  return out
}

/** `ranges` with the other case of each ASCII letter in it. */
function foldCase(ranges: Ranges): Ranges {
  const out: Ranges = [...ranges]
  for (const [from, to] of ranges) {
    for (const [first, last, shift] of [
      [code('a'), code('z'), -32],
      [code('A'), code('Z'), 32],
    ] as const) {
      const a = Math.max(from, first)
      const b = Math.min(to, last)
      if (a <= b) out.push([a + shift, b + shift])
    }
  }
  return normalize(out)
}

function writeChar(c: number): string {
  if (c < 0x20 || c === 0x7f) return `\\x${c.toString(16).toUpperCase().padStart(2, '0')}`
  if (c > 0x7e) throw new Error(`a character outside ASCII: U+${c.toString(16)}`)
  const s = String.fromCodePoint(c)
  return /[\\^$.*+?()[\]{}|]/.test(s) ? `\\${s}` : s
}

function writeRanges(ranges: Ranges): string {
  const set = normalize(ranges)
  if (set.length === 0) throw new Error('an empty class')
  if (set.length === 1 && set[0]![0] === 0 && set[0]![1] === MAX) return '[\\s\\S]'
  const negated = set.at(-1)![1] === MAX
  const written = negated ? negate(set) : set
  if (!negated && written.length === 1 && written[0]![0] === written[0]![1]) {
    return writeChar(written[0]![0])
  }
  // `-` is escaped, and so are `&` and `~`, which Rust reads as set operators when doubled;
  // JavaScript's `u` flag refuses those escapes, so they are written as code points.
  const inClass = (c: number) =>
    c === code('-')
      ? '\\-'
      : c === code('&') || c === code('~')
        ? `\\x${c.toString(16).toUpperCase()}`
        : writeChar(c)
  const body = written.map(([a, b]) =>
    a === b ? inClass(a) : `${inClass(a)}${b === a + 1 ? '' : '-'}${inClass(b)}`,
  )
  return `[${negated ? '^' : ''}${body.join('')}]`
}

interface Flags {
  i: boolean
  m: boolean
  s: boolean
}

const CONTROL: Record<string, number> = { a: 7, f: 12, t: 9, n: 10, r: 13, v: 11 }

class Rewriter {
  private at = 0
  private readonly src: string
  /** Capture groups open at `at`, or `Infinity` when the pattern has none. */
  private captures: number
  constructor(src: string, whole: boolean) {
    this.src = src
    // Escaped parentheses and classes are dropped first, so a `(` left is a group.
    const groups = src.replace(/\\.|\[\^?\]?(?:\\.|\[:\w+:\]|[^\]\\])*\]/g, '')
    this.captures = !whole && /\((?!\?)|\(\?P?<\w/.test(groups) ? 0 : Number.POSITIVE_INFINITY
  }

  rewrite(): string {
    const out = this.alternation({ i: false, m: false, s: false })
    if (this.at < this.src.length) this.fail('an unmatched )')
    return out
  }

  private fail(what: string): never {
    throw new Error(`${what} at ${this.at} in ${this.src}`)
  }

  private take(text: string): boolean {
    if (!this.src.startsWith(text, this.at)) return false
    this.at += text.length
    return true
  }

  /** Everything up to the `)` that closes the group, or the end. */
  private alternation(outer: Flags): string {
    let flags = outer
    let out = ''
    while (this.at < this.src.length && this.src[this.at] !== ')') {
      if (this.take('|')) {
        out += '|'
        continue
      }
      const bare = /^\(\?([ims]*)(?:-([ims]+))?\)/.exec(this.src.slice(this.at))
      if (bare) {
        this.at += bare[0].length
        flags = withFlags(flags, bare[1] ?? '', bare[2] ?? '')
        continue
      }
      out += this.atom(flags) + this.quantifier()
    }
    return out
  }

  private quantifier(): string {
    const m = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/.exec(this.src.slice(this.at))
    if (!m) return ''
    this.at += m[0].length
    // The same limit in the source would read as this one, and Rust takes this one out.
    if (new RegExp(`^\\{[01],${CONTEXT_CAP}\\}`).test(m[0])) this.fail(`a limit of ${CONTEXT_CAP}`)
    if (this.captures > 0) return m[0]
    if (/^\{\d+,\}/.test(m[0])) this.fail('an unbounded count this does not limit')
    return m[0].replace(/^\*/, `{0,${CONTEXT_CAP}}`).replace(/^\+/, `{1,${CONTEXT_CAP}}`)
  }

  private atom(flags: Flags): string {
    if (this.src[this.at] === '(') return this.group(flags)
    if (this.src[this.at] === '[') return writeRanges(this.charClass(flags))
    if (this.take('.')) return writeRanges(flags.s ? [[0, MAX]] : negate([[10, 10]]))
    if (this.take('^')) return flags.m ? '(?m:^)' : '^'
    if (this.take('$')) return flags.m ? '(?m:$)' : '$'
    if (this.take('\\b')) return '(?-u:\\b)'
    // Beside a letter outside ASCII the engines still differ on this one. Rust has no ASCII form.
    if (this.take('\\B')) return '\\B'
    if (this.take('\\z')) return '$'
    if (this.take('\\A')) return '^'
    const set = this.src[this.at] === '\\' ? this.escape() : [span(this.char())]
    return writeRanges(flags.i ? foldCase(set) : set)
  }

  private char(): string {
    const c = String.fromCodePoint(this.src.codePointAt(this.at) as number)
    this.at += c.length
    return c
  }

  private group(flags: Flags): string {
    const m = /^\((?:\?(?:P?<\w+>|([ims]*)(?:-([ims]+))?:))?/.exec(this.src.slice(this.at))!
    this.at += m[0].length
    if (this.src[this.at] === '?') this.fail('a group this does not know')
    const plain = m[0].endsWith(':')
    if (!plain) this.captures++
    const inner = this.alternation(plain ? withFlags(flags, m[1] ?? '', m[2] ?? '') : flags)
    if (!this.take(')')) this.fail('an unclosed group')
    if (!plain) this.captures--
    return `(${plain ? '?:' : ''}${inner})`
  }

  /** The characters an escape stands for. */
  private escape(): Ranges {
    this.at++
    const hex = /^x(?:([0-9A-Fa-f]{2})|\{([0-9A-Fa-f]+)\})/.exec(this.src.slice(this.at))
    if (hex) {
      this.at += hex[0].length
      const c = Number.parseInt((hex[1] ?? hex[2]) as string, 16)
      return [[c, c]]
    }
    const c = this.char()
    const sets: Record<string, Ranges> = { d: DIGIT, w: WORD, s: SPACE }
    const set = sets[c.toLowerCase()]
    if (set) return c === c.toLowerCase() ? set : negate(set)
    if (c in CONTROL) return [[CONTROL[c]!, CONTROL[c]!]]
    if (/[A-Za-z0-9]/.test(c)) this.fail(`an escape this does not know, \\${c}`)
    return [span(c)]
  }

  private charClass(flags: Flags): Ranges {
    this.at++
    const negated = this.take('^')
    let set: Ranges = []
    for (let first = true; first || this.src[this.at] !== ']'; first = false) {
      if (this.at >= this.src.length) this.fail('an unclosed class')
      const posix = /^\[:(\w+):\]/.exec(this.src.slice(this.at))
      if (posix) {
        const named = POSIX[posix[1]!]
        if (!named) this.fail(`a class this does not know, ${posix[0]}`)
        this.at += posix[0].length
        set.push(...named)
        continue
      }
      const from = this.src[this.at] === '\\' ? this.escape() : [span(this.char())]
      const single = from.length === 1 && from[0]![0] === from[0]![1]
      if (single && this.src[this.at] === '-' && this.src[this.at + 1] !== ']') {
        this.at++
        const to = this.src[this.at] === '\\' ? this.escape() : [span(this.char())]
        if (to.length !== 1 || to[0]![0] !== to[0]![1] || to[0]![0] < from[0]![0]) {
          this.fail('a range this does not know')
        }
        set.push([from[0]![0], to[0]![0]])
      } else {
        set.push(...from)
      }
    }
    this.at++
    if (flags.i) set = foldCase(normalize(set))
    return negated ? negate(set) : normalize(set)
  }
}

function withFlags(flags: Flags, on: string, off: string): Flags {
  const out = { ...flags }
  for (const f of on) out[f as keyof Flags] = true
  for (const f of off) out[f as keyof Flags] = false
  return out
}

/**
 * `pattern`, a Go regular expression, in the shared form. Throws on syntax it does not know.
 * `whole`: the secret is the whole match, so nothing in it is context to limit.
 */
export function portablePattern(pattern: string, whole = false): string {
  return new Rewriter(pattern, whole).rewrite()
}
