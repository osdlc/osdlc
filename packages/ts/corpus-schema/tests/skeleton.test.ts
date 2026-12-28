import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { beforeEach, describe, test } from 'vitest'

import { newRecord, recordSkeleton } from '../src/index.ts'
import { scratch } from './corpora.ts'

const { put, root, org, report, at } = scratch('skeleton')

const CLAIMS = `type: object
required: [id, status, claim, evidence]
properties:
  id: { type: string }
  status: { enum: [draft, accepted] }
  claim:
    type: object
    required: [text, agent]
    properties:
      text: { type: string }
      agent:
        type: object
        required: [kind, rank]
        properties:
          kind: { const: person }
          rank: { type: integer, default: 3 }
  evidence:
    type: array
    minItems: 1
    items:
      type: object
      required: [direction]
      properties:
        direction: { enum: [supports, refutes] }
  tags: { type: array }
`

describe('recordSkeleton', () => {
  beforeEach(() => {
    root('c')
    put('c/_schema/claims/claims.schema.yaml', CLAIMS)
  })

  test('builds every required field: const, default, enum placeholders and nested objects', () => {
    assert.deepEqual(recordSkeleton(at('c'), 'claims'), {
      id: '',
      status: '<draft | accepted>',
      claim: { text: '', agent: { kind: 'person', rank: 3 } },
      evidence: [{ direction: '<supports | refutes>' }],
    })
  })

  test('follows x-extends, the furthest type first, and uses', () => {
    put(
      'c/_schema/extra/extra.schema.yaml',
      'x-extends: claims\nrequired: [source]\nproperties:\n  source: { type: string }\n',
    )
    assert.deepEqual(Object.keys(recordSkeleton(at('c'), 'extra')), [
      'id',
      'status',
      'claim',
      'evidence',
      'source',
    ])
    root('d', { extends: { p: '../c' }, uses: ['p/claims'] })
    put('d/claims/_notes/n.md', 'The folder a used type needs.\n')
    assert.deepEqual(recordSkeleton(at('d'), 'claims'), recordSkeleton(at('c'), 'claims'))
  })

  test('follows a local $ref, and stops a recursive one', () => {
    put(
      'c/_schema/refs/refs.schema.yaml',
      'type: object\nrequired: [a]\n$defs:\n  n: { type: object, required: [next], properties: { next: { $ref: "#/$defs/n" } } }\nproperties:\n  a: { $ref: "#/$defs/n" }\n',
    )
    assert.ok(recordSkeleton(at('c'), 'refs'))
  })

  test('throws for an unknown type', () => {
    assert.throws(() => recordSkeleton(at('c'), 'nope'), /nope: no such type.*claims/)
  })
})

