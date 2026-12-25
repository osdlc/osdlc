/**
 * Containment: does a set of patterns hold every path another pattern matches,
 * and if not, what is one path it misses?
 *
 * {@link missedPath} runs the inner pattern and all the outer ones over the same
 * path at once. A search state is the set of NFA states that are live after the
 * path so far (a subset construction), so it knows what no outer pattern can
 * match, which the pairwise search in `./product.ts` cannot. It stops at the
 * first path the inner pattern accepts and no outer one does.
 *
 * There are too many segments to try each, so {@link Profiler} sorts them by
 * which segment globs accept them, and the search takes one segment of each
 * kind. It finds the kinds the same way one level down: over characters, with
 * one character for each group that every live edge treats alike
 * ({@link representatives}).
 *
 * The answer is exact, and the cost can grow exponentially with the patterns.
 * {@link Budget} counts the work and stops a search that takes too much. The Rust
 * peer counts the same work, so both refuse the same patterns.
 */
import { IntersectError } from '../errors.ts'
import type { Options, SegmentPattern } from './index.ts'
import {
  FALLBACK,
  GLOB_SPECIAL,
  epsClosure,
  isSurrogate,
  testChar,
  type CharEdge,
  type CharPred,
  type SegmentMatcher,
} from './automaton.ts'
import { seqClosure, type SeqNFA } from './product.ts'

/** The most work one inner pattern may take, in edges tested plus NFA states reached. */
const MAX_WORK = 5_000_000

/** Counts the work of one {@link missedPath} call. */
class Budget {
  #left = MAX_WORK

  /** @throws {@link IntersectError} `PATTERN_TOO_COMPLEX` when the work passes {@link MAX_WORK}. */
  spend(work: number): void {
    this.#left -= work
    if (this.#left < 0) {
      throw new IntersectError(
        'PATTERN_TOO_COMPLEX',
        'comparing these patterns takes too much work; use shorter ones, or fewer wildcards',
      )
    }
  }
}

// --- Characters -------------------------------------------------------------

const DOT = 0x2e
const SLASH = 0x2f
const MAX_CODE_POINT = 0x10ffff

/** Add the code points where a predicate's answer can change to `cuts`. */
function addCuts(pred: CharPred, ci: boolean, cuts: Set<number>): void {
  const range = (lo: number, hi: number): void => {
    cuts.add(lo)
    cuts.add(hi + 1)
  }
  const letters = (lo: number, hi: number, first: number, last: number, shift: number): void => {
    const l = Math.max(lo, first)
    const h = Math.min(hi, last)
    if (l <= h) range(l + shift, h + shift)
  }
  const add = (lo: number, hi: number): void => {
    if (lo > hi) return // a reversed range matches nothing
    range(lo, hi)
    if (!ci) return
    letters(lo, hi, 0x41, 0x5a, 32) // A-Z also matches a-z
    letters(lo, hi, 0x61, 0x7a, -32) // a-z also matches A-Z
  }
  if (pred.kind === 'lit') add(pred.ch.codePointAt(0)!, pred.ch.codePointAt(0)!)
  if (pred.kind === 'class') {
    for (const r of pred.ranges) add(r.lo.codePointAt(0)!, r.hi.codePointAt(0)!)
  }
}

/** The character to stand for `lo` to `hi`, with its rank: the lower, the more readable. */
function pick(lo: number, hi: number): { rank: number; cp: number } {
  for (let i = 0; i < FALLBACK.length; i++) {
    const cp = FALLBACK.charCodeAt(i)
    if (cp >= lo && cp <= hi) return { rank: i, cp }
  }
  for (let cp = Math.max(lo, 0x21); cp <= hi; cp++) {
    const control = cp >= 0x7f && cp <= 0xa0
    if (!control && !GLOB_SPECIAL.has(String.fromCodePoint(cp))) return { rank: 0x100 + cp, cp }
  }
  return { rank: 0x200000 + lo, cp: lo }
}

/**
 * One character for each group of characters that all of `preds` answer alike,
 * the most readable first. `/` is left out, since no segment holds one, and `.`
 * is a group of its own, for the leading-dot rule.
 */
