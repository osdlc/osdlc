/**
 * What the conformance family's JSON cannot say (tests/conformance.test.ts
 * runs its cases): that some edits change the source within one line, the
 * offsets refusals carry, the values a caller can pass, the checks on an edit
 * before it runs, the loader's value model, and the error codes against the
 * Rust crate's.
 */
import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  editYaml,
  EditError,
  type EditErrorCode,
  type EditValue,
  type FieldEdit,
  parseYaml,
} from '../src/index.ts'
import { type Json, caseEdits, caseOptions, casesOf, sourceBytes } from './family.ts'

const enc = (s: string) => new TextEncoder().encode(s)

describe('the values a Set writes', () => {
  const set = (value: EditValue) =>
    bytesToString(editYaml(enc('a: 1\n'), [{ Set: { key: 'v', value } }]).bytes)

  test('a bigint is written exactly, at any size', () => {
    expect(set(123456789012345678901234567890n)).toBe('a: 1\nv: 123456789012345678901234567890\n')
  })

  test('a whole number is an integer, and a fraction a float', () => {
    expect(set(3)).toBe('a: 1\nv: 3\n')
    expect(set(1.5)).toBe('a: 1\nv: 1.5\n')
    expect(set(1e21)).toBe('a: 1\nv: 1e+21\n')
  })

  test('a whole number past 2^53 is the integer its digits read as', () => {
    // Its exact binary value is 1152921504606846976.
    expect(set(1152921504606847000)).toBe('a: 1\nv: 1152921504606847000\n')
    expect(set(123456789012345680000)).toBe('a: 1\nv: 123456789012345680000\n')
    const same = editYaml(enc('k: 1152921504606847000\n'), [
      { Set: { key: 'k', value: 1152921504606847000 } },
    ])
    expect(same.changed).toBe(false)
  })

  test('-0 is written -0, as yaml writes it', () => {
    expect(set(-0)).toBe('a: 1\nv: -0\n')
  })

  test('a number equal to the integer there is a no-op', () => {
    const out = editYaml(enc('a: 1\n'), [{ Set: { key: 'a', value: 1 } }])
    expect(out.changed).toBe(false)
    expect(editYaml(enc('a: 1\n'), [{ Set: { key: 'a', value: 1n } }]).changed).toBe(false)
  })

  test('a value that differs but is written as the bytes there is not a change', () => {
    const out = editYaml(enc('a: -0\n'), [{ Set: { key: 'a', value: -0 } }])
    expect(bytesToString(out.bytes)).toBe('a: -0\n')
    expect(out.changed).toBe(false)
  })

  test('a Map keeps its order', () => {
    expect(
      set(
        new Map<string, EditValue>([
          ['z', 1],
          ['a', [true, null]],
        ]),
      ),
    ).toBe('a: 1\nv:\n  z: 1\n  a:\n    - true\n    - null\n')
  })

  test('a value that holds itself is InvalidEdit', () => {
    const value: EditValue[] = []
    value.push(value)
    expect(() => set(value)).toThrow(expect.objectContaining({ code: 'InvalidEdit' }))
  })
})

describe('case-sensitive matching', () => {
  const source = enc('Title: x\n')

  test('by default a key matches ignoring case', () => {
    const out = editYaml(source, [{ Set: { key: 'title', value: 'y' } }])
    expect(bytesToString(out.bytes)).toBe('Title: y\n')
  })

  test('with caseSensitive a key matches exactly', () => {
    const out = editYaml(source, [{ Set: { key: 'title', value: 'y' } }], { caseSensitive: true })
    expect(bytesToString(out.bytes)).toBe('Title: x\ntitle: y\n')
  })
})

