/**
 * Inputs that made an earlier version quadratic: nested list items on one
 * line, where each marker rescanned the rest of the line for a thematic
 * break, and blank lines after them, which each walked every open item. The
 * work a paragraph does when it closes (definitions, setext underlines, table
 * lookahead) is timed too. A
 * quadratic pass takes tens of seconds on the largest size; a linear one takes
 * well under a second, even on a loaded machine. The bound is that wide on
 * purpose: it catches the shape of the cost, not a slowdown. The Rust crate's
 * `tests/linear.rs` runs the same inputs.
 */
import { expect, test } from 'vitest'

import { classifyLines } from '../src/index.ts'

const SIZES = [25_000, 50_000, 100_000]
const BOUND_MS = 10_000

function timed(run: () => void): number {
  const started = performance.now()
  run()
  return performance.now() - started
}

function inputs(n: number): [string, string][] {
  return [
    ['nested items on one line', `${'- '.repeat(n)}x`],
    ['nested items of another bullet', `${'* '.repeat(n)}x`],
    ['nested items, then blank lines', `${'- '.repeat(n)}x\n${'\n'.repeat(n)}`],
    [
      'indented nested items',
      Array.from({ length: n / 20 }, (_, i) => `${'  '.repeat(i)}- a`).join('\n'),
    ],
    ['nested quotes and items, then blank lines', `${'> - '.repeat(n / 4)}x\n${'\n'.repeat(n)}`],
    ['definitions, then a setext underline', `${'[a]: /u\n'.repeat(n)}x\n===\n`],
    ['setext underlines after definitions', '[a]: /u\n=\n'.repeat(n / 2)],
    ['a long paragraph, then a delimiter row', `${'a\n'.repeat(n)}|-|\n`],
    ['delimiter rows that do not match the header', `a\n${'-|-|-\n'.repeat(n)}`],
    ['a label that never closes', `[${'x\n'.repeat(n)}`],
  ]
}

for (const [name] of inputs(1)) {
  test(`${name} is linear`, () => {
    for (const n of SIZES) {
      const source = inputs(n).find(([k]) => k === name)![1]
      let lines = 0
      const elapsed = timed(() => (lines = classifyLines(source).length))
      expect(lines).toBeGreaterThan(0)
      expect(elapsed).toBeLessThan(BOUND_MS)
    }
  }, 120_000)
}
