import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'vitest'

import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { withRecordsFolder } from './corpora.ts'

// The built program, as npm installs it. Build first (`pnpm run build`).
const CLI = join(import.meta.dirname, '../bin/corpus-schema.js')

let dir = ''
const put = (rel: string, text: string): void => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), text)
  withRecordsFolder(join(dir, rel))
}
const read = (rel: string): string => readFileSync(join(dir, rel), 'utf8')
const cli = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const USAGE =
  'usage: corpus-schema validate [--fix] [--strict] [--no-rules] <folder>...\n       corpus-schema sync [<folder>...]\n       corpus-schema migrate [<folder>...]\n       corpus-schema new [--folder] [--json <data>] <corpus> <type> <id>\n       corpus-schema types [--out <file>] <folder>\n'
const corpus = (rel: string, id: string): void => {
  put(
    `${rel}/${basename(rel)}.corpus-schema.yaml`,
    `corpus-schema: 0\nid: ${id}\nformats: [md, yaml, json]\n`,
  )
  put(`${rel}/_schema/notes/notes.schema.json`, '{}')
  put(`${rel}/notes/A.md`, '---\n---\nA.\n')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'corpus-schema-cli-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('corpus-schema validate', () => {
  test('passes every valid corpus and warns when two share an id', () => {
    corpus('one', 'shared')
    corpus('two', 'shared')
    const r = cli('validate', '.')
    assert.equal(r.status, 0)
    assert.equal(r.stdout, 'ok: one: 1 notes\nok: two: 1 notes\n')
    assert.match(r.stderr, /^warning: two: id: "shared" is also one's id$/m)
  })

  test('exits 1 when one of several corpora fails', () => {
    corpus('one', 'a')
    corpus('two', 'b')
    put('two/notes/B.md', 'See [x](Gone.md).\n')
    const r = cli('validate', '.')
    assert.equal(r.status, 1)
    assert.match(r.stdout, /^ok: one: 1 notes$/m)
    assert.match(r.stderr, /^notes\/B\.md: body: Gone\.md: no such file$/m)
    assert.match(r.stderr, /^two: 1 error\(s\)$/m)
  })

  test('exits 1 when no root file is at or below the folder', () => {
    put('notes/A.md', 'A.\n')
    const r = cli('validate', '.')
    assert.equal(r.status, 1)
    assert.equal(
      r.stderr,
      '.: no root file (<name>.corpus-schema.md, .yaml or .json) at or below it\n',
    )
    assert.equal(cli('validate', 'missing').status, 1)
  })

  test('validates each folder given, once per corpus, and fails a folder with none', () => {
    corpus('one', 'a')
    corpus('two', 'b')
    put('empty/A.md', 'A.\n')
    const r = cli('validate', 'one', 'two', 'one')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'ok: one: 1 notes\nok: two: 1 notes\n')
    const bad = cli('validate', 'one', 'empty')
    assert.equal(bad.status, 1)
    assert.equal(bad.stdout, 'ok: one: 1 notes\n')
    assert.equal(
      bad.stderr,
      'empty: no root file (<name>.corpus-schema.md, .yaml or .json) at or below it\n',
    )
  })

  test('validates a parent and a child folder once per corpus', () => {
    corpus('one', 'a')
    const r = cli('validate', '.', 'one')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'ok: one: 1 notes\n')
    assert.equal(r.stderr, '')
  })

  test(
    'reports a folder it cannot read as an error, not a stack trace',
    // chmod does not stop root or Windows from reading.
    { skip: process.platform === 'win32' || process.getuid?.() === 0 },
    () => {
      corpus('one', 'a')
      mkdirSync(join(dir, 'locked'))
      mkdirSync(join(dir, 'one/notes/locked'))
      chmodSync(join(dir, 'locked'), 0o000)
      chmodSync(join(dir, 'one/notes/locked'), 0o000)
      try {
        const outside = cli('validate', '.')
        assert.equal(outside.status, 1)
        assert.equal(outside.stderr, 'locked: cannot read folder (EACCES)\n')
        const inside = cli('validate', 'one')
        assert.equal(inside.status, 1)
        assert.equal(
          inside.stderr,
          'notes/locked: (folder): cannot read (EACCES)\none: 1 error(s)\n',
        )
      } finally {
        chmodSync(join(dir, 'locked'), 0o755)
        chmodSync(join(dir, 'one/notes/locked'), 0o755)
      }
    },
  )

  test('exits 2 on bad usage', () => {
    for (const args of [
      [],
      ['check', '.'],
      ['validate'],
      ['validate', '--fix'],
      ['validate', '.', '--bogus'],
      ['sync', '--fix'],
      ['sync', '--strict'],
      ['new', 'c', 'notes'],
      ['new', '--fix', 'c', 'notes', 'A'],
      ['validate', '--folder', '.'],
    ]) {
      const r = cli(...args)
      assert.equal(r.status, 2, args.join(' '))
      assert.equal(r.stderr, USAGE)
    }
  })

  test('--strict fails a corpus with warnings, and passes one with none', () => {
    corpus('clean', 'a')
    corpus('warns', 'b')
    put('warns/notes/B.md', 'See [[notes/A]].\n')
    const plain = cli('validate', '.')
    assert.equal(plain.status, 0, plain.stderr)
    const r = cli('validate', '--strict', '.')
    assert.equal(r.status, 1)
    assert.equal(r.stdout, 'ok: clean: 1 notes\n')
    assert.match(r.stderr, /^warning: notes\/B\.md: body: \[\[notes\/A\]\] is a bare name/m)
    assert.match(r.stderr, /^warns: 1 warning\(s\), and --strict fails on them$/m)
    assert.equal(cli('validate', '--strict', 'clean').status, 0)
  })

  test('--strict counts two corpora sharing an id as a warning', () => {
    corpus('one', 'shared')
    corpus('two', 'shared')
    const r = cli('validate', '--strict', '.')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /^two: 1 warning\(s\), and --strict fails on them$/m)
  })

  test('--fix rewrites bare-name wikilinks in .json and .yaml records', () => {
    corpus('c', 'c')
    put('c/notes/B.json', '{"see": "[[a]]"}\n')
    put('c/notes/C.yaml', 'see: "[[notes/A|the A note]]"\n')
    const r = cli('validate', '--fix', 'c')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'fixed: notes/B.json\nfixed: notes/C.yaml\nok: c: 3 notes\n')
    assert.equal(r.stderr, '')
    assert.equal(read('c/notes/B.json'), '{"see": "[A](A.md)"}\n')
    assert.equal(read('c/notes/C.yaml'), 'see: "[the A note](A.md)"\n')
  })
})