describe('newRecord', () => {
  beforeEach(() => {
    root('c')
    put('c/_schema/claims/claims.schema.yaml', CLAIMS)
  })

  test('writes the skeleton as <type>/<id>.md, with the id set', () => {
    assert.equal(newRecord(at('c'), 'claims', 'C-1'), 'claims/C-1.md')
    const text = readFileSync(at('c/claims/C-1.md'), 'utf8')
    assert.match(text, /^---\nid: C-1\nstatus: <draft \| accepted>\n/)
    assert.match(text, /\n---\n$/)
  })

  test('a folder record is <type>/<id>/<id>.md, or the x-record-file', () => {
    assert.equal(newRecord(at('c'), 'claims', 'C-2', { folder: true }), 'claims/C-2/C-2.md')
    put('c/_schema/docs/docs.schema.yaml', 'x-record-file: README.md\n')
    assert.equal(newRecord(at('c'), 'docs', 'D', { folder: true }), 'docs/D/README.md')
    assert.deepEqual(
      report('c').errors.filter((e) => e.startsWith('docs/')),
      [],
    )
  })

  test('uses the corpus format: yaml when md is not allowed, json', () => {
    root('y', { extra: 'formats: [yaml]\n' })
    put(
      'y/_schema/claims/claims.schema.yaml',
      'type: object\nrequired: [n]\nproperties:\n  n: { type: integer }\n',
    )
    assert.equal(newRecord(at('y'), 'claims', 'A'), 'claims/A.yaml')
    assert.equal(readFileSync(at('y/claims/A.yaml'), 'utf8'), 'n: 0\n')
    root('j', { extra: 'formats: [json]\n' })
    put(
      'j/_schema/claims/claims.schema.json',
      '{"required":["n"],"properties":{"n":{"type":"string"}}}',
    )
    newRecord(at('j'), 'claims', 'A')
    assert.equal(readFileSync(at('j/claims/A.json'), 'utf8'), '{\n  "n": ""\n}\n')
  })

  test('refuses a record of an abstract type', () => {
    put('c/_schema/base/base.schema.yaml', 'x-abstract: true\ntype: object\n')
    rmSync(at('c/base'), { recursive: true })
    assert.throws(() => newRecord(at('c'), 'base', 'B-1'), /type base is abstract/)
    assert.ok(!existsSync(at('c/base')))
  })

  test('refuses a bad id, an id off the x-id-pattern, and a taken id', () => {
    assert.throws(() => newRecord(at('c'), 'claims', 'a/b'), /id: "a\/b" holds "\/"/)
    put('c/_schema/pat/pat.schema.yaml', 'x-id-pattern: "^P-[0-9]{4}$"\n')
    assert.throws(() => newRecord(at('c'), 'pat', 'X-1'), /does not match x-id-pattern/)
    newRecord(at('c'), 'pat', 'P-0001')
    assert.throws(() => newRecord(at('c'), 'pat', 'P-0001'), /already exists|is also/)
    assert.ok(!existsSync(at('c/pat/X-1.md')))
  })

  test('with values, merges them over the skeleton and validates before writing', () => {
    const values = {
      status: 'accepted',
      claim: { text: 'It rains.' },
      evidence: [{ direction: 'supports' }],
    }
    assert.equal(newRecord(at('c'), 'claims', 'C-3', { values }), 'claims/C-3.md')
    assert.deepEqual(report('c').errors, [])
    assert.throws(
      () => newRecord(at('c'), 'claims', 'C-4', { values: { ...values, status: 'maybe' } }),
      /claims\/C-4\.md: status: must be equal to one of the allowed values/,
    )
    assert.ok(!existsSync(at('c/claims/C-4.md')))
    // An unfilled enum placeholder is not a valid value.
    assert.throws(() => newRecord(at('c'), 'claims', 'C-5', { values: { claim: { text: 'x' } } }))
  })
})

