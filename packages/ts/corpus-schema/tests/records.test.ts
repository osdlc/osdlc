import assert from 'node:assert/strict'
import { describe, test } from 'vitest'

import { syncCorpus } from '../src/sync.ts'
import { scratch } from './corpora.ts'

const { at, put, root, report, errors, warnings } = scratch('records')

/** A corpus `c` with a principles type whose ids are `P-` and four digits. */
const principles = (extra = ''): void => {
  root('c')
  put(
    'c/_schema/principles/principles.schema.yaml',
    `type: object\nx-id-pattern: "^P-[0-9]{4}$"\n${extra}`,
  )
}

describe('ids from x-id-pattern', () => {
  test('the id is the longest part of the stem, ending before a -, that the pattern matches', () => {
    principles()
    put('c/principles/P-0002-be-kind.md', '---\n---\n')
    put('c/principles/P-0003.md', '---\n---\n')
    const r = report()
    assert.deepEqual(r.errors, [])
    assert.deepEqual([...(r.records.get('principles')?.keys() ?? [])].sort(), ['P-0002', 'P-0003'])
    assert.equal(r.files.get('principles')?.get('P-0002'), 'principles/P-0002-be-kind.md')
  })

  test('a stem with no matching part is an error, and two files with one id collide', () => {
    principles()
    put('c/principles/Q-0001-x.md', '---\n---\n')
    put('c/principles/P-0002-a.md', '---\n---\n')
    put('c/principles/P-0002-b.md', '---\n---\n')
    assert.deepEqual(errors().sort(), [
      'principles/P-0002-b.md: id: "P-0002" is also principles/P-0002-a.md',
      'principles/Q-0001-x.md: id: "Q-0001-x" does not match x-id-pattern ^P-[0-9]{4}$',
    ])
  })

  test('a pattern the whole stem matches keeps the whole stem as the id', () => {
    root('c')
    put('c/_schema/notes/notes.schema.yaml', 'type: object\nx-id-pattern: "^[A-Z]"\n')
    put('c/notes/Be-Kind-Today.md', '---\n---\n')
    assert.deepEqual([...(report().records.get('notes')?.keys() ?? [])], ['Be-Kind-Today'])
  })

  test('a reference by id names a record by its id or its whole stem', () => {
    principles()
    put('c/principles/P-0002-be-kind.md', '---\n---\n')
    put(
      'c/_schema/notes/notes.schema.yaml',
      'type: object\nproperties:\n  see: { type: array, items: { type: string, x-ref: principles, x-ref-form: wikilink } }\n',
    )
    put('c/notes/N.md', '---\nsee: ["[[P-0002]]", "[[P-0002-be-kind]]", "[[p-0002]]"]\n---\n')
    assert.deepEqual(errors(), [])
  })

  test("the data's id, when present, must be the record's id", () => {
    principles()
    put('c/principles/P-0002-be-kind.md', '---\nid: P-0002\n---\n')
    put('c/principles/P-0003-x.md', '---\nid: P-0004\n---\n')
    put('c/principles/P-0005-x.md', '---\nid: 5\n---\n')
    const r = report()
    assert.deepEqual(r.errors.sort(), [
      `principles/P-0003-x.md: id: must be the record's id, "P-0003"`,
      `principles/P-0005-x.md: id: must be the record's id, "P-0005"`,
    ])
    assert.deepEqual([...(r.records.get('principles')?.keys() ?? [])], ['P-0002'])
  })
})

describe('wikilinks by id', () => {
  test('a wikilink that matches no file names a record by id', () => {
    principles()
    put('c/principles/P-0002-be-kind.md', '---\n---\n')
    put('c/_schema/notes/notes.schema.yaml', 'type: object\n')
    put('c/notes/N.md', 'See [[P-0002]] and [[P-0002#Why|why]].\n')
    const r = report()
    assert.deepEqual(r.errors, [])
    assert.equal(r.warnings.length, 2)
  })

  test('an id two records share is ambiguous', () => {
    principles()
    put('c/principles/P-0002-be-kind.md', '---\n---\n')
    put('c/_schema/rules/rules.schema.yaml', 'type: object\nx-id-pattern: "^P-[0-9]{4}$"\n')
    put('c/rules/P-0002-review.md', '---\n---\n')
    put('c/_schema/notes/notes.schema.yaml', 'type: object\n')
    put('c/notes/N.md', 'See [[P-0002]].\n')
    assert.deepEqual(errors(), [
      'notes/N.md: body: [[P-0002]]: ambiguous, the id of principles/P-0002-be-kind.md, rules/P-0002-review.md',
    ])
  })

  test("a referenced corpus's record by id is a link into its copy", () => {
    root('org', { level: 1 })
    put('org/_schema/principles/principles.schema.yaml', 'x-id-pattern: "^P-[0-9]{4}$"\n')
    put('org/principles/P-0002-be-kind.md', '---\n---\n')
    root('c', { references: { org: '../org' } })
    put('c/_schema/notes/notes.schema.yaml', 'type: object\n')
    put('c/notes/N.md', 'See [[P-0002]].\n')
    assert.deepEqual(errors(), [
      '_references/org: (copy): missing, and a file links into it; run corpus-schema sync',
    ])
    assert.deepEqual(syncCorpus(at('c')).errors, [])
    assert.deepEqual(errors(), [])
  })
})