describe('corpus-schema migrate', () => {
  test('moves the schema files of every corpus below the folder, and a second run changes nothing', () => {
    // Written with writeFileSync: put would make the new layout's folder.
    for (const [rel, text] of [
      ['one/one.corpus-schema.yaml', 'corpus-schema: 0\n'],
      ['one/notes/notes.schema.yaml', 'type: object\n'],
      ['one/notes/A.md', 'See [the schema](notes.schema.yaml).\n'],
      ['one/base/base.schema.yaml', 'type: object\n'],
    ] as const) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true })
      writeFileSync(join(dir, rel), text)
    }
    assert.match(cli('validate', 'one').stderr, /corpus-schema migrate moves it there$/m)
    const r = cli('migrate', 'one')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(
      r.stdout,
      'moved: base/base.schema.yaml -> _schema/base/base.schema.yaml\nmoved: notes/notes.schema.yaml -> _schema/notes/notes.schema.yaml\nrelinked: notes/A.md\nabstract: _schema/base/base.schema.yaml\nmigrated: one: 2 moved, 1 relinked\n',
    )
    assert.equal(read('one/notes/A.md'), 'See [the schema](../_schema/notes/notes.schema.yaml).\n')
    assert.equal(cli('validate', 'one').status, 0)
    assert.equal(cli('migrate', 'one').stdout, 'migrated: one: 0 moved, 0 relinked\n')
    assert.equal(cli('migrate', '--fix', 'one').status, 2)
  })
})