describe('newRecord edges', () => {
  test('keeps required nested fields of every type in the chain, and treats __proto__ as data', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      'required: [d]\nproperties:\n  d: { type: object, required: [p], properties: { p: { type: string } } }\n',
    )
    put(
      'c/_schema/b/b.schema.yaml',
      'x-extends: a\nrequired: [d]\nproperties:\n  d: { type: object, required: [q], properties: { q: { type: string } } }\n',
    )
    assert.deepEqual(recordSkeleton(at('c'), 'b'), { d: { p: '', q: '' } })
    newRecord(at('c'), 'a', 'X', {
      values: JSON.parse('{"d":{"p":"x"},"__proto__":{"polluted":1}}'),
    })
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined)
  })

  test('a type that requires or describes a field again keeps the value its base type gives', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [tags, kind]
properties:
  tags: { type: array, minItems: 1, items: { type: integer } }
  kind: { enum: [x, y] }
  size: { type: integer, minimum: 2 }
  owner: { type: object, properties: { names: { type: array } } }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      `x-extends: a
required: [tags, size, owner, kind]
properties:
  kind: { description: Which one. }
  owner: { required: [names] }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'b'), {
      tags: [0],
      kind: '<x | y>',
      size: 2,
      owner: { names: [] },
    })
    newRecord(at('c'), 'b', 'X', { values: { kind: 'x' } })
    assert.deepEqual(report('c').errors, [])
  })

  test('a type that narrows a field keeps the const, default or enum of its base type', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [status, kind, n, list, pick, level, shape, one]
properties:
  status: { enum: [draft, kept], default: draft }
  kind: { const: task }
  n: { default: 5 }
  list: { type: array, default: [a] }
  pick: { enum: [x, y], default: x }
  level: { enum: [low, mid, high], default: low }
  shape: { default: round }
  one: { oneOf: [{ const: p }, { const: q }] }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      `x-extends: a
required: [status]
$defs:
  int: { type: integer }
properties:
  status: { type: string, maxLength: 10 }
  kind: { enum: [task] }
  level: { enum: [low, mid] }
  one: { enum: [q] }
  shape: { oneOf: [{ type: string }, { type: "null" }] }
  n: { $ref: "#/$defs/int" }
  list: { type: array, items: { type: string } }
  pick: { enum: [y] }
`,
    )
    // The nearest type's enum refuses the base type's default for pick, and allows it for level.
    assert.deepEqual(recordSkeleton(at('c'), 'b'), {
      status: 'draft',
      kind: 'task',
      n: 5,
      list: ['a'],
      pick: '<y>',
      level: 'low',
      shape: 'round',
      one: 'q',
    })
    newRecord(at('c'), 'b', 'X', { values: { pick: 'y' } })
    assert.deepEqual(report('c').errors, [])
  })

  test('a type that narrows a field drops a const, default, enum or type its rules refuse', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `properties:
  owner: { type: [string, "null"], default: null }
  n: { type: integer, default: 3 }
  tags: { default: [] }
  name: { type: string, default: long name }
  short: { type: string, default: ok }
  count: { type: integer }
  list: { type: array, default: [a, b], items: { type: string } }
  kind: { const: z }
  level: { anyOf: [{ enum: [low, high] }, { type: integer }] }
  size: { type: integer }
  none: { type: [integer, "null"] }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      `x-extends: a
required: [owner, n, tags, name, short, count, list, kind, level, size, none]
properties:
  owner: { type: string }
  n: { minimum: 5 }
  tags: { type: string }
  name: { maxLength: 4 }
  short: { default: too long, maxLength: 4 }
  count: { type: [string, integer] }
  list: { maxItems: 1 }
  kind: { anyOf: [{ const: q }, { type: string }] }
  level: { type: integer }
  size: { anyOf: [{ type: string }, { type: integer }] }
  none: { type: [string, "null"] }
`,
    )
    const want = {
      owner: '',
      n: 5,
      tags: '',
      name: '',
      short: 'ok',
      count: 0,
      list: [],
      kind: 'z',
      level: 0,
      size: 0,
      none: null,
    }
    assert.deepEqual(recordSkeleton(at('c'), 'b'), want)
    newRecord(at('c'), 'b', 'X', { values: {} })
    assert.deepEqual(report('c').errors, [])
  })

  test('a nearer type wins over a key of a default object, and a default over a branch', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [cfg]
default: { kind: base, note: hi, more: { x: 1, y: 2 } }
properties:
  kind: { type: string }
  more: { type: object }
  cfg: { type: object, default: { mode: slow, size: 1, left: 7 } }
  status: { oneOf: [{ const: draft }, { const: final }] }
  pick: { enum: [b, c] }
  nil: { type: ["null", string] }
  two: { type: array, minItems: 1, items: { type: string } }
  num: { type: integer }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      `x-extends: a
required: [kind, cfg, status, pick, nil, two, num]
properties:
  kind: { const: sub }
  more: { properties: { x: { default: 5 } } }
  cfg:
    required: [mode, size]
    properties: { mode: { const: fast }, size: { enum: [2, 3] } }
  status: { default: final }
  pick: { enum: [a, b, c] }
  two: { minItems: 2 }
  num: { type: [boolean, number] }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'b'), {
      cfg: { mode: 'fast', size: '<2 | 3>', left: 7 },
      kind: 'sub',
      status: 'final',
      pick: '<b | c>',
      nil: '',
      two: ['', ''],
      num: 0,
      note: 'hi',
      more: { x: 5, y: 2 },
    })
    newRecord(at('c'), 'b', 'X', { values: { pick: 'b', cfg: { size: 2 } } })
    assert.deepEqual(report('c').errors, [])
  })

  test('a default gives way to branches that refuse it, and an object default picks its own', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [src, kinds]
properties:
  s: { type: string, default: draft }
  n: { type: integer, default: 1 }
  r: { type: string, default: draft }
  src:
    type: object
    default: { url: "https://x" }
    properties: { path: { type: string }, url: { type: string } }
    oneOf: [{ required: [path] }, { required: [url] }]
  kinds:
    type: array
    minItems: 1
    items:
      default: { k: B, y: 1 }
      oneOf:
        - { required: [k, x], properties: { k: { const: A }, x: {} }, additionalProperties: false }
        - { required: [k, y], properties: { k: { const: B }, y: {} }, additionalProperties: false }
  far: { type: object, default: { mode: slow } }
  near: { type: object, default: { mode: slow } }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      `x-extends: a
required: [s, n, r, far, near]
$defs: { open: { const: open }, closed: { const: closed } }
properties:
  s: { oneOf: [{ const: open }, { const: closed }] }
  n: { anyOf: [{ const: 2 }, { const: 3 }] }
  r: { oneOf: [{ $ref: "#/$defs/open" }, { $ref: "#/$defs/closed" }] }
  far:
    properties: { path: { type: string }, url: { type: string } }
    oneOf: [{ required: [path] }, { required: [url] }]
  near:
    oneOf:
      - { required: [mode], properties: { mode: { const: fast } } }
      - { required: [mode], properties: { mode: { const: mid } } }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'b'), {
      src: { url: 'https://x' },
      kinds: [{ k: 'B', y: 1 }],
      s: 'open',
      n: 2,
      r: 'open',
      far: { path: '', mode: 'slow' },
      near: { mode: 'fast' },
    })
    newRecord(at('c'), 'b', 'X', { values: {} })
    assert.deepEqual(report('c').errors, [])
  })

  test('a new record takes the branch that fits what the types say', () => {
    const cases: [string, string, Record<string, unknown>, Record<string, unknown>?][] = [
      // A base type's default among labelled constants.
      [
        'required: [s]\nproperties: { s: { type: string, default: draft } }',
        `required: [s]
properties: { s: { oneOf: [{ const: open, title: Open }, { const: draft, title: Draft }] } }`,
        { s: 'draft' },
      ],
      // The default of a type is kept whole by neither branch, so the first one's fields are added.
      [
        `oneOf:
  - { required: [path], properties: { path: { type: string } } }
  - { required: [url], properties: { url: { type: string } } }`,
        'default: { s: draft }\nproperties: { s: { type: string } }',
        { path: '', s: 'draft' },
      ],
      // A default, and a const, that picks the second branch and lacks a field of it.
      ...['default: { kind: file }', 'properties: { kind: { const: file } }'].map(
        (b): [string, string, Record<string, unknown>] => [
          `oneOf:
  - { required: [kind, url], properties: { kind: { const: web }, url: { type: string } } }
  - { required: [kind, path], properties: { kind: { const: file }, path: { type: string } } }`,
          b,
          { kind: 'file', path: '' },
        ],
      ),
      // A field the nearer type requires picks the branch, and a closed branch without it is out.
      ['oneOf: [{ required: [p] }, { required: [q] }]', 'required: [q]', { q: '' }],
      [
        `oneOf:
  - { required: [q], properties: { q: { type: string } }, additionalProperties: false }
  - { required: [q], properties: { q: {}, p: {} } }`,
        'required: [p]',
        { q: '', p: '' },
      ],
      // The nearer type's enum rules the first branch out.
      [
        `oneOf:
  - { required: [kind, url], properties: { kind: { const: web }, url: { type: string } } }
  - { required: [kind, path], properties: { kind: { const: file }, path: { type: string } } }`,
        'properties: { kind: { enum: [file, dir] } }',
        { kind: 'file', path: '' },
      ],
      // A branch that forbids what the record holds is out, with not, false or a pattern beside it.
      [
        `required: [status]
properties: { status: { enum: [open, done] }, closed: { type: string } }
oneOf:
  - { required: [closed], properties: { status: { const: done } } }
  - { properties: { status: { not: { const: done } } } }`,
        'properties: { status: { const: done } }',
        { status: 'done', closed: '' },
      ],
      [
        `oneOf:
  - required: [start, end]
  - not: { anyOf: [{ required: [start] }, { required: [end] }] }`,
        'required: [start]',
        { start: '', end: '' },
      ],
      [
        `oneOf:
  - required: [start, end]
  - properties: { start: false, end: false }`,
        'required: [start]',
        { start: '', end: '' },
      ],
      [
        'required: [s]\nproperties: { s: { type: string, default: ok } }',
        'properties: { s: { anyOf: [{ const: no }, { type: string, not: { pattern: "^x" } }] } }',
        { s: 'ok' },
      ],
      // A value the writer has yet to pick keeps the first branch.
      [
        `required: [status]
properties: { status: { enum: [open, done] }, closed: { type: string } }
oneOf:
  - { not: { required: [status], properties: { status: { const: done } } } }
  - { required: [closed] }`,
        'title: b',
        { status: '<open | done>' },
        { status: 'open' },
      ],
      [
        `properties: { kind: { type: string }, url: { type: string } }
anyOf:
  - { required: [kind], not: { properties: { kind: { const: web } } } }
  - { required: [kind, url] }`,
        'title: b',
        { kind: '' },
      ],
      // The default of a field that the right branch refuses does not leave a wrong branch.
      ...['reviewed: { type: boolean, default: false }', 'reviewed: { default: null }'].map(
        (field): [string, string, Record<string, unknown>] => [
          `required: [status]
properties: { status: { enum: [draft, done] }, ${field} }
oneOf:
  - { required: [reviewed], properties: { status: { const: done }, reviewed: { const: true } } }
  - { properties: { status: { not: { const: done } } } }`,
          'properties: { status: { const: done } }',
          { status: 'done', reviewed: true },
        ],
      ),
      // A null default stays beside the fields of the object it may also be.
      [
        `required: [owner]
properties:
  owner:
    default: null
    required: [role]
    properties: { role: { enum: [lead, member] } }
    oneOf: [{ type: "null" }, { type: object }]`,
        'title: b',
        { owner: null },
      ],
      // A field only the branches require: what the types state for it still picks the branch.
      ...['const', 'default'].flatMap((key) =>
        [
          `anyOf:
  - { required: [kind], not: { properties: { kind: { const: web } } } }
  - { required: [kind, url] }`,
          `oneOf:
  - { required: [kind], properties: { kind: { const: file } } }
  - { required: [kind, url], properties: { kind: { const: web } } }`,
        ].map((union): [string, string, Record<string, unknown>] => [
          `properties: { kind: { type: string, default: file }, url: { type: string } }\n${union}`,
          `properties: { kind: { ${key}: web } }`,
          { kind: 'web', url: '' },
        ]),
      ),
      // Each branch takes its required field and its const from two schemas.
      [
        `$defs:
  common: { required: [kind], properties: { kind: { type: string } } }
  web: { allOf: [{ $ref: "#/$defs/common" }, { required: [url], properties: { kind: { const: web }, url: {} } }] }
  file: { allOf: [{ $ref: "#/$defs/common" }, { required: [path], properties: { kind: { const: file }, path: {} } }] }
oneOf: [{ $ref: "#/$defs/web" }, { $ref: "#/$defs/file" }]`,
        'properties: { kind: { const: file } }',
        { kind: 'file', path: '' },
      ],
      // Enums that share no value rule a branch out, though only the base type requires the field.
      [
        `required: [status]
properties: { status: { enum: [open, done, dropped] }, closed: { type: string } }
oneOf:
  - { properties: { status: { enum: [open] } } }
  - { required: [closed], properties: { status: { const: done } } }`,
        'properties: { status: { enum: [done, dropped] } }',
        { status: 'done', closed: '' },
      ],
      // The const of a field that nothing asks for picks no branch.
      [
        `default: { url: u }
properties: { local: { const: true }, url: { type: string } }
oneOf: [{ required: [local] }, { required: [url] }]`,
        'title: b',
        { url: 'u' },
      ],
      // The default of a required field does, and a closed branch without a required field is out.
      [
        `required: [kind]
properties: { kind: { enum: [web, file], default: file } }
oneOf:
  - { properties: { kind: { const: web } } }
  - { required: [path], properties: { kind: { const: file }, path: { type: string } } }`,
        'title: b',
        { kind: 'file', path: '' },
      ],
      [
        `oneOf:
  - { required: [kind, url], properties: { kind: { const: web }, url: {} }, additionalProperties: false }
  - { required: [kind, path], properties: { kind: { const: file }, path: {} }, additionalProperties: false }`,
        'required: [path]',
        { kind: 'file', path: '' },
      ],
      // Two unions that share one value.
      [
        'required: [s]\nproperties: { s: { oneOf: [{ const: p }, { const: q }] } }',
        'properties: { s: { oneOf: [{ const: r }, { const: q }] } }',
        { s: 'q' },
      ],
      // Null only when nothing else fits.
      [
        'required: [a, b]',
        `properties:
  a: { anyOf: [{ type: "null" }, { type: integer }] }
  b: { type: "null", anyOf: [{ type: string }, { type: "null" }] }`,
        { a: 0, b: null },
      ],
    ]
    for (const [i, [a, b, want, values = {}]] of cases.entries()) {
      root(`c${i}`)
      put(`c${i}/_schema/a/a.schema.yaml`, `${a}\n`)
      put(`c${i}/_schema/b/b.schema.yaml`, `x-extends: a\n${b}\n`)
      assert.deepEqual(recordSkeleton(at(`c${i}`), 'b'), want, `case ${i}`)
      newRecord(at(`c${i}`), 'b', 'X', { values })
      assert.deepEqual(report(`c${i}`).errors, [])
    }
  })

  test('a recursive branch ends', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [n]
$defs: { n: { default: 1, anyOf: [{ $ref: "#/$defs/n" }, { $ref: "#/$defs/n" }] } }
properties: { n: { $ref: "#/$defs/n" } }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'a'), { n: 1 })

    // Wide recursion through allOf, which would take minutes if every path were followed.
    const kinds = Array.from({ length: 12 }, (_, i) => `k${i}`)
    root('w')
    put(
      'w/_schema/a/a.schema.yaml',
      `required: [pet]
$defs:
  pet: { oneOf: [${kinds.map((k) => `{ $ref: "#/$defs/${k}" }`).join(', ')}] }
${kinds.map((k) => `  ${k}: { allOf: [{ $ref: "#/$defs/pet" }, { type: object }] }\n`).join('')}properties:
  pet: { $ref: "#/$defs/pet", default: x }
`,
    )
    assert.deepEqual(recordSkeleton(at('w'), 'a'), { pet: {} })
  })

  test('a default that another oneOf or anyOf branch allows stays', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      `required: [state, tag, level]
properties:
  state: { anyOf: [{ enum: [open, closed] }, { type: "null" }], default: null }
  tag: { oneOf: [{ enum: [a, b] }, { type: string, pattern: "^x-" }], default: x-own }
  level: { type: string, default: d }
`,
    )
    put(
      'c/_schema/b/b.schema.yaml',
      'x-extends: a\nproperties:\n  level: { oneOf: [{ enum: [p, q] }, { enum: [d] }] }\n',
    )
    for (const type of ['a', 'b']) {
      assert.deepEqual(recordSkeleton(at('c'), type), { state: null, tag: 'x-own', level: 'd' })
      newRecord(at('c'), type, 'X', { values: {} })
    }
    assert.deepEqual(report('c').errors, [])
  })

  test('a required field named like a prototype key is data', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.json',
      '{"required":["__proto__","toString"],"properties":{"__proto__":{"type":"object"}}}',
    )
    const data = recordSkeleton(at('c'), 'a')
    assert.deepEqual(Object.keys(data), ['__proto__', 'toString'])
    assert.equal(Object.getPrototypeOf(data), Object.prototype)
  })

  test('an object default fills the required fields of every type', () => {
    root('c')
    put(
      'c/_schema/a/a.schema.yaml',
      'required: [d]\nproperties:\n  d: { type: object, required: [p, q], properties: { p: { type: integer } } }\n',
    )
    put('c/_schema/b/b.schema.yaml', 'x-extends: a\nproperties:\n  d: { default: { q: 1 } }\n')
    assert.deepEqual(recordSkeleton(at('c'), 'b'), { d: { p: 0, q: 1 } })
  })

  test('refuses a file that would be no record', () => {
    root('c')
    put('c/_schema/docs/docs.schema.yaml', 'x-record-file: README.md\n')
    put('c/_schema/notes/notes.schema.yaml', '')
    const refused = (type: string, id: string, folder: boolean, why: RegExp): void => {
      assert.throws(() => newRecord(at('c'), type, id, { folder }), why)
    }
    refused('docs', 'README', false, /documents the type/)
    refused('docs', '_x', true, /starts with _ holds narrative/)
    refused('notes', 'node_modules', true, /leaves out node_modules/)
    refused('notes', 'notes.schema', false, /name of a schema file/)
    put('c/_schema/odd/odd.schema.yaml', 'x-record-file: X.schema.md\n')
    refused('odd', 'X', true, /name of a schema file/)
    refused('notes', 'x.corpus-schema', false, /name of a root file/)
    refused('notes', 'x.corpus-schema', true, /name of a root file/)
    assert.deepEqual([readdirSync(at('c/docs')), readdirSync(at('c/notes'))], [[], []])
    assert.equal(newRecord(at('c'), 'notes', 'node_modules'), 'notes/node_modules.md')
    assert.equal(newRecord(at('c'), 'docs', '_x'), 'docs/_x.md')
    assert.equal(newRecord(at('c'), 'docs', 'README', { folder: true }), 'docs/README/README.md')
    assert.deepEqual(report('c').files.get('docs')?.size, 2)
  })

  test('writes a folder record in the syntax of an x-record-file, and refuses a format not allowed', () => {
    root('c', { extra: 'formats: [md, json]\n' })
    put(
      'c/_schema/j/j.schema.yaml',
      'x-record-file: record.json\nrequired: [n]\nproperties:\n  n: { type: integer }\n',
    )
    newRecord(at('c'), 'j', 'A', { folder: true })
    assert.equal(readFileSync(at('c/j/A/record.json'), 'utf8'), '{\n  "n": 0\n}\n')
    put('c/_schema/y/y.schema.yaml', 'x-record-file: record.yaml\n')
    assert.throws(
      () => newRecord(at('c'), 'y', 'A', { folder: true }),
      /yaml is not in the corpus's formats/,
    )
  })
})

