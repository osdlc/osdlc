import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, test } from 'vitest'

import { loadCorpus, syncCorpus } from '../src/index.ts'
import { validateCorpus } from '../src/validate.ts'
import { scratch } from './corpora.ts'

const { put, read, at, errors, warnings, report } = scratch('in-place')

/** A corpus `name` of `notes`, whose `see` names a note here or in one of `refs`, all in place. */
const item = (name: string, refs: string[], more = ''): void => {
  const lines = refs.map((r) => `  ${r}: { source: ../${r}, in-place: true }\n`).join('')
  put(
    `${name}/${name}.corpus-schema.yaml`,
    `corpus-schema: 0\nlevel: 2\n${lines + more === '' ? '' : `references:\n${lines}${more}`}`,
  )
  const types = ['notes', ...refs.map((r) => `${r}/notes`)].join(', ')
  put(
    `${name}/_schema/notes/notes.schema.yaml`,
    `type: object\nproperties:\n  see: { type: string, x-ref: [${types}] }\n`,
  )
}
const note = (path: string, see: string, body = ''): void =>
  put(path, `---\nsee: "[x](${see})"\n---\n${body}`)

describe('references in place', () => {
  test('two corpora cite each other, and each is checked against the other', () => {
    item('a', ['b'])
    item('b', ['a'])
    note('a/notes/A.md', '../../b/notes/B.md', '[B](../../b/notes/B.md) [[../../b/notes/B]]\n')
    note('b/notes/B.md', '../../a/notes/A.md')
    for (const c of ['a', 'b']) assert.deepEqual([...errors(c), ...warnings(c)], [])
    const model = loadCorpus(at('a'))
    assert.deepEqual(model.references, { b: 'b' })
    assert.deepEqual(model.corpora['b']?.references, { a: '' })
    const [a] = model.records
    assert.equal(a?.references[0]?.target?.corpus, 'b')
    assert.equal(a?.links.length, 2)
    assert.equal(a?.incoming[0]?.from.corpus, 'b')
    assert.equal(model.corpora['b']?.records[0]?.incoming.length, 3)
  })

  test('a missing file, a wrong type and a link into a copy are errors', () => {
    item('a', ['b'])
    item('b', [])
    put('b/README.md', '')
    note('a/notes/A.md', '../../b/notes/Gone.md')
    note('a/notes/B.md', '../../b/README.md', '[c](../_references/b/README.md)\n')
    assert.deepEqual(errors('a'), [
      'notes/A.md: see: ../../b/notes/Gone.md: no such file in b',
      'notes/B.md: body: ../_references/b/README.md: b is referenced in place, so it has no copy; link to its files in ../b',
      'notes/B.md: see: ../b/README.md is not a record of type notes or b/notes',
    ])
  })

  test('sync writes no copy, and removes one', () => {
    item('a', ['b'])
    item('b', ['a'])
    put('a/_references/b/old.md', '')
    assert.match(errors('a')[0] ?? '', /^_references\/b: \(copy\): b is referenced in place/)
    assert.deepEqual(syncCorpus(at('a')).errors, [])
    assert.equal(existsSync(at('a/_references')), false)
    assert.deepEqual(errors('a'), [])
  })

  test('longer cycles, and corpora in more than one, load whichever one is validated', () => {
    // a -> b -> c -> a, b -> d -> b, and e outside every cycle reaching in.
    item('a', ['b'])
    item('b', ['c', 'd'])
    item('c', ['a'])
    item('d', ['b'])
    item('e', ['d', 'a'])
    note('a/notes/A.md', '../../b/notes/B.md')
    note('b/notes/B.md', '../../d/notes/D.md')
    note('c/notes/C.md', '../../a/notes/A.md')
    note('d/notes/D.md', '../../b/notes/B.md')
    note('e/notes/E.md', '../../d/notes/D.md')
    for (const c of ['a', 'b', 'c', 'd', 'e']) {
      assert.deepEqual(errors(c), [], c)
      const model = loadCorpus(at(c))
      for (const m of [model, ...Object.values(model.corpora)]) assert.deepEqual(m.errors, [], c)
    }
  })

  test("a corpus's own errors stay its own", () => {
    item('a', ['b'])
    item('b', ['a'])
    put('b/notes/B.md', '---\nsee: 3\n---\n[gone](gone.md)\n')
    assert.deepEqual(errors('a'), [])
    assert.equal(errors('b').length, 2)
    put('b/b.corpus-schema.yaml', 'corpus-schema: 9\n')
    assert.match(errors('a').join('\n'), /references\.b: \.\.\/b has 1 error\(s\)/)
  })

  /** The prefixes `c` names that close a cycle, as a run on `c` reports them. */
  const cycles = (c: string): unknown[] =>
    report(c)
      .problems.filter((p) => p.code === 'source_cycle')
      .map((p) => p.path[1])

  test('each step of a cycle that is not in place is an error at the corpus that takes it', () => {
    item('a', ['b'])
    item('b', ['c'])
    put('c/c.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\nextends: { up: ../a }\n')
    assert.deepEqual([cycles('a'), cycles('b'), cycles('c')], [[], [], ['up']])
    assert.match(errors('c')[0] ?? '', /closes a cycle: c → a → b → c$/)
    item('b', [], '  c: ../c\n')
    assert.deepEqual([cycles('a'), cycles('b'), cycles('c')], [[], ['c'], ['up']])
    // The same corpus again as a copy, beside the reference in place.
    item('a', ['b'], '  copy: ../b\n')
    item('b', ['a'])
    assert.deepEqual([cycles('a'), cycles('b')], [['copy'], []])
  })

  test('a cycle through a corpus that already waits is found', () => {
    item('b', ['c'], '  d: ../d\n')
    item('c', ['w', 'b'])
    item('w', ['c'])
    item('d', ['w'])
    assert.deepEqual(['b', 'c', 'w', 'd'].map(cycles), [['d'], [], [], []])
  })

  test('a corpus outside the cycle may extend or copy one in it', () => {
    item('a', ['b'])
    item('b', ['a'])
    note('a/notes/A.md', '../../b/notes/B.md')
    note('b/notes/B.md', '../../a/notes/A.md')
    item('p', [], '  a: ../a\n')
    put(
      'p/_schema/more/more.schema.yaml',
      'type: object\nproperties:\n  of: { type: string, x-ref: a/b/notes, x-ref-form: id }\n',
    )
    put('p/more/M.md', '---\nof: B\n---\n')
    assert.deepEqual(errors('p'), [])
  })

  test('--fix writes a bare name that finds a note in place as a path to it', () => {
    item('a', ['b'])
    item('b', ['a'])
    put('b/notes/deep/Only B.md', '')
    put('a/notes/A.md', 'See [[Only B]].\n')
    assert.equal(warnings('a').length, 1)
    assert.deepEqual(validateCorpus(at('a'), { fix: true }).errors, [])
    assert.equal(read('a/notes/A.md'), 'See [Only B](../../b/notes/deep/Only%20B.md).\n')
    assert.deepEqual([...errors('a'), ...warnings('a')], [])
  })

  test('a corpus inside one it references in place keeps its own files', () => {
    put('p/p.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\n')
    put(
      'p/kid/kid.corpus-schema.yaml',
      'corpus-schema: 0\nlevel: 2\nreferences:\n  up: { source: ../, in-place: true }\n',
    )
    put('p/kid/_schema/notes/notes.schema.yaml', 'type: object\n')
    put('p/kid/notes/deep/Far.md', '')
    put('p/kid/notes/K.md', 'See [[deep/Far]] and [[notes/deep/Far]].\n')
    put('p/kid/notes/L.md', '[out and back](../../kid/notes/K.md)\n')
    assert.deepEqual(errors('p/kid'), [])
    const found = warnings('p/kid').filter((w) => w.includes('leaves'))
    assert.equal(found.length, 1)
    assert.match(found[0] ?? '', /^notes\/L\.md: body: .*leaves the corpus/)
    validateCorpus(at('p/kid'), { fix: true })
    assert.match(read('p/kid/notes/K.md'), /\[Far\]\(deep\/Far\.md\)\.\n$/)
  })

  test('two prefixes for one corpus do not make its notes ambiguous', () => {
    item('b', [])
    item('a', ['b'], '  again: { source: ../b, in-place: true }\n')
    put('b/notes/Only B.md', '')
    put('a/notes/A.md', 'See [[Only B]].\n')
    assert.deepEqual(errors('a'), [])
  })
})