describe('corpus-schema sync', () => {
  const corpusAt = (rel: string, refs = ''): void => {
    put(`${rel}/${basename(rel)}.corpus-schema.yaml`, `corpus-schema: 0\nlevel: 2\n${refs}`)
    put(`${rel}/_schema/notes/notes.schema.yaml`, 'type: object\n')
    put(`${rel}/notes/A.md`, `${rel}\n`)
  }

  test('syncs every corpus below the folder, referenced ones first, and a second run changes nothing', () => {
    corpusAt('z')
    corpusAt('y', 'references:\n  z: ../z\n')
    corpusAt('x', 'references:\n  y: ../y\n')
    put('x/notes/B.md', 'See [A](../_references/y/_references/z/notes/A.md).\n')
    const before = cli('validate', 'x')
    assert.equal(before.status, 1)
    assert.match(before.stderr, /^_references\/y: \(copy\): missing/m)
    assert.equal(existsSync(join(dir, 'x/_references')), false)

    // x is found first, but syncs after y, which syncs after z.
    const r = cli('sync')
    assert.equal(r.status, 0, r.stderr)
    const synced = [...r.stdout.matchAll(/^synced: (.*)$/gm)].map((m) => m[1])
    assert.deepEqual(synced, [
      'z: 0 written, 0 removed',
      'y: 3 written, 0 removed',
      'x: 6 written, 0 removed',
    ])
    assert.match(r.stdout, /^wrote: _references\/y\/_references\/z\/notes\/A\.md$/m)
    assert.equal(cli('validate', '.').status, 0)

    const again = cli('sync', '.')
    assert.equal(again.status, 0, again.stderr)
    assert.doesNotMatch(again.stdout, /^(wrote|removed):/m)
  })

  test('a corpus syncs after a parent it extends, so a parent with a stale copy is fixed first', () => {
    corpusAt('base')
    corpusAt('org', 'references:\n  base: ../base\n')
    put('org/notes/B.md', 'See [A](../_references/base/notes/A.md).\n')
    put('aa/aa.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\nextends:\n  org: ../org\n')
    assert.equal(cli('sync', 'org').status, 0)
    put('base/notes/A.md', 'base, changed\n')

    // aa is found before org, but syncs after it.
    const r = cli('sync')
    assert.equal(r.status, 0, r.stderr)
    const synced = [...r.stdout.matchAll(/^synced: (.*)$/gm)].map((m) => m[1]?.split(':')[0])
    assert.deepEqual(synced, ['base', 'org', 'aa'])
    const again = cli('sync', '.')
    assert.equal(again.status, 0, again.stderr)
    assert.doesNotMatch(again.stdout, /^(wrote|removed):/m)
  })

  test('prints what it removes, and exits 1 when a reference does not resolve', () => {
    corpusAt('a')
    put('a/_references/old/x.md', 'stale\n')
    const r = cli('sync', 'a')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'removed: _references/old/x.md\nsynced: a: 0 written, 1 removed\n')

    corpusAt('b', 'references:\n  gone: "@acme/gone"\n')
    const bad = cli('sync', 'b')
    assert.equal(bad.status, 1)
    assert.equal(
      bad.stderr,
      'b.corpus-schema.yaml: references.gone: package @acme/gone is not installed\nb: 1 error(s)\n',
    )
  })
})

