/**
 * The string half of in-document find.
 *
 * Only the matcher is covered here. The other half of `mdFindText.ts` walks a
 * rendered document: the walker and the block boundary are exercised through
 * `useMarkdownFind`'s reading engine in `tests/useMarkdownFind.test.ts`, and
 * those plus the chrome skip list end to end against the renderer's real
 * output by a browser test in the host app.
 *
 * The `agrees with CodeMirror on what matches` block is the one that keeps the
 * feature's headline true. Each case there was checked against
 * `@codemirror/search`'s own `SearchCursor` at the version in the lockfile; if
 * one of them starts failing, the two engines have drifted and a reader can
 * tell which mode they are in by what find can no longer see.
 */

import { describe, expect, test } from 'vitest'
import { mdFindMatches, mdFoldForFind, MD_FIND_MAX_MATCHES } from '../app/utils/mdFindText'

/** Just the start offsets, for the cases where the length is not the point. */
function starts(haystack: string, needle: string, limit?: number): number[] {
  return mdFindMatches(haystack, needle, limit).map((match) => match.start)
}

describe('mdFindMatches', () => {
  test('finds every occurrence, in document order', () => {
    expect(starts('one two one two one', 'one')).toEqual([0, 8, 16])
  })

  test('reports the length as well as the start', () => {
    expect(mdFindMatches('a findme b', 'findme')).toEqual([{ start: 2, length: 6 }])
  })

  test('is case-insensitive in both directions', () => {
    expect(starts('Alpha alpha ALPHA', 'alpha')).toEqual([0, 6, 12])
    expect(starts('alpha ALPHA', 'ALPHA')).toEqual([0, 6])
  })

  test('matches are non-overlapping', () => {
    expect(starts('aaaa', 'aa')).toEqual([0, 2])
    expect(starts('aaa', 'aa')).toEqual([0])
  })

  test('an empty needle or haystack has no matches', () => {
    expect(starts('anything', '')).toEqual([])
    expect(starts('', 'anything')).toEqual([])
  })

  test('a needle longer than the haystack has no matches', () => {
    expect(starts('ab', 'abc')).toEqual([])
  })

  test('the query is literal — no regexp metacharacters', () => {
    expect(starts('a.c abc axc', 'a.c')).toEqual([0])
    expect(starts('a+b aab', 'a+b')).toEqual([0])
    expect(starts('[x] y', '[x]')).toEqual([0])
  })

  test('whitespace and punctuation are ordinary characters', () => {
    expect(starts('end. Start', 'end. start')).toEqual([0])
    expect(starts('end.Start', 'end. start')).toEqual([])
  })

  test('stops at the limit', () => {
    expect(starts('xxxxx', 'x', 2)).toEqual([0, 1])
    expect(starts('xxxxx', 'x', 0)).toEqual([])
    expect(starts('xxxxx', 'x', -1)).toEqual([])
  })

  test('the default limit is MD_FIND_MAX_MATCHES', () => {
    expect(mdFindMatches('x'.repeat(MD_FIND_MAX_MATCHES + 10), 'x').length).toBe(
      MD_FIND_MAX_MATCHES,
    )
  })
})

describe('offsets survive a fold that changes length', () => {
  // `İ` (U+0130) folds to two units, so every offset after it in a naive
  // lowercased copy is shifted by one — and a highlight built from one lands a
  // character late for the whole rest of the document.
  test('a match after a drifting character still indexes the original string', () => {
    const haystack = 'İstanbul and Ankara'
    expect(starts(haystack, 'Ankara')).toEqual([haystack.indexOf('Ankara')])
  })

  test('several drifting characters keep accumulating correctly', () => {
    const haystack = 'İ İ İ target'
    expect(starts(haystack, 'target')).toEqual([haystack.indexOf('target')])
  })

  test('a match is widened to cover the whole character it lands inside', () => {
    // `café` folds to five units — `cafe` plus a combining acute — so the
    // query `cafe` matches only the first four of them. Those four came from
    // four original characters, the last being `é`, and the reported match
    // has to cover all of `é`: widen it and the highlight paints `café`,
    // report the folded end and it paints `caf` beside a bare accent.
    const haystack = 'a café here'
    expect(mdFindMatches(haystack, 'cafe')).toEqual([{ start: 2, length: 4 }])
    expect(haystack.slice(2, 6)).toBe('café')
  })

  test('a needle that itself drifts is folded the same way', () => {
    expect(starts('a İ b', 'İ')).toEqual([2])
  })
})