function representatives(preds: readonly CharPred[], ci: boolean): string[] {
  const cuts = new Set<number>([0, DOT, SLASH, SLASH + 1, 0xd800, 0xe000])
  for (const p of preds) addCuts(p, ci, cuts)
  const starts = [...cuts].filter((c) => c <= MAX_CODE_POINT).sort((a, b) => a - b)
  const picks: { rank: number; cp: number }[] = []
  starts.forEach((lo, i) => {
    if (lo === SLASH) return
    const hi = (starts[i + 1] ?? MAX_CODE_POINT + 1) - 1
    // Half of a surrogate pair is a character only where a pattern names it: as a
    // literal, or in a range that starts or ends with one.
    if (isSurrogate(lo)) {
      const names = (from: number, to: number): boolean =>
        from <= lo && lo <= to && (isSurrogate(from) || isSurrogate(to))
      const named = preds.some((p) => {
        if (p.kind === 'class') {
          return p.ranges.some((r) => names(r.lo.codePointAt(0)!, r.hi.codePointAt(0)!))
        }
        return p.kind === 'lit' && p.ch.codePointAt(0) === lo
      })
      if (named) picks.push({ rank: 0x200000 + lo, cp: lo })
      return
    }
    picks.push(pick(lo, hi))
  })
  return picks.sort((a, b) => a.rank - b.rank).map((p) => String.fromCodePoint(p.cp))
}

// --- Segments ---------------------------------------------------------------

/** A kind of segment: which globs accept it, and one such segment. */
interface Profile {
  readonly accepted: ReadonlySet<string>
  readonly segment: string
}

/** A segment glob's matcher, with each state's epsilon closure. */
interface Glob {
  readonly matcher: SegmentMatcher
  readonly closures: readonly (readonly number[])[]
}

/** Sorted, so equal sets have equal keys. */
function sorted(states: Iterable<number>): number[] {
  return [...states].sort((a, b) => a - b)
}

/** Finds the kinds of segment that a set of segment globs tells apart. */
class Profiler {
  readonly #ci: boolean
  readonly #budget: Budget
  /** Each distinct segment glob, by its text. */
  readonly #globs = new Map<string, Glob>()
  readonly #memo = new Map<string, Profile[]>()

  constructor(ci: boolean, budget: Budget) {
    this.#ci = ci
    this.#budget = budget
  }