describe('parseYaml', () => {
  test('integers are bigint, floats number, mappings Maps in source order', () => {
    expect(parseYaml('b: 1\na: [1.5, 99999999999999999999, .nan, null, true, x]\n')).toEqual(
      new Map<string, unknown>([
        ['b', 1n],
        ['a', [1.5, 99999999999999999999n, Number.NaN, null, true, 'x']],
      ]),
    )
  })

  test('digits tagged !!float are a float, as the crate reads them', () => {
    expect(
      parseYaml('a: !!float 3\nb: !!float "-3"\nc: !!float 1.5\nd: !!float x\ne: !!str 3\nf: 3\n'),
    ).toEqual(
      new Map<string, unknown>([
        ['a', 3],
        ['b', -3],
        ['c', 1.5],
        ['d', 'x'],
        ['e', '3'],
        ['f', 3n],
      ]),
    )
    // The key's text is the number's, not the source's.
    expect(parseYaml('? !!float 03\n: x\n')).toEqual(new Map([['3', 'x']]))
    // Read as the string '3', this was a no-op that left the float.
    const out = editYaml(enc('a: !!float 3\n'), [{ Set: { key: 'a', value: '3' } }])
    expect(bytesToString(out.bytes)).toBe('a: "3"\n')
  })

  test('a NUL is refused, not read as text', () => {
    for (const src of ['a: 1\0', 'a: 1\n\0b: 2\n', 'a: "x\0y"\n']) {
      expect(() => parseYaml(src)).toThrow(expect.objectContaining({ kind: 'invalid_yaml' }))
    }
  })

  test('collections nest at most 255 levels deep, and deeper ones are refused by kind', () => {
    const deep = (open: string, n: number, close = '') => `${open.repeat(n)}x${close.repeat(n)}`
    const refused = expect.objectContaining({ kind: 'invalid_yaml' })
    for (const [open, close, levels] of [
      ['- ', '', 1],
      ['[', ']', 1],
      ['{k: ', '}', 1],
      ['[k: ', ']', 2],
    ] as const) {
      const most = Math.floor(255 / levels)
      expect(() => parseYaml(deep(open, most, close))).not.toThrow()
      expect(() => parseYaml(deep(open, most + 1, close))).toThrow(refused)
      // `yaml` overflowed the stack at a few thousand.
      expect(() => parseYaml(deep(open, 50_000, close))).toThrow(
        expect.objectContaining({ message: expect.stringContaining('255 levels') }),
      )
    }
    // A pair whose key is only an anchor is a level too.
    const pair = (n: number) => `${'['.repeat(n)}[? &a ]${']'.repeat(n)}`
    expect(() => parseYaml(pair(253))).not.toThrow()
    expect(() => parseYaml(pair(254))).toThrow(refused)
    const alias = (n: number) => `- &a ${deep('[', 100, ']')}\n- ${'- '.repeat(n)}*a\n`
    expect(() => parseYaml(alias(154))).not.toThrow()
    expect(() => parseYaml(alias(155))).toThrow(refused)
    // Parsing the 50,000 levels takes seconds on a slow machine.
  }, 30_000)

  test('a SetPath whose path is past the nesting limit is InvalidResult', () => {
    const path = Array<string>(100_000).fill('k')
    expect(() => editYaml(enc('a: 1\n'), [{ SetPath: { path, value: 1 } }])).toThrow(
      expect.objectContaining({ code: 'InvalidResult' }),
    )
  })

  test('an empty document is null', () => {
    expect(parseYaml('# nothing\n')).toBeNull()
  })

  test('bytes are UTF-8, and a BOM is skipped', () => {
    expect(parseYaml(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0x3a, 0x20, 0xc3, 0xa9]))).toEqual(
      new Map([['a', 'é']]),
    )
  })

  test('a string with a BOM reads like the bytes', () => {
    expect(parseYaml('\ufeff- a\n')).toEqual(['a'])
  })

  test('a collection of 150,000 items is read and edited', () => {
    const src = `a: [${Array(150_000).fill('0').join(', ')}]\nb: 1\n`
    expect((parseYaml(src) as Map<string, unknown[]>).get('a')).toHaveLength(150_000)
    const out = editYaml(enc(src), [{ Set: { key: 'b', value: 2 } }])
    expect(bytesToString(out.bytes).endsWith('b: 2\n')).toBe(true)
    // A spread of that many arguments overflowed the stack. Reading is linear
    // but slow at this size: about 5 s for the two reads an edit makes.
  }, 60_000)

  test('of several problems, the first in document order is reported', () => {
    const kind = (src: string) => {
      try {
        parseYaml(src)
      } catch (e) {
        return (e as { kind?: string }).kind
      }
      return 'loaded'
    }
    // Inside one mapping, entry by entry: the collision comes first here.
    expect(kind('{1: a, "1": b, [x]: c}')).toBe('key_collision')
    expect(kind('{1: a, "1": b, 1: c}')).toBe('key_collision')
    // A nested mapping is read before the entry that holds it.
    expect(kind('a: {1: x, "1": y}\n[b]: c\n')).toBe('key_collision')
    expect(kind('[b]: c\na: {1: x, "1": y}\n')).toBe('collection_key')
  })

  test('an alias inside the node it names is refused, though an earlier anchor has the name', () => {
    expect(() => parseYaml('a: &x 1\nb: &x [*x]\n')).toThrow(
      expect.objectContaining({ kind: 'invalid_yaml' }),
    )
  })

  test('an alias is a copy of its anchor', () => {
    expect(parseYaml('a: &x [1]\nb: *x\n')).toEqual(
      new Map([
        ['a', [1n]],
        ['b', [1n]],
      ]),
    )
  })

  test('an alias names the latest node with its anchor, one inside an earlier node too', () => {
    // The crate's tests hold the same case.
    expect(parseYaml('- &x [1, &x 2]\n- *x\n- &x 3\n- *x\n')).toEqual([[1n, 2n], 2n, 3n, 3n])
  })

  test('a scalar key reads as its text', () => {
    expect([...(parseYaml('1: a\ntrue: b\n~: c\n') as Map<string, unknown>).keys()]).toEqual([
      '1',
      'true',
      '',
    ])
  })
})

