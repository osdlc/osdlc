import assert from 'node:assert/strict'
import { describe, test } from 'vitest'

import { fileMatcher, filePatternProblem } from '../src/files.ts'
import { scratch } from './corpora.ts'

const { put, root, errors, report } = scratch('files')

/** A corpus `c` with a methods type, a plain record and a record folder, `Survey`. */
const methods = (schema: string): void => {
  root('c')
  put('c/_schema/methods/methods.schema.yaml', `type: object\n${schema}`)
  put('c/methods/Quick check.md', '---\n---\n')
  put('c/methods/Survey/Survey.md', '---\n---\n')
}

describe('file patterns', () => {
  test('a pattern with no / matches a file name at any depth', () => {
    const sql = fileMatcher('*.sql')
    assert.equal(sql('query.sql'), true)
    assert.equal(sql('a/b/query.sql'), true)
    assert.equal(sql('query.sql.bak'), false)
    assert.equal(fileMatcher('README.md')('docs/README.md'), true)
    assert.equal(fileMatcher('README.md')('docs/readme.md'), false)
  })

  test('a pattern with a / matches the whole path, and * and ? stop at /', () => {
    const csv = fileMatcher('results/*.csv')
    assert.equal(csv('results/counts.csv'), true)
    assert.equal(csv('old/results/counts.csv'), false)
    assert.equal(csv('results/2026/counts.csv'), false)
    assert.equal(fileMatcher('run-?/log.txt')('run-1/log.txt'), true)
    assert.equal(fileMatcher('run-?/log.txt')('run-10/log.txt'), false)
  })

  test('{n} matches a number, and any other brace itself', () => {
    const item = fileMatcher('item-{n}.md')
    assert.equal(item('item-1.md'), true)
    assert.equal(item('a/item-0123.md'), true)
    for (const no of ['item-.md', 'item-draft.md', 'item-1a.md', 'item--1.md', 'item-{n}.md'])
      assert.equal(item(no), false, no)
    assert.equal(fileMatcher('{n}/{n}-*.txt')('12/3-x.txt'), true)
    assert.equal(fileMatcher('{x}.md')('{x}.md'), true)
    assert.equal(fileMatcher('{x}.md')('1.md'), false)
  })

  test('** matches any number of path parts, none included', () => {
    const csv = fileMatcher('results/**/*.csv')
    assert.equal(csv('results/counts.csv'), true)
    assert.equal(csv('results/2026/q1/counts.csv'), true)
    assert.equal(csv('other/counts.csv'), false)
    assert.equal(fileMatcher('**')('a/b/c.bin'), true)
    assert.equal(fileMatcher('data/**')('data/a/b.bin'), true)
    assert.equal(fileMatcher('data/**')('data'), true)
  })

  test('every other character matches itself', () => {
    assert.equal(fileMatcher('a.b')('axb'), false)
    assert.equal(fileMatcher('[x].txt')('[x].txt'), true)
    assert.equal(fileMatcher('[x].txt')('x.txt'), false)
    assert.equal(fileMatcher('a+(b).txt')('a+(b).txt'), true)
    for (const name of ['constructor', 'toString', '__proto__']) {
      assert.equal(fileMatcher(`${name}*`)(`${name}.txt`), true)
      assert.equal(fileMatcher(`${name}{n}`)(`${name}7`), true)
    }
  })

  test('a pattern that is not one has a problem', () => {
    for (const bad of ['', '/a', 'a//b', 'a/', 'a\\b', '../a', './a', 'a/**b', '**.csv'])
      assert.notEqual(filePatternProblem(bad), undefined, bad)
    for (const good of ['*.csv', 'a/b', '**', 'a/**/b', '**/a', 'a/**'])
      assert.equal(filePatternProblem(good), undefined, good)
  })
})

