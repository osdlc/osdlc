import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'vitest'

import { migrateCorpus } from '../src/migrate.ts'
import { validateCorpus } from '../src/validate.ts'

let dir = ''
// Not the helper in corpora.ts: these corpora start in the layout migrate moves from.
const put = (rel: string, text: string): void => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), text)
}
const read = (rel: string): string => readFileSync(join(dir, rel), 'utf8')
const migrate = () => migrateCorpus(dir)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'corpus-schema-migrate-'))
  put('c.corpus-schema.yaml', 'corpus-schema: 0\nformats: [md, yaml, json]\n')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('migrateCorpus', () => {
  test('moves each schema file at the root into _schema, in any format', () => {
    put('notes/notes.schema.md', '---\ntype: object\n---\n')
    put('notes/A.md', '---\n---\n')
    put('tags/tags.schema.yaml', 'type: object\n')
    put('tags/T.yaml', 'a: 1\n')
    put('cards/cards.schema.json', '{"type": "object"}\n')
    put('cards/C.json', '{}\n')
    const r = migrate()
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.moved, [
      { from: 'cards/cards.schema.json', to: '_schema/cards/cards.schema.json' },
      { from: 'notes/notes.schema.md', to: '_schema/notes/notes.schema.md' },
      { from: 'tags/tags.schema.yaml', to: '_schema/tags/tags.schema.yaml' },
    ])
    assert.deepEqual([r.rewritten, r.abstract], [[], []])
    assert.equal(existsSync(join(dir, 'notes/notes.schema.md')), false)
    assert.equal(read('_schema/notes/notes.schema.md'), '---\ntype: object\n---\n')
    const report = validateCorpus(dir)
    assert.deepEqual(report.errors, [])
    assert.deepEqual([...report.records.keys()], ['cards', 'notes', 'tags'])
  })

  test('a second run changes nothing, and a corpus with no schema file to move is left alone', () => {
    put('notes/notes.schema.md', '---\ntype: object\n---\n')
    put('notes/A.md', '---\n---\n')
    migrate()
    const again = migrate()
    assert.deepEqual([again.moved, again.rewritten, again.abstract, again.errors], [[], [], [], []])
  })

  test('a moved schema file keeps its links pointing at the same files', () => {
    put(
      'notes/notes.schema.md',
      '---\ndescription: "See [A](A.md) and [the tags](../tags/tags.schema.yaml)."\n---\n\nSuch as [A](A.md#top "a title"), <https://example.org>, [web](https://example.org/a.md), [here](#here), [[A]] and [[A|the note]].\n\n```\n[code](A.md)\n```\n',
    )
    put('notes/A.md', '---\n---\n')
    put('tags/tags.schema.yaml', 'description: "Used by [notes](../notes/notes.schema.md)."\n')
    put('tags/T.yaml', 'a: 1\n')
    const r = migrate()
    assert.deepEqual(r.errors, [])
    // Two schema files that both moved keep the same path between them.
    assert.deepEqual(r.rewritten, ['_schema/notes/notes.schema.md'])
    assert.equal(
      read('_schema/notes/notes.schema.md'),
      '---\ndescription: "See [A](../../notes/A.md) and [the tags](../tags/tags.schema.yaml)."\n---\n\nSuch as [A](../../notes/A.md#top "a title"), <https://example.org>, [web](https://example.org/a.md), [here](#here), [[../../notes/A]] and [[../../notes/A|the note]].\n\n```\n[code](A.md)\n```\n',
    )
    assert.equal(
      read('_schema/tags/tags.schema.yaml'),
      'description: "Used by [notes](../notes/notes.schema.md)."\n',
    )
    assert.deepEqual(validateCorpus(dir).errors, [])
  })

  test('a link to a moved schema file is rewritten, in records, the root file and narrative', () => {
    put(
      'c.corpus-schema.yaml',
      'corpus-schema: 0\ndescription: "Start at [notes](notes/notes.schema.md)."\n',
    )
    put('notes/notes.schema.md', '---\ntype: object\n---\n')
    put(
      'notes/A.md',
      '---\nsee: "[schema](notes.schema.md)"\n---\n\nThe [schema](<notes.schema.md#fields>) and [[notes.schema]].\n',
    )
    put('notes/Deep Folder/B.md', '---\n---\n\n[up](../notes.schema.md) and [A](../A.md).\n')
    put('guide/README.md', 'Read [the schema](../notes/notes.schema.md).\n')
    const r = migrate()
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.rewritten, [
      'c.corpus-schema.yaml',
      'guide/README.md',
      'notes/A.md',
      'notes/Deep Folder/B.md',
    ])
    assert.equal(
      read('c.corpus-schema.yaml'),
      'corpus-schema: 0\ndescription: "Start at [notes](_schema/notes/notes.schema.md)."\n',
    )
    assert.equal(
      read('notes/A.md'),
      '---\nsee: "[schema](../_schema/notes/notes.schema.md)"\n---\n\nThe [schema](<../_schema/notes/notes.schema.md#fields>) and [[../_schema/notes/notes.schema]].\n',
    )
    assert.equal(
      read('notes/Deep Folder/B.md'),
      '---\n---\n\n[up](../../_schema/notes/notes.schema.md) and [A](../A.md).\n',
    )
    assert.equal(read('guide/README.md'), 'Read [the schema](../_schema/notes/notes.schema.md).\n')
    assert.deepEqual(validateCorpus(dir).errors, [])
  })

  test('a type whose folder held only its schema file gets x-abstract, in each format', () => {
    put('a/a.schema.md', '---\ntype: object\n---\n\nProse.\n')
    put('b/b.schema.md', 'No data, only prose.\n')
    put('c/c.schema.yaml', '# a comment\ntype: object\n')
    put('d/d.schema.yaml', '')
    put('e/e.schema.json', '{\n  "type": "object"\n}\n')
    put('f/f.schema.json', '{}\n')
    put('f/empty/.gitkeep', '')
    put('g/g.schema.yaml', 'type: object\n')
    put('g/.gitkeep', '')
    const r = migrate()
    assert.deepEqual(r.errors, [])
    assert.deepEqual(
      r.abstract,
      ['a', 'b', 'c', 'd', 'e'].map(
        (n) =>
          `_schema/${n}/${n}.schema.${{ a: 'md', b: 'md', c: 'yaml', d: 'yaml', e: 'json' }[n]}`,
      ),
    )
    assert.equal(
      read('_schema/a/a.schema.md'),
      '---\nx-abstract: true\ntype: object\n---\n\nProse.\n',
    )
    assert.equal(
      read('_schema/b/b.schema.md'),
      '---\nx-abstract: true\n---\n\nNo data, only prose.\n',
    )
    assert.equal(read('_schema/c/c.schema.yaml'), 'x-abstract: true\n# a comment\ntype: object\n')
    assert.equal(read('_schema/d/d.schema.yaml'), 'x-abstract: true\n')
    assert.equal(
      read('_schema/e/e.schema.json'),
      '{\n  "x-abstract": true,\n  "type": "object"\n}\n',
    )
    // A folder that still holds a file, a hidden one included, stays, and so the type has records.
    assert.equal(read('_schema/f/f.schema.json'), '{}\n')
    assert.equal(existsSync(join(dir, 'g')), true)
    assert.equal(existsSync(join(dir, 'a')), false)
    assert.deepEqual(validateCorpus(dir).errors, [])
  })

  test('a schema keeps a link outside its prose, such as the default of an x-ref field', () => {
    const schema = (link: string): string =>
      `description: "Start at [B](${link})."\nproperties:\n  next: { type: string, x-ref: notes, default: "[B](B.md)" }\n`
    put('notes/notes.schema.yaml', schema('B.md'))
    put('notes/B.md', '---\n---\n')
    const r = migrate()
    assert.deepEqual([r.errors, r.rewritten], [[], ['_schema/notes/notes.schema.yaml']])
    assert.equal(read('_schema/notes/notes.schema.yaml'), schema('../../notes/B.md'))
  })

  test('x-abstract: false says nothing, so a type with no records still gets x-abstract: true', () => {
    put('a/a.schema.yaml', 'x-abstract: false\ntype: object\n')
    put('b/b.schema.json', '{ "x-abstract": false }\n')
    put(
      'c/c.schema.md',
      '---\n# kept\nx-abstract: false\ntype: object\n---\n\nProse: x-abstract: false.\n',
    )
    const r = migrate()
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.abstract, [
      '_schema/c/c.schema.md',
      '_schema/a/a.schema.yaml',
      '_schema/b/b.schema.json',
    ])
    assert.equal(read('_schema/b/b.schema.json'), '{ "x-abstract": true }\n')
    assert.equal(
      read('_schema/c/c.schema.md'),
      '---\n# kept\nx-abstract: true\ntype: object\n---\n\nProse: x-abstract: false.\n',
    )
    assert.deepEqual(validateCorpus(dir).errors, [])
  })

  test('a schema file whose place is taken is not moved, and one below the root is left', () => {
    put('notes/notes.schema.md', '---\n---\n')
    put('_schema/notes/notes.schema.md', '---\n---\n')
    put('notes/A.md', '---\n---\n')
    put('guide/deep/deep.schema.yaml', '')
    const r = migrate()
    assert.deepEqual(r.errors, [
      '_schema/notes/notes.schema.md: (file): already exists, so notes/notes.schema.md is not moved',
    ])
    assert.deepEqual(r.moved, [])
    assert.equal(existsSync(join(dir, 'guide/deep/deep.schema.yaml')), true)
  })

  test('a nested corpus and the copies under _references are not touched', () => {
    put('notes/notes.schema.md', '---\n---\n')
    put('notes/A.md', '---\n---\n')
    put('inner/inner.corpus-schema.yaml', 'corpus-schema: 0\n')
    put('inner/tags/tags.schema.yaml', '')
    put('_references/org/principles/principles.schema.yaml', '')
    const r = migrate()
    assert.deepEqual(r.moved, [
      { from: 'notes/notes.schema.md', to: '_schema/notes/notes.schema.md' },
    ])
    assert.equal(existsSync(join(dir, 'inner/tags/tags.schema.yaml')), true)
    assert.equal(existsSync(join(dir, '_references/org/principles/principles.schema.yaml')), true)
  })
})