describe('round trips', () => {
  const source = enc("title: 'keep me'\nstatus: draft\n")

  test('a value change preserves single-quote quoting byte-for-byte', () => {
    const out = editYaml(source, [{ Set: { key: 'status', value: 'done' } }])
    expect(out.changed).toBe(true)
    expect(bytesToString(out.bytes)).toBe("title: 'keep me'\nstatus: done\n")
  })

  test('a semantic no-op returns byte-identical input with changed === false', () => {
    const out = editYaml(source, [{ Set: { key: 'status', value: 'draft' } }])
    expect(out.changed).toBe(false)
    expect(equalBytes(out.bytes, source)).toBe(true)
  })

  // Not in the family: its cases list a mapping value's keys sorted, and
  // this package keeps the order of the object passed in.
  test('a mapping value keeps the key order of the object passed in', () => {
    const out = editYaml(source, [{ Set: { key: 'meta', value: { zeta: 1, alpha: 2 } } }])
    expect(bytesToString(out.bytes)).toBe(
      "title: 'keep me'\nstatus: draft\nmeta:\n  zeta: 1\n  alpha: 2\n",
    )
  })
})

describe('a non-finite number in a Set value', () => {
  const source = enc('a: 1\n')

  // YAML has `.nan` and `.inf`, but a caller's number cannot say it means them.
  for (const value of [Number.NaN, Infinity, -Infinity]) {
    test(`${value} is refused as UnrenderableValue`, () => {
      expect(() => editYaml(source, [{ Set: { key: 'a', value } }])).toThrow(
        expect.objectContaining({ name: 'UnrenderableValue' }),
      )
    })
  }

  test('is refused when nested inside a sequence or map', () => {
    expect(() => editYaml(source, [{ Set: { key: 'a', value: { x: [1, Number.NaN] } } }])).toThrow(
      expect.objectContaining({ name: 'UnrenderableValue' }),
    )
  })

  test('refuses before any byte is written — the batch stays atomic', () => {
    const batch: FieldEdit[] = [
      { Set: { key: 'a', value: 2 } },
      { Set: { key: 'a', value: Infinity } },
    ]
    expect(() => editYaml(source, batch)).toThrow(EditError)
  })

  test('a finite number still round-trips', () => {
    const out = editYaml(source, [{ Set: { key: 'a', value: 2 } }])
    expect(bytesToString(out.bytes)).toBe('a: 2\n')
  })
})