describe('x-files', () => {
  test('with no x-files, any other file is allowed', () => {
    methods('')
    put('c/methods/notes.txt', 'x')
    put('c/methods/Survey/query.sql', 'x')
    assert.deepEqual(errors(), [])
  })

  test('record lists the files a record folder may own, by path from that folder', () => {
    methods('x-files:\n  record: ["*.sql", "results/*.csv"]\n')
    put('c/methods/Survey/query.sql', 'x')
    put('c/methods/Survey/results/counts.csv', 'x')
    put('c/methods/Survey/results/old/counts.csv', 'x')
    put('c/methods/Survey/notes.md', 'x')
    // No `type` list, so a file no record owns is free.
    put('c/methods/anything.bin', 'x')
    assert.deepEqual(errors().sort(), [
      'methods/Survey/notes.md: (file): matches no pattern in x-files.record of type methods',
      'methods/Survey/results/old/counts.csv: (file): matches no pattern in x-files.record of type methods',
    ])
  })

  test('type lists the files no record folder owns, and leaves records alone', () => {
    methods('x-record-file: README.md\nx-files:\n  type: ["*.png", "_drafts/**"]\n')
    put('c/methods/diagram.png', 'x')
    put('c/methods/_drafts/a/plan.md', 'x')
    put('c/methods/_attachments/photo.jpg', 'x')
    put('c/methods/data.csv', 'x')
    // The type folder's own record-file name documents the type, so it is an other file.
    put('c/methods/README.md', 'x')
    // No `record` list, so a file a record owns is free.
    put('c/methods/Survey/query.sql', 'x')
    assert.deepEqual(errors().sort(), [
      'methods/README.md: (file): matches no pattern in x-files.type of type methods',
      'methods/_attachments/photo.jpg: (file): matches no pattern in x-files.type of type methods',
      'methods/data.csv: (file): matches no pattern in x-files.type of type methods',
    ])
  })

  test('an empty list allows no file at its level', () => {
    methods('x-files:\n  record: []\n')
    put('c/methods/Survey/query.sql', 'x')
    assert.deepEqual(errors(), [
      'methods/Survey/query.sql: (file): matches no pattern in x-files.record of type methods',
    ])
  })

  test('a file must pass the list of every type up the chain: a child narrows', () => {
    root('p')
    put(
      'p/_schema/methods/methods.schema.yaml',
      'type: object\nx-files:\n  record: ["*.sql", "*.py"]\n',
    )
    root('c', { extends: { p: '../p' } })
    put(
      'c/_schema/surveys/surveys.schema.yaml',
      'x-extends: p/methods\nx-files:\n  record: ["*.sql", "*.csv"]\n',
    )
    put('c/surveys/One/One.md', '---\n---\n')
    put('c/surveys/One/query.sql', 'x')
    put('c/surveys/One/run.py', 'x')
    put('c/surveys/One/counts.csv', 'x')
    assert.deepEqual(errors().sort(), [
      'surveys/One/counts.csv: (file): matches no pattern in x-files.record of type p/methods',
      'surveys/One/run.py: (file): matches no pattern in x-files.record of type surveys',
    ])
  })

  test('a folder that uses a parent type takes its x-files', () => {
    root('p')
    put('p/_schema/methods/methods.schema.yaml', 'type: object\nx-files:\n  record: ["*.sql"]\n')
    root('c', { extends: { p: '../p' }, uses: 'p/methods' })
    put('c/methods/One/One.md', '---\n---\n')
    put('c/methods/One/run.py', 'x')
    assert.deepEqual(errors(), [
      'methods/One/run.py: (file): matches no pattern in x-files.record of type p/methods',
    ])
  })

  test('a value that is not two lists of patterns is an error, and that level is not checked', () => {
    methods('x-files:\n  record: ["/abs", 3]\n  type: "*.png"\n  other: []\n')
    put('c/methods/Survey/query.sql', 'x')
    put('c/methods/data.csv', 'x')
    assert.deepEqual(errors().sort(), [
      '_schema/methods/methods.schema.yaml: x-files.other: x-files holds only the keys type, record and no-record',
      '_schema/methods/methods.schema.yaml: x-files.record.0: a file pattern must not start with /; it is a path from the folder',
      '_schema/methods/methods.schema.yaml: x-files.record.1: a file pattern must be a string',
      '_schema/methods/methods.schema.yaml: x-files.type: must be a list of file patterns',
    ])
    methods('x-files: ["*.sql"]\n')
    assert.deepEqual(errors(), [
      '_schema/methods/methods.schema.yaml: x-files: must be a mapping with the keys type, record and no-record, each a list of file patterns',
    ])
  })

  test("an entry's schema is read in the type's schema file, `$id` or not", () => {
    for (const id of ['', '$id: https://example.com/methods\n']) {
      methods(
        `${id}x-files:\n  record:\n    - { files: "item-{n}.md", schema: { $ref: "#/$defs/item" } }\n$defs:\n  item: { type: object, required: [status] }\n`,
      )
      put('c/methods/Survey/item-1.md', '---\nstatus: open\n---\n')
      put('c/methods/Survey/item-2.md', 'No data.\n')
      assert.deepEqual(errors(), ['methods/Survey/item-2.md: status: required'])
    }
  })

  test("an entry can give a file the type's own schema", () => {
    methods(
      'properties: { rank: { type: integer } }\nx-files:\n  record: [{ files: "*.md", schema: { $ref: "#" } }]\n',
    )
    put('c/methods/Survey/part.md', '---\nrank: high\n---\n')
    assert.deepEqual(errors(), ['methods/Survey/part.md: rank: must be integer'])
  })

  test('a file passes the schema of every entry it matches, up the chain', () => {
    methods(
      'x-files:\n  record:\n    - "*.md"\n    - { files: "*.md", schema: { type: object, required: [a] } }\n    - { files: "p*", schema: { type: object, required: [b] } }\n',
    )
    put(
      'c/_schema/trials/trials.schema.yaml',
      'x-extends: methods\nx-files:\n  record: [{ files: "part.md", schema: { type: object, required: [c] } }]\n',
    )
    put('c/trials/T/T.md', '---\n---\n')
    put('c/trials/T/part.md', '---\n---\n')
    assert.deepEqual(errors().sort(), [
      'trials/T/part.md: a: required',
      'trials/T/part.md: b: required',
      'trials/T/part.md: c: required',
    ])
  })

  test('an entry whose schema does not compile is an error at the entry', () => {
    for (const schema of ['{ $ref: "#/$defs/no" }', '{ type: 5 }', '{ requird: [a] }']) {
      methods(`x-files:\n  record: [{ files: "*.md", schema: ${schema} }]\n`)
      const [first, ...rest] = errors()
      assert.ok(first?.startsWith('_schema/methods/methods.schema.yaml: x-files.record.0.schema: '))
      assert.deepEqual(rest, [])
    }
  })

  test('a folder with no record holds only the files no-record names', () => {
    methods('required: [title]\nx-files:\n  no-record: ["failure.md", "logs/*.txt"]\n')
    put('c/methods/Quick check.md', '---\ntitle: Q\n---\n')
    put('c/methods/Survey/Survey.md', '---\ntitle: S\n---\n')
    put('c/methods/Pilot/failure.md', '')
    put('c/methods/Pilot/logs/run.txt', '')
    assert.deepEqual(errors(), [])
    // One other file, and the folder's files are records again.
    put('c/methods/Pilot/more.md', '---\ntitle: M\n---\n')
    assert.equal(errors().length, 1)
    assert.ok(errors()[0]?.startsWith('methods/Pilot/failure.md: title: required'))
  })

  test('a folder that holds a record folder is not one with no record', () => {
    methods('x-files:\n  no-record: ["**"]\n')
    put('c/methods/old/Trial/Trial.md', '---\n---\n')
    put('c/methods/old/Pilot/failure.md', '')
    const { records, errors: found } = report()
    assert.deepEqual(found, [])
    assert.deepEqual([...(records.get('methods')?.keys() ?? [])].sort(), [
      'Quick check',
      'Survey',
      'Trial',
    ])
  })

  test('x-files below the schema root is an error', () => {
    methods('properties:\n  a:\n    type: object\n    x-files: { record: [] }\n')
    assert.deepEqual(errors(), [
      '_schema/methods/methods.schema.yaml: properties.a: x-files sits only at the schema root',
    ])
  })
})