describe('agrees with CodeMirror on what matches', () => {
  test('a non-breaking space is an ordinary space', () => {
    // The one that actually bites: `&nbsp;` in a document renders as U+00A0
    // in a text node, and a reader typing a normal space would otherwise find
    // nothing where they can plainly see the phrase.
    expect(starts('a b', 'a b')).toEqual([0])
    expect(starts('a b', 'a b')).toEqual([0])
  })

  test('a ligature is its letters', () => {
    expect(starts('the ﬁle', 'file')).toEqual([4])
  })

  test('a full-width letter is its ASCII letter', () => {
    expect(starts('ＡBC', 'abc')).toEqual([0])
  })

  test('an accent decomposes, so the base letters match', () => {
    expect(starts('café', 'cafe')).toEqual([0])
  })

  test('a character that folds to several matching units is one match', () => {
    // `…` folds to `...` and `ﬃ` to `ffi`; every folded unit matches, but they
    // all widen back to the one source character. `SearchCursor` resumes
    // after that character, so it reports it once — and so must this.
    expect(mdFindMatches('Wait… what.', '.')).toEqual([
      { start: 4, length: 1 },
      { start: 10, length: 1 },
    ])
    expect(mdFindMatches('ﬃ', 'f')).toEqual([{ start: 0, length: 1 }])
  })

  test("and inherits the cursor's misses too", () => {
    // NFKD turns `İ` into `I` + a combining dot, which `istanbul` does not
    // have. `SearchCursor` misses this exactly the same way. Pinned as a
    // miss on purpose: "fix" it in reading mode alone and the two engines
    // disagree, which is the thing this whole fold exists to prevent.
    expect(starts('İstanbul', 'istanbul')).toEqual([])
  })
})

describe('mdFoldForFind', () => {
  test('takes the mapless fast path for ordinary text', () => {
    const folded = mdFoldForFind('Ordinary Prose, 123.')
    expect(folded.folded).toBe('ordinary prose, 123.')
    // No map at all: a folded offset IS an original offset.
    expect(folded.starts).toBeNull()
    expect(folded.ends).toBeNull()
  })

  test('builds an exact map once the fast path is off the table', () => {
    const folded = mdFoldForFind('abİc')
    expect(folded.starts).not.toBeNull()
    // The 1:1 characters map to themselves; they are in the map only because
    // something later in the string put the whole document on the mapped path.
    expect(folded.starts![0]).toBe(0)
    expect(folded.starts![1]).toBe(1)
    // Both units `İ` produced point back at the one character that made them.
    expect(folded.starts![2]).toBe(2)
    expect(folded.starts![3]).toBe(2)
    expect(folded.ends![2]).toBe(3)
    expect(folded.ends![3]).toBe(3)
  })

  test('a final sigma is folded in context, not per whole string', () => {
    // `Σ` lowercases to `ς` at the end of a word and `σ` inside one, which is
    // why the whole-string fast path refuses to run when one is present.
    // Folding code point by code point always gives `σ`, which is what
    // `SearchCursor` compares against.
    expect(mdFoldForFind('ΑΣ').folded).toBe('ασ')
    expect(starts('ΑΣ', 'ασ')).toEqual([0])
  })

  test('surrogate pairs are one character, not two', () => {
    const haystack = 'a 😀 b'
    expect(starts(haystack, '😀')).toEqual([2])
    expect(mdFindMatches(haystack, '😀')[0]!.length).toBe(2)
  })
})