describe('an edit the editor cannot read', () => {
  const source = enc('a: 1\n')
  /** `depth` lists, one inside the next, around a scalar. */
  const nested = (depth: number): EditValue => {
    let value: EditValue = 1
    for (let i = 0; i < depth; i++) value = [value]
    return value
  }

  test('a Set value 124 collections deep is written', () => {
    expect(editYaml(source, [{ Set: { key: 'a', value: nested(124) } }]).changed).toBe(true)
  })

  test('a Set value 125 collections deep is refused as InvalidEdit', () => {
    expect(() => editYaml(source, [{ Set: { key: 'a', value: nested(125) } }])).toThrow(
      expect.objectContaining({ name: 'InvalidEdit', code: 'InvalidEdit' }),
    )
  })

  // The types rule these out; a plain-JavaScript caller can still send them.
  for (const [what, edit] of [
    ['a Set with no value', { Set: { key: 'a' } }],
    ['a Set whose value is undefined', { Set: { key: 'a', value: undefined } }],
    ['an unknown tag', { Replace: { key: 'a', value: 2 } }],
    ['two tags in one edit', { Set: { key: 'a', value: 2 }, Remove: { key: 'a' } }],
    ['a key that is not a string', { Remove: { key: 1 } }],
    ['a string with a lone surrogate', { Set: { key: 'a', value: '\ud800' } }],
    ['a key with a lone surrogate', { Rename: { from: 'a', to: '\udc00' } }],
    ['a function as a value', { Set: { key: 'a', value: () => 1 } }],
    ['a Date as a value', { Set: { key: 'a', value: new Date(0) } }],
    ['a RegExp as a value', { Set: { key: 'a', value: /x/ } }],
    ['a Set as a value', { Set: { key: 'a', value: new Set([1]) } }],
    ['a typed array in a value', { Set: { key: 'a', value: { b: new Uint8Array([1]) } } }],
    ['a boxed string as a value', { Set: { key: 'a', value: Object('x') as unknown } }],
    ['a sparse array as a value', { Set: { key: 'a', value: Array(2) as unknown } }],
  ] as const) {
    test(`${what} is refused as InvalidEdit`, () => {
      expect(() => editYaml(source, [edit as unknown as FieldEdit])).toThrow(
        expect.objectContaining({ name: 'InvalidEdit' }),
      )
    })
  }
})

describe('a call the types rule out', () => {
  test('a source that is not a Uint8Array is InvalidEdit', () => {
    expect(() => editYaml('a: 1\n' as unknown as Uint8Array, [])).toThrow(
      expect.objectContaining({ code: 'InvalidEdit' }),
    )
  })

  test('a hole in the edits is InvalidEdit', () => {
    const edits: FieldEdit[] = [{ Set: { key: 'a', value: 2 } }]
    edits.length = 2
    expect(() => editYaml(enc('a: 1\n'), edits)).toThrow(
      expect.objectContaining({ code: 'InvalidEdit' }),
    )
  })

  test('edits that are not an array are InvalidEdit', () => {
    expect(() => editYaml(enc('a: 1\n'), {} as unknown as FieldEdit[])).toThrow(
      expect.objectContaining({ code: 'InvalidEdit' }),
    )
  })
})

