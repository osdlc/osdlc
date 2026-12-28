import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'vitest'

import { loadCorpus } from '../src/index.ts'
import { PROBLEM_CODES, problemLine } from '../src/problems.ts'
import { validateCorpus } from '../src/validate.ts'
import { FAMILY_DIR, readSuite } from './conformance.ts'
import { scratch } from './corpora.ts'

const { put, root, org, report, at } = scratch('problems')

const SCHEMA = `type: object
required: [title]
additionalProperties: false
properties:
  title: { type: string }
  steps:
    type: array
    items:
      type: object
      required: [rank]
      properties:
        rank: { type: integer }
        after: { type: string, x-ref: tasks, x-ref-form: id }
  see: { type: array, items: { type: string, x-ref: tasks } }
`

describe('problems', () => {
  test('are the lines of errors and warnings, as data, in every corpus of the suite', () => {
    const seen = new Set<string>()
    for (const { cases } of Object.values(readSuite().sections))
      for (const { name, input } of cases) {
        const { errors, warnings, problems } = validateCorpus(join(FAMILY_DIR, input.corpus))
        const lines = (severity: string): string[] =>
          problems.filter((p) => p.severity === severity).map(problemLine)
        assert.deepEqual(lines('error'), errors, name)
        assert.deepEqual(lines('warning'), warnings, name)
        assert.deepEqual(loadCorpus(join(FAMILY_DIR, input.corpus)).problems, problems, name)
        for (const p of problems) seen.add(p.code)
      }
    assert.ok(seen.size > 40, `${seen.size} codes seen`)
  })

  test('the guide lists each code once, and no other', () => {
    const guide = readFileSync(join(import.meta.dirname, '../docs/guide/corpus-schema.md'), 'utf8')
    const section = guide.split('### Problem codes')[1]?.split('\n### ')[0] ?? ''
    const listed = [...section.matchAll(/^\| `([a-z0-9_]+)`/gm)].map((m) => m[1])
    assert.deepEqual(listed, [...PROBLEM_CODES])
    assert.deepEqual([...PROBLEM_CODES], [...PROBLEM_CODES].sort())
  })

  test('hold the place of a field, and the keyword a value fails', () => {
    root('c')
    put('c/_schema/tasks/tasks.schema.yaml', SCHEMA)
    put('c/tasks/A.md', '---\ntitle: A\nsteps: [{ rank: 1 }, { rank: high }, {}]\nmore: 1\n---\n')
    put(
      'c/tasks/B.md',
      '---\ntitle: B\nsteps: [{ rank: 1, after: Z }]\nsee: ["[A](A.md)", "[C](C.md)"]\n---\n[x](x.md)\n',
    )
    const found = report().problems.map(({ code, field, path, keyword }) => [
      code,
      field,
      path,
      keyword,
    ])
    assert.deepEqual(
      found.sort((a, b) => (String(a) < String(b) ? -1 : 1)),
      [
        ['link_broken', 'body', [], undefined],
        ['link_broken', 'see', ['see', 1], undefined],
        ['ref_unresolved', 'steps.0.after', ['steps', 0, 'after'], undefined],
        ['schema_mismatch', 'more', ['more'], 'additionalProperties'],
        ['schema_mismatch', 'steps.1.rank', ['steps', 1, 'rank'], 'type'],
        ['schema_mismatch', 'steps.2.rank', ['steps', 2, 'rank'], 'required'],
      ],
    )
  })

  test("have no place in the data for an id or a format, which a file's name gives", () => {
    root('c')
    put('c/_schema/tasks/tasks.schema.yaml', 'type: object\nx-id-pattern: "^T"\n')
    put('c/tasks/A.md', '')
    put('c/tasks/T.yaml', '')
    const found = report().problems.map(({ code, field, path }) => [code, field, path])
    assert.deepEqual(found, [
      ['id_pattern_mismatch', 'id', []],
      ['record_format_not_allowed', 'format', []],
    ])
  })

  test('name the place in a schema or a root file', () => {
    org()
    root('c', { extends: { org: '../org' }, references: { gone: '../gone' } })
    put(
      'c/_schema/tasks/tasks.schema.yaml',
      'type: object\nproperties:\n  a: { type: array, items: { type: string, x-ref: none } }\n  b: { x-files: {} }\n',
    )
    const found = report().problems.map(({ code, file, path }) => [code, file, path])
    const schema = '_schema/tasks/tasks.schema.yaml'
    assert.deepEqual(found, [
      ['source_unresolved', 'c.corpus-schema.yaml', ['references', 'gone']],
      ['keyword_misplaced', schema, ['properties', 'b']],
      ['type_unresolved', schema, ['properties', 'a', 'items']],
    ])
  })

  test('end with the name of a field that any keyword refuses or misses', () => {
    root('c', { extra: '"(draft)": 1\n' })
    put(
      'c/_schema/tasks/tasks.schema.yaml',
      'type: object\nunevaluatedProperties: false\ndependentRequired: { card: [address] }\nproperties: { card: {} }\n',
    )
    put('c/tasks/A.md', '---\ncard: x\nextra: 2\nmore: 3\n---\n')
    const found = report().problems.map(({ field, path }) => [field, path])
    assert.deepEqual(found.sort(), [
      ['(data)', ['address']],
      ['(draft)', ['(draft)']],
      ['extra', ['extra']],
      ['more', ['more']],
    ])
  })

  test('do not call a field unknown when the rule that describes it did not pass', () => {
    root('c')
    put(
      'c/_schema/tasks/tasks.schema.yaml',
      'type: object\nunevaluatedProperties: false\nproperties: { kind: {} }\nif: { properties: { kind: { const: a } }, required: [kind] }\nthen: { properties: { extra: { type: string } }, required: [other] }\n',
    )
    put('c/tasks/A.md', '---\nkind: a\nextra: x\n---\n')
    const { errors } = report()
    assert.ok(errors.includes('tasks/A.md: other: required'))
    assert.ok(
      errors.includes(
        'tasks/A.md: extra: not allowed: an unknown field, or one of a rule that did not pass',
      ),
    )
    assert.ok(!errors.some((e) => e.includes('unknown field') && !e.includes('did not pass')))
  })

  test('have the code of a cycle, and of a link that leaves the corpus', () => {
    put('a/a.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\nextends: { me: ./ }\n')
    assert.deepEqual(
      report('a').problems.map((p) => p.code),
      ['source_cycle'],
    )
    root('c')
    put('c/_schema/x/x.schema.yaml', 'x-extends: y\n')
    put('c/_schema/y/y.schema.yaml', 'x-extends: x\n')
    put('c/_schema/z/z.schema.yaml', 'type: object\n')
    put('c/z/Z.md', '[out](../../a/a.corpus-schema.yaml)\n')
    const codes = report().problems.map((p) => p.code)
    assert.ok(codes.includes('type_cycle'))
    assert.ok(codes.includes('link_leaves_corpus'))
  })

  test('of a fix are in it too', () => {
    root('c')
    put('c/_schema/tasks/tasks.schema.yaml', 'type: object\n')
    put('c/tasks/A.md', '---\n---\n')
    put('c/tasks/sub/B.md', '---\nsee: [[A]]\n---\n[[A]]\n')
    const { problems, warnings } = validateCorpus(at('c'), { fix: true })
    assert.deepEqual(problems.map(problemLine), warnings)
    const codes = [...new Set(problems.map((p) => p.code))].sort()
    assert.deepEqual(codes, ['fix_skipped', 'link_bare_name'])
  })
})