describe('corpus-schema validate: profile rules', () => {
  const profile = (rules: string): void => {
    put('node_modules/prof/package.json', '{"name":"prof","corpus-schema":{"rules":"./rules.mjs"}}')
    put('node_modules/prof/prof.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\n')
    put('node_modules/prof/rules.mjs', rules)
    put('c/c.corpus-schema.yaml', 'corpus-schema: 0\nlevel: 2\nextends:\n  p: prof\n')
  }
  const fail = `export const check = () => [{ file: 'n/A.md', field: 'f', message: 'no' }]`
  const warn = `export const check = () => [{ file: 'n/A.md', field: 'f', message: 'hm', severity: 'warning' }]`

  test('an error from the rules fails the corpus', () => {
    profile(fail)
    const r = cli('validate', 'c')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /^n\/A\.md: f: no$/m)
    assert.match(r.stderr, /^c: 1 error\(s\)$/m)
  })

  test('--no-rules skips them', () => {
    profile(fail)
    const r = cli('validate', '--no-rules', 'c')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, 'ok: c: no types\n')
  })

  test('a warning passes, and fails under --strict', () => {
    profile(warn)
    const r = cli('validate', 'c')
    assert.equal(r.status, 0)
    assert.match(r.stderr, /^warning: n\/A\.md: f: hm$/m)
    assert.equal(cli('validate', '--strict', 'c').status, 1)
  })

  test('the rules do not run while the corpus has schema errors', () => {
    profile(fail)
    put('c/n/n.schema.json', '{}')
    put('c/n/B.md', 'See [x](Gone.md).\n')
    const r = cli('validate', 'c')
    assert.equal(r.status, 1)
    assert.doesNotMatch(r.stderr, /f: no/)
  })

  test('--no-rules is for validate only', () => {
    assert.equal(cli('sync', '--no-rules').status, 2)
    assert.equal(cli('types', '--no-rules', 'c').status, 2)
    assert.equal(cli('new', '--no-rules', 'c', 'notes', 'B').status, 2)
  })
})

describe('corpus-schema new', () => {
  test('writes a skeleton, and a valid record from --json', () => {
    corpus('c', 'c')
    put(
      'c/_schema/notes/notes.schema.json',
      '{"required":["kind"],"properties":{"kind":{"enum":["a","b"]}}}',
    )
    put('c/notes/A.md', '---\nkind: a\n---\n')
    const r = cli('new', 'c', 'notes', 'B')
    assert.equal(r.status, 0)
    assert.equal(r.stdout, 'wrote: notes/B.md\n')
    assert.equal(read('c/notes/B.md'), '---\nkind: <a | b>\n---\n')
    assert.equal(cli('new', '--folder', '--json', '{"kind":"b"}', 'c', 'notes', 'C').status, 0)
    assert.equal(read('c/notes/C/C.md'), '---\nkind: b\n---\n')
    assert.equal(cli('validate', 'c/notes/C').status, 1)
  })

  test('refuses a taken id and an invalid --json, and writes nothing', () => {
    corpus('c', 'c')
    put(
      'c/_schema/notes/notes.schema.json',
      '{"required":["kind"],"properties":{"kind":{"enum":["a","b"]}}}',
    )
    const taken = cli('new', 'c', 'notes', 'A')
    assert.equal(taken.status, 1)
    assert.match(taken.stderr, /id: "A" is also notes\/A\.md/)
    const bad = cli('new', '--json', '{"kind":"z"}', 'c', 'notes', 'D')
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /^notes\/D\.md: kind: must be equal to one of the allowed values$/m)
    assert.equal(existsSync(join(dir, 'c/notes/D.md')), false)
    assert.equal(cli('new', '--json', '[1]', 'c', 'notes', 'D').status, 1)
    const syntax = cli('new', '--json', '{kind:a}', 'c', 'notes', 'D')
    assert.equal(syntax.status, 1)
    assert.match(syntax.stderr, /^--json: /)
  })

  test('refuses a --json id that is not the record id, whatever the schema declares', () => {
    corpus('c', 'c')
    put('c/_schema/notes/notes.schema.json', '{"type":"object"}')
    const wrong = cli('new', '--json', '{"id":"Z"}', 'c', 'notes', 'B')
    assert.equal(wrong.status, 1)
    assert.match(wrong.stderr, /id: "Z" is not the record's id "B"/)
    assert.equal(existsSync(join(dir, 'c/notes/B.md')), false)
    assert.equal(cli('new', '--json', '{"id":"b"}', 'c', 'notes', 'B').status, 0)
  })

  test('reads --json - from stdin', () => {
    corpus('c', 'c')
    put(
      'c/_schema/notes/notes.schema.json',
      '{"required":["kind"],"properties":{"kind":{"type":"string"}}}',
    )
    const r = spawnSync(process.execPath, [CLI, 'new', '--json', '-', 'c', 'notes', 'S'], {
      cwd: dir,
      encoding: 'utf8',
      input: '{"kind":"s"}',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(read('c/notes/S.md'), '---\nkind: s\n---\n')
  })
})