// The family's cases name these; what they check is not in its JSON.
describe('checks on the family edit cases', () => {
  const cases = casesOf('edit')
  const run = (name: string) => {
    const c = cases.find((x) => x['name'] === name)
    if (c === undefined) throw new Error(`edit.json has no case ${name}`)
    const input = c['input'] as Record<string, Json>
    const source = sourceBytes(input['source'] as Json)
    let out: { bytes: Uint8Array } | undefined
    let err: unknown
    try {
      out = editYaml(source, caseEdits(input['edits'] as Json), caseOptions(input))
    } catch (e) {
      err = e
    }
    return { source, out, err }
  }

  for (const name of [
    'a_changed_value_keeps_comments_key_order_and_quoting',
    'a_bom_is_preserved_and_outside_every_span',
    'a_block_scalar_neighbour_is_left_byte_for_byte',
    'an_anchor_alias_neighbour_is_preserved',
    'unicode_keys_and_values_are_edited_without_disturbing_neighbours',
  ]) {
    test(`${name} changes one line`, () => {
      const { source, out } = run(name)
      assertSingleSpan(source, out!.bytes)
    })
  }

  test('InvalidUtf8 says how many bytes are valid', () => {
    const { err } = run('invalid_utf8_is_a_structured_refusal_with_the_offset')
    expect(err).toBeInstanceOf(EditError)
    expect((err as EditError).code).toBe('InvalidUtf8')
    expect((err as EditError).message).toContain('valid up to byte 3')
  })

  test('AmbiguousKey carries a span inside the source', () => {
    const { source, err } = run('two_keys_that_fold_to_one_identity_are_an_ambiguous_key_refusal')
    expect(err).toBeInstanceOf(EditError)
    const span = (err as EditError).span!
    expect(span.start).toBeGreaterThanOrEqual(0)
    expect(span.end).toBeGreaterThan(span.start)
    expect(span.end).toBeLessThanOrEqual(source.length)
  })
})

// The property assertSingleSpan enforces is only worth as much as the helper,
// so it is exercised against pairs the family's cases cannot produce.
describe('assertSingleSpan', () => {
  test('accepts an output whose single edited line changed', () => {
    expect(() => assertSingleSpan(enc('a: 1\nb: 2\n'), enc('a: 9\nb: 2\n'))).not.toThrow()
  })

  test('rejects an output that differs on more than one line', () => {
    expect(() => assertSingleSpan(enc('a: 1\nb: 2\n'), enc('a: 9\nb: 9\n'))).toThrow()
  })

  test('rejects an output whose line count changed', () => {
    expect(() => assertSingleSpan(enc('a: 1\nb: 2\n'), enc('a: 1\n'))).toThrow()
  })

  test('rejects a byte-identical output — nothing was edited', () => {
    expect(() => assertSingleSpan(enc('a: 1\n'), enc('a: 1\n'))).toThrow()
  })
})

function bytesToString(b: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(b)
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * Assert `output` differs from `input` in exactly one line — the line count and
 * every other line are byte-identical.
 *
 * Locating the contiguous differing byte region proves nothing on its own: the
 * longest common prefix and suffix are equal by construction for ANY two byte
 * strings, so a whole-document reserialization satisfies that reading. Comparing
 * lines is what actually catches one.
 */
function assertSingleSpan(input: Uint8Array, output: Uint8Array): void {
  const inputLines = splitLines(input)
  const outputLines = splitLines(output)
  expect(outputLines.length, 'line count').toBe(inputLines.length)

  const differing: number[] = []
  for (let i = 0; i < inputLines.length; i++) {
    if (!equalBytes(inputLines[i]!, outputLines[i]!)) differing.push(i)
  }
  expect(differing, 'line indexes that differ').toHaveLength(1)
}

/** Split on `\n`, keeping each terminator, so the pieces rejoin to the input. */
function splitLines(bytes: Uint8Array): Uint8Array[] {
  const lines: Uint8Array[] = []
  let start = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) {
      lines.push(bytes.subarray(start, i + 1))
      start = i + 1
    }
  }
  if (start < bytes.length) lines.push(bytes.subarray(start))
  return lines
}

