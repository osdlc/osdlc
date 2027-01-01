/**
 * `setPath` and `unsetPath` on text that is a JSON object. Each case asserts
 * the exact output text: an edit may change only the edited value, and the
 * comma or line that belongs to it.
 */

import { describe, expect, test } from 'vitest'

import { reconcileYaml, rewriteMigrated, setPath, unsetPath } from '../src/edit.ts'

/** Hand-spaced on purpose: none of it may move. */
const FIXTURE = `{
  "targets":   ["~/dev", "~/work"],

  "plugins": {
    "cargo": { "enabled": true,  "idleHours": 24 },
    "node": {
      "idleHours": 1.0
    }
  },
  "big": 12345678901234567890,
  "text": "a: {b}, \\u0041\\n"
}
`

describe('setPath on JSON', () => {
  test('a value is replaced in place', () => {
    expect(setPath(FIXTURE, ['plugins', 'node', 'idleHours'], 8)).toBe(FIXTURE.replace('1.0', '8'))
    expect(setPath(FIXTURE, ['plugins', 'cargo', 'idleHours'], 8)).toBe(FIXTURE.replace('24', '8'))
  })

  test('a list is written one item to a line, at the indent of its key', () => {
    expect(setPath(FIXTURE, ['targets'], ['~/dev'])).toBe(
      FIXTURE.replace('["~/dev", "~/work"]', '[\n    "~/dev"\n  ]'),
    )
  })

  test('a new key goes after the last one of its object', () => {
    expect(setPath(FIXTURE, ['plugins', 'node', 'enabled'], false)).toBe(
      FIXTURE.replace('1.0\n', '1.0,\n      "enabled": false\n'),
    )
    expect(setPath(FIXTURE, ['ignore'], [])).toBe(
      FIXTURE.replace('\\n"\n}', '\\n",\n  "ignore": []\n}'),
    )
  })

  test('a new key in an object on one line stays on that line', () => {
    expect(setPath(FIXTURE, ['plugins', 'cargo', 'keep'], ['a', 'b'])).toBe(
      FIXTURE.replace('24 }', '24, "keep": ["a", "b"] }'),
    )
    expect(setPath('{"a":1}', ['b', 'c'], [1, '": ,'])).toBe('{"a":1,"b":{"c":[1,"\\": ,"]}}')
    expect(setPath('{"a": 1}', ['b', 'c'], [1, '": ,'])).toBe('{"a": 1, "b": {"c": [1, "\\": ,"]}}')
  })

  test('missing parents are added', () => {
    expect(setPath(FIXTURE, ['plugins', 'docker', 'idleHours'], 2)).toBe(
      FIXTURE.replace('    }\n  },', '    },\n    "docker": {\n      "idleHours": 2\n    }\n  },'),
    )
  })

  test('a parent that is empty, or not an object, becomes one', () => {
    for (const old of ['{}', '{\n  }', 'null', '3', '["x"]']) {
      expect(setPath(`{\n  "a": ${old}\n}\n`, ['a', 'b'], 1)).toBe(
        '{\n  "a": {\n    "b": 1\n  }\n}\n',
      )
    }
  })

  test('an empty object is opened with two spaces, as a new file is', () => {
    expect(setPath('{}\n', ['a', 'b'], ['x'])).toBe(
      '{\n  "a": {\n    "b": [\n      "x"\n    ]\n  }\n}\n',
    )
    expect(setPath('{}', ['a'], 1)).toBe('{\n  "a": 1\n}')
  })

  test('tabs and CRLF are kept', () => {
    expect(setPath('{\r\n\t"a": {\r\n\t\t"b": 1\r\n\t}\r\n}\r\n', ['a', 'c'], [1])).toBe(
      '{\r\n\t"a": {\r\n\t\t"b": 1,\r\n\t\t"c": [\r\n\t\t\t1\r\n\t\t]\r\n\t}\r\n}\r\n',
    )
  })

  test('the value a key already has changes nothing', () => {
    expect(setPath(FIXTURE, ['targets'], ['~/dev', '~/work'])).toBe(FIXTURE)
    expect(setPath(FIXTURE, ['plugins', 'node', 'idleHours'], 1)).toBe(FIXTURE)
  })

  test('numbers JavaScript cannot hold stay as written', () => {
    const text = '{"a": 1e400, "b": 0.10000000000000000000001, "c": 1}'
    expect(setPath(text, ['c'], 2)).toBe(text.replace('"c": 1', '"c": 2'))
  })

  test('keys are matched as JSON reads them', () => {
    expect(setPath('{"\\u0061\\/": 1}', ['a/'], 2)).toBe('{"\\u0061\\/": 2}')
    expect(setPath('{"<<": {"x": 1}}', ['<<', 'x'], 2)).toBe('{"<<": {"x": 2}}')
    const out = setPath('{"a": 1}', ['__proto__', 'b'], 2)
    expect(out).toBe('{"a": 1, "__proto__": {"b": 2}}')
    expect(setPath(out, ['__proto__', 'b'], 3)).toBe('{"a": 1, "__proto__": {"b": 3}}')
  })

  test('a value JSON cannot hold throws', () => {
    const values = [undefined, NaN, Infinity, 1n, { a: undefined }, [NaN], new Date(0), new Map()]
    for (const value of values) {
      expect(() => setPath(FIXTURE, ['a'], value)).toThrow("cannot set 'a'")
    }
  })

  test('a key written twice throws, as in YAML', () => {
    expect(() => setPath('{"a": 1, "a": 2}', ['a'], 3)).toThrow('Map keys must be unique')
    expect(() => unsetPath('{"a": 1, "a": 2}', ['a'])).toThrow(
      /^Map keys must be unique at line 1, column 10$/,
    )
  })

  test('an empty path and an empty segment throw', () => {
    expect(() => setPath('{}', [], 1)).toThrow('invalid key path')
    expect(() => unsetPath('{}', ['a', ''])).toThrow('invalid key path')
  })

  test('a flow mapping that is not JSON is still refused', () => {
    for (const text of ['{a: 1}', '{"a": 1,}', '{"a": 1} # note\n']) {
      expect(() => setPath(text, ['b'], 2)).toThrow()
    }
  })
})