describe('x-record-file', () => {
  test('a folder holding the named file is a record folder, its id from the folder name', () => {
    principles('x-record-file: README.md\n')
    put('c/principles/README.md', 'The type, documented.\n')
    put('c/principles/P-0002-be-kind/README.md', '---\nid: P-0002\n---\n')
    put('c/principles/P-0002-be-kind/examples/Daily.md', 'Not a record.\n')
    put('c/principles/P-0002-be-kind/evidence/README.md', 'Not a record folder.\n')
    put('c/principles/P-0003-ship-small.md', '---\n---\n')
    const r = report()
    assert.deepEqual(r.errors, [])
    assert.deepEqual(
      r.files.get('principles')?.get('P-0002'),
      'principles/P-0002-be-kind/README.md',
    )
    assert.equal(r.records.get('principles')?.size, 2)
  })

  test('a record file named for its folder is one record', () => {
    principles('x-record-file: P-0002.md\n')
    put('c/principles/P-0002/P-0002.md', '---\n---\n')
    const r = report()
    assert.deepEqual(r.errors, [])
    assert.equal(r.files.get('principles')?.get('P-0002'), 'principles/P-0002/P-0002.md')
  })

  test('a record folder holds one record file', () => {
    principles('x-record-file: README.md\n')
    put('c/principles/P-0002/README.md', '---\n---\n')
    put('c/principles/P-0002/P-0002.md', '---\n---\n')
    assert.deepEqual(errors(), [
      'principles/P-0002/README.md: (file): a record folder holds one record file, and principles/P-0002/P-0002.md is one',
    ])
  })

  test('the value must be a file name with a record extension, at the schema root', () => {
    root('c')
    put('c/_schema/a/a.schema.yaml', 'type: object\nx-record-file: docs/README.md\n')
    put('c/_schema/b/b.schema.yaml', 'type: object\nx-record-file: README.txt\n')
    put(
      'c/_schema/d/d.schema.yaml',
      'type: object\nproperties:\n  x: { x-record-file: README.md }\n',
    )
    assert.deepEqual(errors().sort(), [
      '_schema/a/a.schema.yaml: x-record-file: must be a file name with a .md, .yaml or .json extension, such as README.md',
      '_schema/b/b.schema.yaml: x-record-file: must be a file name with a .md, .yaml or .json extension, such as README.md',
      '_schema/d/d.schema.yaml: properties.x: x-record-file sits only at the schema root',
    ])
  })

  test('a type that extends or uses a parent type takes its x-record-file', () => {
    root('sdlc')
    put(
      'sdlc/_schema/decisions/decisions.schema.yaml',
      'type: object\nx-id-pattern: "^D-[0-9]{4}$"\nx-record-file: README.md\n',
    )
    root('c', { extends: { sdlc: '../sdlc' }, uses: 'sdlc/decisions' })
    put('c/decisions/D-0001-split/README.md', '---\n---\n')
    put('c/decisions/D-0001-split/notes.md', 'Narrative.\n')
    assert.deepEqual([...(report().records.get('decisions')?.keys() ?? [])], ['D-0001'])
  })
})

describe('narrative in a type folder', () => {
  test('a folder whose name starts with _ holds narrative, at any depth', () => {
    principles()
    put('c/principles/_attachments/notes.md', 'Not a record.\n')
    put('c/principles/sub/_drafts/idea.md', 'Not a record.\n')
    put('c/principles/sub/P-0001.md', '---\n---\n')
    const r = report()
    assert.deepEqual(r.errors, [])
    assert.deepEqual([...(r.records.get('principles')?.keys() ?? [])], ['P-0001'])
  })
})