describe('EditErrorCode', () => {
  // A Record over the union fails to typecheck when a code is missing or extra.
  const CODES: Record<EditErrorCode, true> = {
    InvalidEdit: true,
    InvalidUtf8: true,
    MalformedYaml: true,
    UnsupportedDocument: true,
    RootNotMapping: true,
    AmbiguousKey: true,
    MissingKey: true,
    KeyConflict: true,
    UnrenderableValue: true,
    PathNotFound: true,
    PathTypeMismatch: true,
    UnsupportedPath: true,
    InvalidResult: true,
  }

  // Raised for an edit that is not well formed, which Rust's types rule out.
  const TS_ONLY_CODES = ['InvalidEdit']

  test("lists exactly the variants of the crate's EditError, plus InvalidEdit", () => {
    const source = readFileSync(
      join(import.meta.dirname, '../../../rust/yaml-splice/src/edit.rs'),
      'utf-8',
    )
    const body = /pub enum EditError \{([\s\S]*?)\n\}/.exec(source)?.[1]
    expect(body).toBeDefined()
    const variants = [...body!.matchAll(/^    ([A-Z][A-Za-z0-9]*)\b/gm)].map((m) => m[1]!)
    expect(variants.length).toBeGreaterThan(0)
    expect([...variants, ...TS_ONLY_CODES].sort()).toEqual(Object.keys(CODES).sort())
  })
})

