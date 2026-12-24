import { describe, expect, test } from 'vitest'

import { scanFile, type ScannedLine } from '../src/index.ts'

/** `kind` or `kind:reason` per line, for compact expectations. */
function kinds(path: string, text: string, role?: Parameters<typeof scanFile>[2]): string[] {
  return scanFile(path, text, role).lines.map((l: ScannedLine) =>
    l.reason ? `${l.kind}:${l.reason}` : l.kind,
  )
}

const lines = (...ls: string[]) => `${ls.join('\n')}\n`

describe('TypeScript', () => {
  test('comments, doc comments, code, blank', () => {
    expect(
      kinds(
        'a.ts',
        lines(
          '/**',
          ' * A doc comment.',
          ' */',
          'export const a = 1 // trailing comment',
          '',
          '// a line comment',
          '/* a block */ const b = 2',
          'const c = 3 /* after */',
          '/**/',
          '#field = 1',
        ),
      ),
    ).toEqual([
      'doc',
      'doc',
      'doc',
      'logic',
      'blank',
      'comment',
      'logic',
      'logic',
      'comment',
      'logic',
    ])
  })

  test('comment openers inside strings are code', () => {
    expect(
      kinds(
        'a.ts',
        lines(
          "const url = 'https://example.com' // real comment",
          "const glob = '**/*.ts'",
          'const t = `line one',
          '// inside a template literal',
          '/* still inside */ `',
          'const s = "a \\" // still a string"',
        ),
      ),
    ).toEqual(['logic', 'logic', 'logic', 'logic', 'logic', 'logic'])
  })

  test('a stray quote does not swallow the following lines', () => {
    expect(kinds('a.ts', lines("const re = /'/", '// comment'))).toEqual(['logic', 'comment'])
  })

  test('delimiter-only lines are boilerplate; comment markers are not', () => {
    expect(
      kinds(
        'a.ts',
        lines(
          'function f() {',
          '  return [',
          '    1,',
          '  ];',
          '}',
          'f(() => {',
          '})',
          '},',
          '});',
          '} // end',
        ),
      ),
    ).toEqual([
      'logic',
      'logic',
      'logic',
      'boilerplate:delimiter',
      'boilerplate:delimiter',
      'logic',
      'boilerplate:delimiter',
      'boilerplate:delimiter',
      'boilerplate:delimiter',
      'boilerplate:delimiter',
    ])
  })

  test('imports and re-exports, single and multi-line; a local export list is not', () => {
    expect(
      kinds(
        'a.ts',
        lines(
          "import { a } from './a.ts'",
          'import {',
          '  b,',
          '  c,',
          "} from './b.ts'",
          "import './side-effect.ts'",
          "import type { T } from './t.ts'",
          "export * from './all.ts'",
          'export {',
          '  d,',
          "} from './d.ts'",
          'export { a, b }',
          "const m = await import('./lazy.ts')",
        ),
      ),
    ).toEqual([
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'logic',
      'logic',
    ])
  })

  test('licence header and shebang', () => {
    expect(
      kinds(
        'cli.ts',
        lines(
          '#!/usr/bin/env node',
          '// SPDX-License-Identifier: MIT',
          '// Copyright 2026 Someone',
          '',
          '// an ordinary comment',
          'run()',
        ),
      ),
    ).toEqual([
      'boilerplate:shebang',
      'boilerplate:license',
      'boilerplate:license',
      'blank',
      'comment',
      'logic',
    ])
  })
})

describe('Rust', () => {
  test('attributes are code; /// and //! are doc; block comments nest', () => {
    expect(
      kinds(
        'lib.rs',
        lines(
          '//! Crate docs.',
          '#![allow(dead_code)]',
          'use std::fmt;',
          'use std::{',
          '    io,',
          '};',
          'mod parse;',
          '/// A struct.',
          '#[derive(Debug, Clone)]',
          'struct S;',
          '/* outer /* inner */ still outer */',
          '/* open',
          '/* nested */',
          'closed */ fn f() {}',
          'let s = r#"// not a comment"#;',
        ),
      ),
    ).toEqual([
      'doc',
      'logic',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'doc',
      'logic',
      'logic',
      'comment',
      'comment',
      'comment',
      'logic',
      'logic',
    ])
  })
})

describe('Python', () => {
  test('# comments, docstrings, imports', () => {
    expect(
      kinds(
        'm.py',
        lines(
          '"""Module docstring.',
          '',
          'More."""',
          'from x import (',
          '    a,',
          ')',
          'import os',
          '# a comment',
          'x = """not a docstring"""',
        ),
      ),
    ).toEqual([
      'doc',
      'blank',
      'doc',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'boilerplate:import',
      'comment',
      'logic',
    ])
  })
})

describe('other languages', () => {
  test.each([
    [
      's.css',
      lines('/* comment */', 'body { margin: 0 }', '@import "x.css";'),
      ['comment', 'logic', 'boilerplate:import'],
    ],
    ['u.css', lines('a { background: url(https://x/y.png) }'), ['logic']],
    ['q.sql', lines('-- comment', 'select 1;'), ['comment', 'logic']],
    [
      'c.yaml',
      lines('# comment', 'key: value # trailing', "url: 'http://x#y'"),
      ['comment', 'logic', 'logic'],
    ],
    ['c.toml', lines('# comment', 'a = 1'), ['comment', 'logic']],
    ['i.html', lines('<!-- comment -->', '<p>hi</p>'), ['comment', 'logic']],
    [
      'd.json',
      lines('{', '  "a": "//"', '}'),
      ['boilerplate:delimiter', 'logic', 'boilerplate:delimiter'],
    ],
    [
      'main.go',
      lines('package main', 'import (', '\t"fmt"', ')', '// c', 'func main() {}'),
      [
        'boilerplate:import',
        'boilerplate:import',
        'boilerplate:import',
        'boilerplate:import',
        'comment',
        'logic',
      ],
    ],
    [
      'run.sh',
      lines('#!/bin/sh', '# comment', 'echo "# not a comment"'),
      ['boilerplate:shebang', 'comment', 'logic'],
    ],
  ])('%s', (path, text, expected) => {
    expect(kinds(path, text)).toEqual(expected)
  })
})

describe('prose, instructions and fallback', () => {
  test('markdown is doc; as instructions it is logic', () => {
    expect(kinds('README.md', lines('# Title', '', 'text'))).toEqual(['doc', 'blank', 'doc'])
    expect(kinds('SKILL.md', lines('# Skill', '', 'Do this.'), { role: 'instructions' })).toEqual([
      'logic',
      'blank',
      'logic',
    ])
  })

  test('an unknown language falls back to the one-line heuristic with a note', () => {
    const r = scanFile('notes.unknownext', lines('// x', 'y', ''))
    expect(r.scanner).toBe('heuristic')
    expect(r.note).toMatch(/heuristic/)
    expect(r.lines.map((l) => l.kind)).toEqual(['logic', 'logic', 'blank'])
  })

  test('a #! line names the language of an extensionless script', () => {
    expect(scanFile('bin/tool', lines('#!/usr/bin/env python3', '# c', 'x = 1')).scanner).toBe(
      'table',
    )
  })

  test('empty text is no lines; a final newline does not add one; CRLF is handled', () => {
    expect(scanFile('a.ts', '').lines).toEqual([])
    expect(kinds('a.ts', 'x')).toEqual(['logic'])
    expect(kinds('a.ts', '// c\r\nconst a = 1\r\n\r\n}\r\n')).toEqual([
      'comment',
      'logic',
      'blank',
      'boilerplate:delimiter',
    ])
  })
})