describe('unsetPath on JSON', () => {
  const LINES = '{\n  "a": 1,\n\n  "b": {"c": 2},\n  "d": 3\n}\n'

  test('the first, a middle and the last key go with their comma and line', () => {
    expect(unsetPath(LINES, ['a'])).toBe('{\n  "b": {"c": 2},\n  "d": 3\n}\n')
    expect(unsetPath(LINES, ['b'])).toBe('{\n  "a": 1,\n\n  "d": 3\n}\n')
    expect(unsetPath(LINES, ['d'])).toBe('{\n  "a": 1,\n\n  "b": {"c": 2}\n}\n')
  })

  test('on one line too', () => {
    const line = '{ "a": 1, "b": 2, "c": 3 }'
    expect(unsetPath(line, ['a'])).toBe('{ "b": 2, "c": 3 }')
    expect(unsetPath(line, ['b'])).toBe('{ "a": 1, "c": 3 }')
    expect(unsetPath(line, ['c'])).toBe('{ "a": 1, "b": 2 }')
  })

  test('a parent left empty goes too; the outermost object stays', () => {
    expect(unsetPath(LINES, ['b', 'c'])).toBe(unsetPath(LINES, ['b']))
    expect(
      unsetPath('{\n  "a": {\n    "b": {\n      "c": 1\n    }\n  }\n}\n', ['a', 'b', 'c']),
    ).toBe('{}\n')
  })

  test('a path that was never set changes nothing', () => {
    for (const path of [['x'], ['a', 'x'], ['b', 'x'], ['constructor']]) {
      expect(unsetPath(LINES, path)).toBe(LINES)
    }
    expect(unsetPath('{"a": {}}', ['a', 'b'])).toBe('{"a": {}}')
  })
})

test('a byte order mark stays, and the text after it is JSON', () => {
  expect(setPath('\uFEFF{"a": 1}', ['b'], 2)).toBe('\uFEFF{"a": 1, "b": 2}')
  expect(unsetPath('\uFEFF{"a": 1}', ['a'])).toBe('\uFEFF{}')
})

test('a migration edits JSON that starts with a byte order mark', () => {
  expect(rewriteMigrated('\uFEFF{"dirs": ["/a"]}', { repos: ['/a'] })).toEqual({
    text: '\uFEFF{"repos": ["/a"]}',
    rewrite: 'edited',
  })
})

test('JSON that cannot be edited into a migration target is rendered again as JSON', () => {
  // An empty key is one no edit can name.
  for (const mark of ['', '\uFEFF']) {
    expect(rewriteMigrated(`${mark}{"a": 1}`, { '': 1 })).toEqual({
      text: '{\n  "": 1\n}\n',
      rewrite: 'reserialized',
    })
  }
})

test('reconcileYaml edits JSON into JSON', () => {
  expect(reconcileYaml('{\n  "a": 1,\n  "b": {"c": 2}\n}\n', { b: { c: 3 }, d: true })).toBe(
    '{\n  "b": {"c": 3},\n  "d": true\n}\n',
  )
})