describe('nested path edits', () => {
  test('removing the only element of a flow collection before a comment', () => {
    // The crate's tests/flow_edges.rs holds the same case.
    const out = editYaml(enc('a: {b: 1} # ü😀\n'), [{ RemovePath: { path: ['a', 'b'] } }])
    expect(bytesToString(out.bytes)).toBe('a: {} # ü😀\n')
  })

  const source = enc('# top\nserver:\n  host: a   # the host\n  port: 80\nname: x\n')
  const text = (edits: FieldEdit[], src = source) => bytesToString(editYaml(src, edits).bytes)
  const codeOf = (edits: FieldEdit[], src = source) => {
    try {
      editYaml(src, edits)
    } catch (err) {
      expect(err).toBeInstanceOf(EditError)
      return (err as EditError).code
    }
    throw new Error('expected a refusal')
  }

  test('SetPath changes a nested value and keeps every other byte', () => {
    expect(text([{ SetPath: { path: ['server', 'port'], value: 8080 } }])).toBe(
      '# top\nserver:\n  host: a   # the host\n  port: 8080\nname: x\n',
    )
  })

  test('SetPath appends a missing nested key, and creates missing keys on the way and below an empty parent', () => {
    expect(text([{ SetPath: { path: ['server', 'tls'], value: true } }])).toBe(
      '# top\nserver:\n  host: a   # the host\n  port: 80\n  tls: true\nname: x\n',
    )
    expect(text([{ SetPath: { path: ['a', 'b'], value: 1 } }], enc('a:\n'))).toBe('a:\n  b: 1\n')
    expect(text([{ SetPath: { path: ['server', 'tls', 'port'], value: 443 } }])).toBe(
      '# top\nserver:\n  host: a   # the host\n  port: 80\n  tls:\n    port: 443\nname: x\n',
    )
  })

  test('a tag goes with a value under a key, and stays on an item and in a flow collection', () => {
    const set = (src: string, path: (string | number)[], value: EditValue): string =>
      text([{ SetPath: { path, value } }], enc(src))
    expect(set('x:\n  a: !!str 2\n', ['x', 'a'], 3)).toBe('x:\n  a: 3\n')
    expect(set('x:\n  - !!float 3\n', ['x', 0], 4.5)).toBe('x:\n  - !!float 4.5\n')
    expect(set('x: [!!float 3]\n', ['x', 0], 4.5)).toBe('x: [!!float 4.5]\n')
    // The tag would read the new string as a float.
    for (const src of ['x:\n  - !!float 3\n', 'x: [!!float 3]\n']) {
      expect(codeOf([{ SetPath: { path: ['x', 0], value: '4' } }], enc(src))).toBe('InvalidResult')
    }
  })

  test('a comment inside an empty flow collection goes when it is filled, or refuses the fill', () => {
    const fill = (path: string[]): FieldEdit[] => [{ SetPath: { path, value: 1 } }]
    expect(text(fill(['a', 'k']), enc('a: { # c\n }\n'))).toBe('a:\n  k: 1\n')
    expect(codeOf(fill(['x', 'a', 'k']), enc('x: {a: { # c\n }}\n'))).toBe('UnsupportedPath')
  })

  test('a refusal says what is so: a nested key is not top-level, an anchored item is edited', () => {
    const message = (src: string, edit: FieldEdit): string => {
      try {
        editYaml(enc(src), [edit])
      } catch (err) {
        return (err as EditError).message
      }
      throw new Error('expected a refusal')
    }
    expect(
      message('a:\n  X: 1\n  x: 2\n', { SetPath: { path: ['a', 'x'], value: 3 } }),
    ).not.toContain('top-level')
    const item: FieldEdit = { SetPath: { path: ['s', 0], value: 'y' } }
    expect(message('s:\n  - x\n  -\n', item)).toContain('an item that is empty')
    expect(text([item], enc('s:\n  - &a x\n  - !t z\n'))).toBe('s:\n  - &a y\n  - !t z\n')
  })

  test('RemovePath removes a nested key, and an absent last key is a no-op', () => {
    expect(text([{ RemovePath: { path: ['server', 'port'] } }])).toBe(
      '# top\nserver:\n  host: a   # the host\nname: x\n',
    )
    const out = editYaml(source, [{ RemovePath: { path: ['server', 'nope'] } }])
    expect(out.changed).toBe(false)
    expect(equalBytes(out.bytes, source)).toBe(true)
  })

  test('RenamePath renames a nested key in place', () => {
    expect(text([{ RenamePath: { path: ['server', 'host'], to: 'addr' } }])).toBe(
      '# top\nserver:\n  addr: a   # the host\n  port: 80\nname: x\n',
    )
  })

  test('a one-segment path is the top-level edit', () => {
    expect(text([{ SetPath: { path: ['name'], value: 'y' } }])).toBe(
      text([{ Set: { key: 'name', value: 'y' } }]),
    )
  })

  test('the three path refusals carry their codes', () => {
    expect(codeOf([{ RemovePath: { path: ['nope', 'x'] } }])).toBe('PathNotFound')
    expect(codeOf([{ SetPath: { path: ['name', 'x'], value: 1 } }])).toBe('PathTypeMismatch')
    expect(codeOf([{ SetPath: { path: [], value: 1 } }])).toBe('UnsupportedPath')
    expect(codeOf([{ SetPath: { path: ['server', 0], value: 1 } }])).toBe('PathTypeMismatch')
    expect(
      codeOf([{ SetPath: { path: ['c', 'b'], value: 1 } }], enc('a: &x\n  b: 1\nc: *x\n')),
    ).toBe('UnsupportedPath')
  })

  test('a path segment that is not a string or a non-negative integer is InvalidEdit', () => {
    // The last two have no string form, so the message cannot hold them.
    const noString: unknown[] = [Object.create(null), Object.setPrototypeOf(() => 1, null)]
    for (const bad of [-1, 1.5, Number.NaN, Infinity, true, null, undefined, {}, ...noString]) {
      const edits = [{ RemovePath: { path: ['a', bad] } }] as unknown as FieldEdit[]
      expect(codeOf(edits)).toBe('InvalidEdit')
    }
    expect(codeOf([{ RemovePath: { path: 'a' } }] as unknown as FieldEdit[])).toBe('InvalidEdit')
    expect(codeOf([{ SetPath: null }] as unknown as FieldEdit[])).toBe('InvalidEdit')
    // A hole in a sparse array is not a segment either.
    const sparse: string[] = ['a']
    sparse.length = 2
    expect(codeOf([{ RemovePath: { path: sparse } }], enc('a:\n  b: 1\n'))).toBe('InvalidEdit')
  })

  test('a non-finite number in a SetPath value is UnrenderableValue', () => {
    expect(codeOf([{ SetPath: { path: ['server', 'port'], value: Number.NaN } }])).toBe(
      'UnrenderableValue',
    )
  })
})