  #glob(matcher: SegmentMatcher): Glob {
    let glob = this.#globs.get(matcher.glob)
    if (glob === undefined) {
      glob = { matcher, closures: matcher.epsOut.map((_, s) => [...epsClosure(matcher, s)]) }
      this.#globs.set(matcher.glob, glob)
    }
    return glob
  }

  /**
   * One profile for each set of globs that some segment is accepted by, when an
   * `inner` glob is in the set. The segment is the shortest of its kind, and is
   * empty only when no other segment is of that kind.
   */
  profiles(inner: readonly SegmentMatcher[], outer: readonly SegmentMatcher[]): Profile[] {
    const texts = (ms: readonly SegmentMatcher[]): string[] => [...new Set(ms.map((m) => m.glob))]
    const innerTexts = texts(inner)
    const isInner = new Set(innerTexts)
    const outerTexts = texts(outer).filter((t) => !isInner.has(t))
    const key = JSON.stringify([innerTexts, outerTexts])
    let found = this.#memo.get(key)
    if (found === undefined) {
      const globs = new Map([...inner, ...outer].map((m) => [m.glob, this.#glob(m)]))
      found = this.#search(
        [...innerTexts, ...outerTexts].map((t) => globs.get(t)!),
        innerTexts.length,
      )
      this.#memo.set(key, found)
    }
    return found
  }

  /** The search behind {@link profiles}. The first `innerCount` of `globs` are the inner ones. */
  #search(globs: readonly Glob[], innerCount: number): Profile[] {
    // The globs' states get one numbering: glob `g`'s state `s` is `offsets[g] + s`.
    const offsets: number[] = []
    const edges: CharEdge[][] = []
    const closures: number[][] = []
    const acceptOf = new Map<number, string>()
    let innerStates = 0
    globs.forEach(({ matcher, closures: own }, g) => {
      const offset = edges.length
      offsets.push(offset)
      for (const out of matcher.charOut) {
        edges.push(out.map((e) => ({ ...e, to: offset + e.to })))
      }
      for (const c of own) closures.push(c.map((s) => offset + s))
      acceptOf.set(offset + matcher.accept, matcher.glob)
      if (g < innerCount) innerStates = edges.length
    })
    const accepted = (live: readonly number[]): Set<string> =>
      new Set(live.flatMap((s) => acceptOf.get(s) ?? []))
    const innerAccepts = (live: readonly number[]): boolean =>
      live.some((s) => s < innerStates && acceptOf.has(s))

    const start = sorted(new Set(globs.flatMap((g, i) => closures[offsets[i]! + g.matcher.start]!)))
    const visited = new Set<string>([start.join()])
    const queue: { live: number[]; text: string }[] = [{ live: start, text: '' }]
    const found = new Map<string, Profile>()
    const record = (live: readonly number[], segment: string): void => {
      if (!innerAccepts(live)) return
      const profile = { accepted: accepted(live), segment }
      const key = JSON.stringify([...profile.accepted])
      if (!found.has(key)) found.set(key, profile)
    }

    for (let head = 0; head < queue.length; head++) {
      const { live, text } = queue[head]!
      const atStart = head === 0
      if (!atStart) record(live, text)
      const takes = (e: CharEdge, ch: string): boolean =>
        !(atStart && ch === '.' && !e.dotAtStart) && testChar(e.pred, ch, this.#ci)
      const out = live.flatMap((s) => edges[s]!)
      const innerOut = live.filter((s) => s < innerStates).flatMap((s) => edges[s]!)
      const preds = out.map((e) => e.pred)
      for (const ch of representatives(preds, this.#ci)) {
        // With no inner glob left, no longer segment is of interest.
        this.#budget.spend(innerOut.length)
        if (!innerOut.some((e) => takes(e, ch))) continue
        this.#budget.spend(out.length)
        const next = new Set<number>()
        for (const e of out) {
          if (!takes(e, ch)) continue
          this.#budget.spend(closures[e.to]!.length)
          for (const t of closures[e.to]!) next.add(t)
        }
        const states = sorted(next)
        const key = states.join()
        if (visited.has(key)) continue
        visited.add(key)
        queue.push({ live: states, text: text + ch })
      }
    }
    record(start, '') // last, so another segment of the same kind is preferred
    return [...found.values()]
  }
}

// --- Paths ------------------------------------------------------------------

/**
 * The shortest path `inner` matches and none of `outers` does, or `null` when
 * every path `inner` matches is matched by one of them. It has at least one
 * segment, since `parse` reads no string as `[]`, so the answer agrees with the
 * root `matches`.
 */
export function missedPath(
  outers: readonly SeqNFA[],
  inner: SeqNFA,
  opts: Options | undefined,
): SegmentPattern | null {
  const budget = new Budget()
  const profiler = new Profiler(opts?.caseInsensitive ?? false, budget)
  // The patterns' states get one numbering, the inner pattern's first.
  const nfas = [inner, ...outers]
  const innerStates = inner.eps.length
  const accept = nfas.flatMap((n) => n.accept)
  const consume: { matcher: SegmentMatcher; to: number }[][] = []
  const closures: number[][] = []
  const starts: number[] = []
  for (const n of nfas) {
    const offset = consume.length
    starts.push(offset + n.start)
    for (const out of n.consume) consume.push(out.map((e) => ({ ...e, to: offset + e.to })))
    n.eps.forEach((_, s) => closures.push([...seqClosure(n, s)].map((t) => offset + t)))
  }

  interface Node {
    readonly live: number[]
    readonly prev: Node | null
    readonly segment: string
  }
  const start: Node = {
    live: sorted(new Set(starts.flatMap((s) => closures[s]!))),
    prev: null,
    segment: '',
  }
  // Not `start`: the same states after a segment are a path, and may accept.
  const visited = new Set<string>()
  const queue: Node[] = [start]

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!
    const accepting = node.live.filter((s) => accept[s])
    // `live` is sorted, so the inner pattern accepts when the first is one of its
    // states, and no outer one does when the last is too.
    if (node !== start && accepting.length > 0 && accepting[accepting.length - 1]! < innerStates) {
      const path: string[] = []
      for (let n = node; n.prev !== null; n = n.prev) path.push(n.segment)
      return path.reverse()
    }
    const innerEdges = node.live.filter((s) => s < innerStates).flatMap((s) => consume[s]!)
    const outerEdges = node.live.filter((s) => s >= innerStates).flatMap((s) => consume[s]!)
    const kinds = profiler.profiles(
      innerEdges.map((e) => e.matcher),
      outerEdges.map((e) => e.matcher),
    )
    // Where each glob leads, so a kind of segment visits only the globs that accept it.
    const targets = new Map<string, number[]>()
    for (const e of [...innerEdges, ...outerEdges]) {
      const to = targets.get(e.matcher.glob)
      if (to === undefined) targets.set(e.matcher.glob, [e.to])
      else to.push(e.to)
    }
    budget.spend(innerEdges.length + outerEdges.length)
    for (const { accepted, segment } of kinds) {
      const next = new Set<number>()
      for (const glob of accepted) {
        for (const to of targets.get(glob)!) {
          budget.spend(closures[to]!.length)
          for (const t of closures[to]!) next.add(t)
        }
      }
      const live = sorted(next)
      const key = live.join()
      if (visited.has(key)) continue
      visited.add(key)
      queue.push({ live, prev: node, segment })
    }
  }
  return null
}
