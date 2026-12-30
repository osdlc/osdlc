/**
 * Inputs that made an earlier scan quadratic. A quadratic pass takes tens of
 * seconds on the largest size; a linear one takes well under a second, even
 * on a loaded machine. The bound is that wide on purpose: it catches the shape
 * of the cost, not a slowdown.
 */
import { expect, test } from 'vitest'
import { bodyLinksSpanned, linkDefinitions, parseInner, stripCodeWith } from '../src/index.ts'

const SIZES = [25_000, 50_000, 100_000]
const BOUND_MS = 10_000

function timed(run: () => void): number {
  const started = performance.now()
  run()
  return performance.now() - started
}

test('parseInner is linear in whitespace runs', () => {
  for (const n of SIZES) {
    const spaces = ' '.repeat(n)
    const inner = `${spaces}a${spaces}a${spaces}#h${spaces}h|b${spaces}b${spaces}`
    const elapsed = timed(() => expect(parseInner(inner, false)?.target).toBe(`a${spaces}a`))
    expect(elapsed).toBeLessThan(BOUND_MS)
  }
}, 120_000)

test('linkDefinitions is linear in lines, markers and hidden ranges', () => {
  for (const n of SIZES) {
    for (const [body, found] of [
      ['[a]: b.md\n'.repeat(n), n],
      ['`c`\n[a]: b.md\n'.repeat(n), n],
      [`${'- '.repeat(n)}[a]: b.md`, 1],
      [`${'1. '.repeat(n)}[a]: b.md`, 1],
      ['[a'.repeat(n) + ']:', 0],
      [`[a]: ${'('.repeat(n)}`, 0],
    ] as const) {
      const elapsed = timed(() => expect(linkDefinitions(body)).toHaveLength(found))
      expect(elapsed).toBeLessThan(BOUND_MS)
    }
  }
}, 120_000)

test('bodyLinksSpanned is linear in link attempts, failed or not', () => {
  for (const n of SIZES) {
    const spaces = ' '.repeat(n)
    for (const [body, links] of [
      ['[](a'.repeat(n), 0],
      [`${'[](a'.repeat(n)})`, 0],
      [`${'[](a:'.repeat(n)}.md)`, 0],
      [`${'[](a/'.repeat(n)}.x)`, 0],
      [`[[${spaces}x${spaces}x${spaces}]]`, 1],
      ['[[a]] '.repeat(n), n],
      ['['.repeat(n), 0],
      ['[[a]'.repeat(n), 0],
      ['[a]'.repeat(n), 0],
      ['$x '.repeat(n), 0],
      ['<a:'.repeat(n), 0],
      ['- x\n  '.repeat(n), 0],
      ['[a'.repeat(n) + '](x'.repeat(n), 0],
      ['a <!-- '.repeat(n), 0],
      ['](a'.repeat(n), 0],
      ['[](a "'.repeat(n), 0],
      ["[](a '".repeat(n), 0],
      ['[](a ('.repeat(n), 0],
      ['[](<a '.repeat(n), 0],
      ['[](a('.repeat(n), 0],
      ['[](a '.repeat(n) + '"'.repeat(n), 0],
      ['$a$ [[x]] $$b$$ '.repeat(n), n],
      ['`a` [[x]] '.repeat(n), n],
    ] as const) {
      const elapsed = timed(() => expect(bodyLinksSpanned(body)).toHaveLength(links))
      expect(elapsed).toBeLessThan(BOUND_MS)
    }
  }
}, 600_000)

test('container blocks and table rows are linear', () => {
  for (const n of SIZES) {
    for (const body of [
      // A deep chain of list items and block quotes, then blank and indented lines under it.
      `${'- > '.repeat(n / 5)}x\n${'\n    y\n'.repeat(n / 5)}`,
      `${'> '.repeat(n)}x\n${'> text\n'.repeat(n / 2)}`,
      // A fence opener in every item of a list, never closed.
      '- ```\n  a\n'.repeat(n / 5),
      // List items nested on one line that is not a thematic break.
      `${'- '.repeat(n)}x`,
      `${'* '.repeat(n)}x`,
      // The same, then lines that go on with the paragraph.
      `${'- '.repeat(n)}x\n${'y\n'.repeat(n)}`,
      // Bare block quote lines, each inside every item of a deep list.
      `> ${'- '.repeat(n)}x\n${'>\n'.repeat(n)}`,
      // A table row of many cells, each holding an unclosed run.
      `| ${'`a | '.repeat(n)}|\n`,
      // Backslashes before pipes and before bangs.
      `| ${'\\'.repeat(n)}| \`a\n${'\\'.repeat(n)}![[x]]`,
    ]) {
      const elapsed = timed(() => {
        expect(stripCodeWith(body, 'commonmark')).toHaveLength(body.length)
        bodyLinksSpanned(body)
      })
      expect(elapsed).toBeLessThan(BOUND_MS)
    }
  }
}, 600_000)