describe('schema and reference values', () => {
  test('a null x-ref value refers to nothing, and the schema says whether it is allowed', () => {
    root('c')
    put('c/_schema/tasks/tasks.schema.yaml', 'type: object\n')
    put(
      'c/_schema/notes/notes.schema.yaml',
      'type: object\nproperties:\n  parent: { type: [string, "null"], x-ref: tasks, x-ref-form: wikilink }\n  after: { type: array, items: { type: [string, "null"], x-ref: tasks, x-ref-form: id } }\n  strict: { type: string, x-ref: tasks }\n',
    )
    put('c/notes/N.md', '---\nparent: null\nafter: [null]\nstrict: null\n---\n')
    assert.deepEqual(errors(), ['notes/N.md: strict: must be string'])
  })

  test("a schema's links sit only in title, description and $comment", () => {
    root('c')
    put(
      'c/_schema/notes/notes.schema.yaml',
      'type: object\ndescription: "See [gone](gone.md)."\nproperties:\n  a: { type: string, pattern: "^\\\\[\\\\[.*\\\\]\\\\]$", enum: ["[[x]]"], $comment: "[[nowhere]]" }\n',
    )
    assert.deepEqual(errors().sort(), [
      '_schema/notes/notes.schema.yaml: description: gone.md: no such file',
      '_schema/notes/notes.schema.yaml: properties.a.$comment: [[nowhere]]: no file matches',
    ])
    assert.deepEqual(warnings(), [])
  })
})

describe('hints for supporting files outside a record folder', () => {
  const study = (): void => {
    root('c')
    put('c/_schema/study/study.schema.yaml', 'type: object\nrequired: [title]\n')
    put('c/study/a.md', '---\ntitle: A\n---\n')
    put('c/study/b.md', '---\ntitle: B\n---\n')
  }

  test('a failing file in a subfolder with no record file says the folder is not a record folder', () => {
    study()
    put('c/study/perf-run/config.yaml', 'x: 1\n')
    const [e] = errors().filter((m) => m.startsWith('study/perf-run/config.yaml:'))
    assert.match(e ?? '', /not a record folder: perf-run\/ has no perf-run\.md/)
    assert.match(e ?? '', /add study\/perf-run\/perf-run\.md \(or set x-record-file\)/)
    assert.match(e ?? '', /under a folder starting with _/)
    assert.ok(!(e ?? '').includes('\n'))
  })

  test('a file that fails to parse in a subfolder gets the hint on its one line', () => {
    study()
    put('c/study/perf-run/results.md', '---\na: [1\n---\n')
    const e = errors().filter((m) => m.startsWith('study/perf-run/results.md:'))
    assert.equal(e.length, 1)
    assert.match(e[0] ?? '', /\(data\).*not a record folder: perf-run\//)
    assert.ok(!(e[0] ?? '').includes('\n'))
  })

  test('no hint for a yaml file when records are not mostly .md', () => {
    root('c')
    put('c/_schema/study/study.schema.yaml', 'type: object\nrequired: [title]\n')
    put('c/study/a.md', '---\ntitle: A\n---\n')
    put('c/study/b.yaml', 'title: B\n')
    put('c/study/c.yaml', 'x: 1\n')
    const e = errors().filter((m) => m.startsWith('study/c.yaml:'))
    assert.ok(e.length > 0)
    assert.ok(e.every((m) => !m.includes('mostly')))
    put('c/study/d.md', '---\ntitle: D\n---\n')
    assert.ok(errors().some((m) => m.startsWith('study/c.yaml:') && !m.includes('mostly')))
  })

  test('a .yml file in a subfolder and a yaml file among .md records get a hint', () => {
    study()
    put('c/study/perf-run/config.yml', 'x: 1\n')
    put('c/study/config.yaml', 'x: 1\n')
    const all = errors()
    assert.match(all.find((m) => m.startsWith('study/perf-run/config.yml:')) ?? '', /record folder/)
    assert.match(all.find((m) => m.startsWith('study/config.yaml:')) ?? '', /mostly \.md/)
    put('c/study/old.yml', 'x: 1\n')
    assert.match(errors().find((m) => m.startsWith('study/old.yml:')) ?? '', /rename it to \.yaml/)
  })

  test('the hint names the declared x-record-file, and a deeper folder by its own name', () => {
    root('c')
    put(
      'c/_schema/study/study.schema.yaml',
      'type: object\nrequired: [title]\nx-record-file: README.md\n',
    )
    put('c/study/a/b/data.md', '---\n---\n')
    const [e] = errors().filter((m) => m.startsWith('study/a/b/data.md:'))
    assert.match(e ?? '', /b\/ has no README\.md/)
    assert.match(e ?? '', /add study\/a\/b\/README\.md\./)
    assert.doesNotMatch(e ?? '', /or set x-record-file/)
  })

  test('the hint suggests a record file in a format the corpus allows', () => {
    root('c', { extra: 'formats: [json]\n' })
    put('c/_schema/study/study.schema.json', '{"type":"object"}\n')
    put('c/study/perf-run/notes.md', '---\n---\n')
    const [e] = errors().filter((m) => m.startsWith('study/perf-run/notes.md:'))
    assert.match(e ?? '', /perf-run\/ has no perf-run\.json/)
  })

  test('a failing .md record at the top of a type folder gets no hint', () => {
    study()
    put('c/study/c.md', '---\n---\n')
    const e = errors().filter((m) => m.startsWith('study/c.md:'))
    assert.ok(e.length > 0)
    assert.ok(e.every((m) => !m.includes('\n')))
  })
})
