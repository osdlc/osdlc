import { describe, expect, test } from 'vitest'
import { type CodeRules, stripCode, stripCodeWith } from '../src/index.ts'

const BOTH: CodeRules[] = ['commonmark', 'skill-export']

/** Whether the span the backtick at the start of `text` opens closes. */
function spanCloses(text: string, rules: CodeRules): boolean {
  return stripCodeWith(text, rules).startsWith(' ')
}

describe('stripCode', () => {
  test('a fence becomes spaces and keeps its newlines', () => {
    expect(stripCode('a\n```\nhidden\n```\nb\n')).toBe('a\n   \n      \n   \nb\n')
  })

  test('an inline span becomes spaces', () => {
    expect(stripCode('a `x` b')).toBe('a     b')
  })

  test('an unterminated inline backtick is left alone', () => {
    expect(stripCode('a `x b')).toBe('a `x b')
  })

  test('the code point count is kept exactly', () => {
    for (const rules of BOTH) {
      for (const src of [
        '`é` after',
        '```\nsanté\n```\n',
        '~~~\nsanté\n',
        '``a ` é``',
        '`😀` after',
        'plain text',
        'a `x` b `y`',
      ]) {
        expect(Array.from(stripCodeWith(src, rules)).length).toBe(Array.from(src).length)
      }
    }
  })

  test('a fence closes only on its own character at its length or more', () => {
    const src = '````\n```\n~~~~~\nx\n`````\ny'
    expect(stripCode(src)).toBe('    \n   \n     \n \n     \ny')
    expect(stripCodeWith(src, 'skill-export')).toBe('    \n   \n     \n \n     \ny')
  })

  test('a span does not cross a blank line or a fence line', () => {
    for (const rules of BOTH) {
      expect(spanCloses('`a\nb`', rules)).toBe(true)
      expect(spanCloses('`a\n\nb`', rules)).toBe(false)
      expect(spanCloses('`a\n```\nb`', rules)).toBe(false)
    }
  })

  test('block starts end a commonmark span only', () => {
    for (const next of [
      '# h',
      '###### h',
      '===',
      '***',
      '_ _ _',
      '> q',
      '- i',
      '  * i',
      '    + nested',
      '1. i',
      '12) i',
    ]) {
      const src = `\`a\n${next}\nb\``
      expect(spanCloses(src, 'commonmark')).toBe(false)
      expect(spanCloses(src, 'skill-export')).toBe(true)
    }
    for (const next of ['#hashtag', '####### seven', '-dash', '1.5 kg', '    # indented']) {
      expect(spanCloses(`\`a\n${next}\nb\``, 'commonmark')).toBe(true)
    }
  })

  test('commonmark closes a span only on a run of its own length', () => {
    expect(stripCode('`a``b')).toBe('`a``b')
    expect(stripCodeWith('`a``b', 'skill-export')).toBe('   `b')
  })

  // A quadratic pass takes tens of seconds on these inputs; a linear one takes
  // well under a second, even on a loaded machine. The bound is that wide on
  // purpose: it catches the shape of the cost, not a slowdown.
  test('a pass is linear on long lines and unclosed runs', () => {
    const longLine = '`a` [[x]] '.repeat(200_000)
    const unclosed = (lengths: number[]): string =>
      lengths.map((n) => `x ${'`'.repeat(n)} text\n`).join('')
    const rising = unclosed(Array.from({ length: 2000 }, (_, i) => i + 1))
    const falling = unclosed(Array.from({ length: 2000 }, (_, i) => 2000 - i))
    for (const rules of BOTH) {
      for (const text of [longLine, rising, falling]) {
        const started = performance.now()
        const out = stripCodeWith(text, rules)
        const elapsed = performance.now() - started
        expect(out.length).toBe(text.length)
        expect(elapsed).toBeLessThan(10_000)
      }
    }
  }, 120_000)
})

describe('container blocks', () => {
  // The cases for fences in containers are in the shared suite.
  test("'skill-export' knows no containers and 'none' finds no code", () => {
    const text = '- ```\n  [[a]]\n  ```\n[[b]]'
    expect(stripCodeWith(text, 'none')).toBe(text)
    expect(stripCodeWith(text, 'skill-export')).toBe('- ```\n  [[a]]\n     \n     ')
  })
})

describe('a line of list markers', () => {
  // Three or more of one marker alone on a line are a thematic break, so the
  // fence after it is in no list item, and an unclosed one runs to the end.
  // Otherwise the fence is in the item, and ends with it.
  test('is a thematic break only when it is three or more of one marker', () => {
    for (const line of ['- - -', '* * *', '- - -\t', '-  -\t-']) {
      expect(stripCode(`${line}\n  \`\`\`\n[[b]]`)).not.toContain('[[b]]')
    }
    for (const line of ['- -', '- - *', '* - - x', '- - - x', '+ + +']) {
      expect(stripCode(`${line}\n  \`\`\`\n[[b]]`)).toContain('[[b]]')
    }
  })

  test('a block quote line with no text goes on with the items in the quote', () => {
    const fence = '> - - x\n>     ```\n'
    expect(stripCode(`${fence}>\n>     [[a]]\n> [[b]]`)).toMatch(/^[^[]*\[\[b\]\]$/)
    // The inner quote ends at a line without its marker, and its fence too.
    expect(stripCode('> - > - ```\n>\n>   >   [[a]]')).toContain('[[a]]')
  })

  test('a break after other markers is read from its own run', () => {
    // `* * *` is a break in the `-` item, so the fence is in that item only.
    expect(stripCode('- * * *\n    ```\n  [[a]]')).not.toContain('[[a]]')
  })

  test('a block quote that has ended no longer ends a list', () => {
    for (const text of ['> x\n\n- ```\n\n  [[a]]', '> > x\n> - ```\n>\n>   [[a]]']) {
      expect(stripCode(text)).not.toContain('[[a]]')
    }
  })
})

describe('table rows', () => {
  test("'skill-export' reads a row as any line", () => {
    expect(stripCodeWith('| `a | [[x]] | b` |', 'skill-export')).toBe('|                 |')
  })
})
