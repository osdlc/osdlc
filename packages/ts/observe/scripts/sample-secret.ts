/**
 * Makes up a text that a pattern matches, for the conformance suite: a sample for every secret
 * rule, none of them a key anyone was ever given. Reads the shared form `re2.ts` writes. The same
 * seed gives the same text.
 */

/** A small seeded generator (mulberry32). */
export function seeded(seed: string): () => number {
  let state = [...seed].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const ATOM =
  /\(\?-u:\\b\)|\(\?m:[\^$]\)|\\B|\[\\s\\S\]|\[(?:\\x..|\\.|[^\]\\])*\]|\\x..|\\.|\((?:\?:)?|[^\\]/y

/** A text `pattern` matches, give or take its word boundaries: check it before you use it. */
export function sampleOf(pattern: string, random: () => number): string {
  let at = 0
  const below = (n: number) => Math.floor(random() * n)

  function alternation(): () => string {
    const branches: (() => string)[][] = [[]]
    while (at < pattern.length && pattern[at] !== ')') {
      if (pattern[at] === '|') {
        at++
        branches.push([])
        continue
      }
      const one = atom()
      const count = /^(?:([*+?])|\{(\d+)(?:,(\d*))?\})\??/.exec(pattern.slice(at))
      at += count?.[0].length ?? 0
      const [, sign, from, to] = count ?? []
      const least = count ? Number(from ?? (sign === '+' ? 1 : 0)) : 1
      // An unbounded run is made long enough to pass for a secret, a bounded one kept short.
      let spread = count ? (sign === '+' || to === '' ? 24 : 3) : 0
      if (sign === '?') spread = 1
      if (from !== undefined) spread = to ? Math.min(Number(to) - least, 3) : to === '' ? 24 : 0
      const most = least + spread
      branches
        .at(-1)!
        .push(() => Array.from({ length: least + below(most - least + 1) }, one).join(''))
    }
    return () => branches[below(branches.length)]!.map((part) => part()).join('')
  }

  function atom(): () => string {
    ATOM.lastIndex = at
    const token = ATOM.exec(pattern)![0]
    at += token.length
    if (token === '(' || token === '(?:') {
      const inner = alternation()
      at++
      return inner
    }
    if (/^\(\?|^[\^$]$|^\\B$/.test(token)) return () => ''
    if (token === '[\\s\\S]') return () => ' '
    const one = new RegExp(`^${token}$`, 'u')
    const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))
    const all = ['\n', '\r', '\t', ...printable].filter((c) => one.test(c))
    // Letters and digits where the class has them, so a context of `[^"]` is not noise.
    const plain = all.filter((c) => LETTERS.includes(c))
    const from = plain.length > 0 ? plain : all
    return () => from[below(from.length)]!
  }

  return alternation()()
}