describe('if, then and else', () => {
  const STEPS = `type: object
required: [step]
properties:
  step: { enum: [build, test, ship] }
allOf:
  - if: { properties: { step: { const: build } } }
    then:
      required: [artifact]
      properties: { artifact: { type: string, default: out.zip } }
  - if: { properties: { step: { const: test } }, required: [step] }
    then:
      required: [suite]
      properties: { suite: { type: object, required: [passed], properties: { passed: { type: integer } } } }
    else:
      required: [owner]
`
  beforeEach(() => {
    root('c')
    put('c/_schema/steps/steps.schema.yaml', STEPS)
  })

  test('the branch a given value settles is in the skeleton', () => {
    assert.deepEqual(recordSkeleton(at('c'), 'steps', { step: 'build' }), {
      step: 'build',
      artifact: 'out.zip',
      owner: '',
    })
    assert.deepEqual(recordSkeleton(at('c'), 'steps', { step: 'test' }), {
      step: 'test',
      suite: { passed: 0 },
    })
  })

  test('an if on a value not known adds no branch', () => {
    assert.deepEqual(recordSkeleton(at('c'), 'steps'), { step: '<build | test | ship>' })
  })

  test("a type's own const settles an if of the type it builds on", () => {
    put(
      'c/_schema/builds/builds.schema.yaml',
      'x-extends: steps\nproperties:\n  step: { const: build }\n',
    )
    assert.deepEqual(recordSkeleton(at('c'), 'builds'), {
      step: 'build',
      artifact: 'out.zip',
      owner: '',
    })
  })

  test('a branch can settle another, and an if can sit in a nested object', () => {
    put(
      'c/_schema/runs/runs.schema.yaml',
      `type: object
required: [kind]
if: { properties: { kind: { const: a } } }
then:
  required: [mode]
  properties: { mode: { const: fast } }
  if: { properties: { mode: { const: fast } } }
  then: { required: [at] }
properties:
  at:
    type: object
    required: [host]
    if: { properties: { host: { const: local } } }
    then: { required: [port], properties: { port: { type: integer } } }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'runs', { kind: 'a', at: { host: 'local' } }), {
      kind: 'a',
      mode: 'fast',
      at: { host: 'local', port: 0 },
    })
  })

  test('an if on a value that may be no object adds no branch', () => {
    put(
      'c/_schema/claims/claims.schema.yaml',
      `type: object
required: [source, tags]
properties:
  source:
    if: { type: string }
    then: { minLength: 1 }
    else: { type: object, required: [url] }
  tags:
    type: array
    minItems: 1
    items: { if: { type: string }, else: { type: object, required: [name] } }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'claims'), { source: '', tags: [''] })
    assert.deepEqual(recordSkeleton(at('c'), 'claims', { source: { title: 'T' } }), {
      source: { url: '', title: 'T' },
      tags: [''],
    })
  })

  test('an if on an optional field with no value given adds no branch, at any depth', () => {
    const kinds = `if: { properties: { kind: { const: a } } }
    then: { required: [alpha] }
    else: { required: [beta] }`
    put(
      'c/_schema/kinds/kinds.schema.yaml',
      `type: object
required: [part]
allOf:
  - ${kinds}
  - if: { properties: { part: { properties: { kind: { const: a } } } } }
    then: { required: [gamma] }
properties: { part: { type: object } }
`,
    )
    assert.deepEqual(recordSkeleton(at('c'), 'kinds'), { part: {} })
    assert.deepEqual(recordSkeleton(at('c'), 'kinds', { part: {} }), { part: {} })
    assert.deepEqual(recordSkeleton(at('c'), 'kinds', { kind: 'b' }), {
      part: {},
      beta: '',
      kind: 'b',
    })
  })

  test('the given values are not changed', () => {
    const values = { step: 'test', suite: { name: 's' } }
    const got = recordSkeleton(at('c'), 'steps', values)
    assert.deepEqual(got, { step: 'test', suite: { passed: 0, name: 's' } })
    assert.deepEqual(values, { step: 'test', suite: { name: 's' } })
  })

  test('newRecord fills the branch its values settle, and the record is valid', () => {
    newRecord(at('c'), 'steps', 'One', { values: { step: 'test', suite: { passed: 3 } } })
    assert.deepEqual(report().errors, [])
    assert.deepEqual(report().records.get('steps')?.get('One'), {
      step: 'test',
      suite: { passed: 3 },
    })
  })
})

describe('a type uses gives, with no folder yet', () => {
  beforeEach(() => {
    org()
    root('c', { extends: { org: '../org' }, uses: 'org/*' })
  })

  test('has a skeleton, and newRecord makes its folder', () => {
    assert.deepEqual(report().errors, [])
    assert.deepEqual(recordSkeleton(at('c'), 'principles'), { statement: '' })
    assert.equal(newRecord(at('c'), 'principles', 'Be Brief'), 'principles/Be Brief.md')
    assert.deepEqual([...(report().records.get('principles')?.keys() ?? [])], ['Be Brief'])
  })

  test('is not one whose name another folder has', () => {
    put('c/Principles/notes.txt', '')
    assert.throws(() => recordSkeleton(at('c'), 'principles'), /no such type/)
  })
})
