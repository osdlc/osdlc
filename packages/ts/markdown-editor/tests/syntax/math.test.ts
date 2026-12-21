/** Pure tree tests for the `mathSyntax` Lezer extension. */

import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { makeState } from '../helpers.ts'

interface Node {
  name: string
  from: number
  to: number
}

const MATH_NODES = new Set(['InlineMath', 'BlockMath', 'MathMark'])

function nodes(state: EditorState, names: ReadonlySet<string> = MATH_NODES): Node[] {
  const out: Node[] = []
  syntaxTree(state).iterate({
    enter(ref) {
      if (names.has(ref.name)) out.push({ name: ref.name, from: ref.from, to: ref.to })
    },
  })
  return out
}

function spans(state: EditorState, name: string): string[] {
  return nodes(state, new Set([name])).map((n) => state.sliceDoc(n.from, n.to))
}

describe('inline math', () => {
  test('a formula with subscripts parses as one InlineMath with marks', () => {
    const doc = 'The ratio $r = \\frac{p_1}{p_2}$ decides.'
    const state = makeState(doc)
    const from = doc.indexOf('$')
    const to = doc.lastIndexOf('$') + 1
    expect(nodes(state)).toEqual([
      { name: 'InlineMath', from, to },
      { name: 'MathMark', from, to: from + 1 },
      { name: 'MathMark', from: to - 1, to },
    ])
  })

  test('two prices in one sentence are not math', () => {
    const state = makeState('costs $5 and the pro plan costs $10 per month')
    expect(nodes(state)).toEqual([])
  })

  test('a lone price stays plain while a later real span parses', () => {
    const doc = 'a lone price like $7 stays plain text, while $x + y$ is math'
    const state = makeState(doc)
    expect(spans(state, 'InlineMath')).toEqual(['$x + y$'])
  })

  test('a space right after the opener fails the span', () => {
    expect(nodes(makeState('this $ is not math $ at all'))).toEqual([])
  })

  test('a space-preceded first closer fails the opener outright, no rescan', () => {
    // A later `$` (after `y`) would qualify, but the first candidate decides.
    expect(nodes(makeState('see $x $ y$ here'))).toEqual([])
  })

  test('adjacent spans stay separate', () => {
    expect(spans(makeState('both $a$ $b$ parse'), 'InlineMath')).toEqual(['$a$', '$b$'])
  })

  test('no newline inside inline math', () => {
    expect(nodes(makeState('open $a\nb$ close'))).toEqual([])
  })

  test('underscores inside math never become emphasis', () => {
    const state = makeState('pair $a_b$ and $c_d$ done')
    expect(spans(state, 'InlineMath')).toEqual(['$a_b$', '$c_d$'])
    expect(nodes(state, new Set(['Emphasis']))).toEqual([])
  })

  test('an escaped opener is consumed by Escape, not math', () => {
    // `\$` parses as an Escape element, so this `$` never opens a span.
    const state = makeState('pay \\$5 now $x$ later')
    expect(spans(state, 'InlineMath')).toEqual(['$x$'])
  })
})

describe('block math', () => {
  test('a single-line display pair parses as BlockMath with marks', () => {
    const doc = '$$x + y$$'
    const state = makeState(doc)
    expect(nodes(state)).toEqual([
      { name: 'BlockMath', from: 0, to: 9 },
      { name: 'MathMark', from: 0, to: 2 },
      { name: 'MathMark', from: 7, to: 9 },
    ])
  })

  test('a display pair may cross newlines within its paragraph', () => {
    const doc = 'before\n$$\nE = mc^2\n$$\nafter'
    const state = makeState(doc)
    expect(spans(state, 'BlockMath')).toEqual(['$$\nE = mc^2\n$$'])
  })

  test('an empty pair is not math', () => {
    expect(nodes(makeState('an empty $$$$ pair'))).toEqual([])
  })

  test('a whitespace-only pair is not math', () => {
    expect(nodes(makeState('blank $$   $$ pair'))).toEqual([])
  })

  test('a blank line ends the paragraph before the closer, so no BlockMath', () => {
    expect(spans(makeState('$$\nx\n\ny\n$$'), 'BlockMath')).toEqual([])
  })
})

describe('math never parses in code', () => {
  test('a code span keeps its dollars', () => {
    expect(nodes(makeState('use `$x + y$` verbatim'))).toEqual([])
  })

  test('a fenced code block keeps its dollars', () => {
    expect(nodes(makeState('```\n$$\nx + y\n$$\n$a$\n```'))).toEqual([])
  })
})

describe('the math.md corpus fixture', () => {
  async function fixtureState(): Promise<{ doc: string; state: EditorState }> {
    const doc = await readFile(new URL('../fixtures/corpus/math.md', import.meta.url), 'utf8')
    return { doc, state: makeState(doc) }
  }

  test('inline spans: the two ratios, the two symbols, x + y, and the a/b pair', async () => {
    const { state } = await fixtureState()
    expect(spans(state, 'InlineMath')).toEqual([
      '$r = \\frac{p_1}{p_2}$',
      '$r = 0.5$',
      '$p$',
      '$d$',
      '$x + y$',
      '$a$',
      '$b$',
    ])
  })

  test('display blocks: the two derivations plus the two edge-case pairs', async () => {
    const { state } = await fixtureState()
    const blocks = spans(state, 'BlockMath')
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toContain('C = \\sum')
    expect(blocks[1]).toContain('\\begin{aligned}')
    expect(blocks[2]).toBe('$$x + y$$')
    expect(blocks[3]).toBe('$$x^2 + y^2 = z^2$$')
  })

  test('the price sentence carries no math nodes', async () => {
    const { doc, state } = await fixtureState()
    const from = doc.indexOf('The basic plan')
    const to = doc.indexOf('is math.') + 'is math.'.length
    const inside = nodes(state).filter((n) => n.from >= from && n.to <= to)
    expect(inside).toEqual([])
  })
})
