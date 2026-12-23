/**
 * The typed findings and answers validators: the pure functions, and `validate-findings` /
 * `validate-answers` through the command line.
 */
import { afterAll, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { diffFiles, parseItemIds, validateAnswers, validateFindings } from '../src/schema.ts'
import { CLI } from './entries.ts'

const root = mkdtempSync(join(tmpdir(), 'review-state-validate-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 keep
+added
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1 @@
+x
diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
--- a/src/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-y
`

const good = { severity: 'violation', file: 'src/a.ts', line: 2, claim: 'c', why: 'w' }

describe('diffFiles', () => {
  test('lists changed, added and deleted files by repo path', () => {
    expect([...diffFiles(DIFF)].sort()).toEqual(['src/a.ts', 'src/gone.ts', 'src/new.ts'])
  })

  test('lists files git gives no --- and +++ lines: renames, copies, modes, binaries, empty files', () => {
    const diff = `diff --git a/old name.ts b/new name.ts
similarity index 100%
rename from old name.ts
rename to new name.ts
diff --git a/one.ts b/two.ts
similarity index 100%
copy from one.ts
copy to two.ts
diff --git a/run it.sh b/run it.sh
old mode 100644
new mode 100755
diff --git a/x.png b/x.png
index bdc955b..8835708 100644
Binary files a/x.png and b/x.png differ
diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"
new file mode 100644
index 0000000..e69de29
`
    expect([...diffFiles(diff)]).toEqual([
      'new name.ts',
      'two.ts',
      'run it.sh',
      'x.png',
      'caf\u00e9.ts',
    ])
  })

  test('a rename with changes counts by its new path only', () => {
    const diff = `diff --git a/old.ts b/new.ts
similarity index 90%
rename from old.ts
rename to new.ts
--- a/old.ts
+++ b/new.ts
@@ -1 +1 @@
-a
+b
`
    expect([...diffFiles(diff)]).toEqual(['new.ts'])
  })

  test('undoes the quoting git puts around an unusual path', () => {
    const quoted = String.raw`"b/a\"b \303\251\t\\.ts"`
    expect([...diffFiles(`--- /dev/null\n+++ ${quoted}\n@@ -0,0 +1 @@\n+x\n`)]).toEqual([
      'a"b \u00e9\t\\.ts',
    ])
  })

  test('changed lines that look like file headers are not files', () => {
    const diff = `diff --git a/q.sql b/q.sql
--- a/q.sql
+++ b/q.sql
@@ -1,2 +1,2 @@
--- a comment
+++ b/other.ts
 keep
@@ -9 +9 @@
-x
\\ No newline at end of file
+++ b/another.ts
\\ No newline at end of file
`
    expect([...diffFiles(diff)]).toEqual(['q.sql'])
  })

  test('reads CRLF, and a mail patch whose message has "rename to" in it', () => {
    expect([...diffFiles(DIFF.replaceAll('\n', '\r\n'))].sort()).toEqual([
      'src/a.ts',
      'src/gone.ts',
      'src/new.ts',
    ])
    expect([...diffFiles(`Subject: x\n\nrename to nothing.ts\n---\n${DIFF}`)]).toHaveLength(3)
  })
})

describe('validateFindings', () => {
  const files = diffFiles(DIFF)
  const errorsOf = (input: unknown): string[] => {
    const r = validateFindings(input, files)
    return r.ok ? [] : r.errors
  }

  test('accepts a well-formed reply, with and without a line', () => {
    const { line: _line, ...noLine } = good
    expect(validateFindings({ findings: [good, noLine] }, files).ok).toBe(true)
    expect(validateFindings({ findings: [] }, files).ok).toBe(true)
  })

  test('rejects an unknown severity', () => {
    expect(errorsOf({ findings: [{ ...good, severity: 'nit' }] })).toEqual([
      'findings[0]: severity must be one of violation, tension, drift',
    ])
  })

  test('rejects a missing why', () => {
    const { why: _why, ...noWhy } = good
    expect(errorsOf({ findings: [noWhy] })).toEqual(['findings[0]: why must be a non-empty string'])
  })

  test('rejects an extra key, an id included: ids are assigned when recorded', () => {
    expect(errorsOf({ findings: [{ ...good, id: 'r1-1' }] })).toEqual([
      'findings[0]: unknown key "id"',
    ])
    expect(errorsOf({ findings: [good], extra: 1 })).toEqual(['reply: unknown key "extra"'])
  })

  test('rejects a file outside the diff', () => {
    expect(errorsOf({ findings: [{ ...good, file: 'src/other.ts' }] })).toEqual([
      'findings[0]: file "src/other.ts" is not in the diff',
    ])
  })

  test('one bad entry fails the whole reply, and every problem is reported', () => {
    const r = validateFindings({ findings: [good, { ...good, severity: 'x', why: '' }] }, files)
    expect(r.ok).toBe(false)
    expect(r.ok ? [] : r.errors).toHaveLength(2)
  })

  test('rejects a bad line and a non-object reply', () => {
    expect(errorsOf({ findings: [{ ...good, line: 0 }] })).toHaveLength(1)
    expect(errorsOf({ findings: [{ ...good, line: 1.5 }] })).toHaveLength(1)
    expect(errorsOf([])).toHaveLength(1)
    expect(errorsOf({ findings: 'x' })).toHaveLength(1)
  })
})

describe('validateAnswers', () => {
  const items = ['r1-1', 'r1-2']
  const errorsOf = (input: unknown): string[] => {
    const r = validateAnswers(input, items)
    return r.ok ? [] : r.errors
  }
  const a = (id: string) => ({ id, action: 'fixed', reply: 'done' })

  test('accepts one answer per item, in any order and with any action', () => {
    expect(
      validateAnswers(
        { answers: [a('r1-2'), { id: 'r1-1', action: 'declined', reply: 'no' }] },
        items,
      ).ok,
    ).toBe(true)
    expect(
      validateAnswers({ answers: [a('r1-1'), { ...a('r1-2'), action: 'answered' }] }, items).ok,
    ).toBe(true)
  })

  test('rejects an id that is not an item', () => {
    expect(errorsOf({ answers: [a('r1-1'), a('r1-2'), a('r9-9')] })).toEqual([
      'answers[2]: id "r9-9" is not an open item',
    ])
  })

  test('rejects an item with no answer', () => {
    expect(errorsOf({ answers: [a('r1-1')] })).toEqual(['item "r1-2" has no answer'])
  })

  test('rejects a duplicate id', () => {
    expect(errorsOf({ answers: [a('r1-1'), a('r1-1'), a('r1-2')] })).toEqual([
      'answers[1]: duplicate id "r1-1"',
    ])
  })

  test('rejects an unknown action, a missing reply and an extra key', () => {
    expect(errorsOf({ answers: [{ ...a('r1-1'), action: 'wontfix' }, a('r1-2')] })).toHaveLength(1)
    expect(errorsOf({ answers: [{ id: 'r1-1', action: 'fixed' }, a('r1-2')] })).toHaveLength(1)
    expect(errorsOf({ answers: [{ ...a('r1-1'), sha: 'abc' }, a('r1-2')] })).toHaveLength(1)
  })

  test('parseItemIds wants a JSON array of non-empty strings', () => {
    expect(parseItemIds(['r1-1']).ok).toBe(true)
    expect(parseItemIds([1]).ok).toBe(false)
    expect(parseItemIds({}).ok).toBe(false)
  })
})

describe.each([[CLI.name, CLI] as const])('validate-* subcommands via %s', (_n, entry) => {
  let k = 0
  const file = (value: unknown): string => {
    const f = join(root, `f${k++}.json`)
    writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value))
    return f
  }
  const run = (...args: string[]) => entry.run(args, { cwd: root, env: {} })
  const diff = file(DIFF)

  test('validate-findings accepts a well-formed file', () => {
    const r = run('validate-findings', '--file', file({ findings: [good] }), '--diff', diff)
    expect(r.code).toBe(0)
    expect(r.json).toEqual({ ok: true, findings: 1 })
  })

  // The problems are in the JSON on stdout; stderr has only their count.
  const said = (r: { json: unknown; err: string }): string => JSON.stringify(r.json) + r.err

  test.each([
    ['an unknown severity', { ...good, severity: 'nit' }, 'severity must be'],
    ['a missing why', { ...good, why: undefined }, 'why must be'],
    ['an extra key', { ...good, id: 'r1-1' }, 'unknown key'],
    ['a file outside the diff', { ...good, file: 'src/other.ts' }, 'is not in the diff'],
  ])('validate-findings rejects %s', (_what, finding, problem) => {
    const r = run('validate-findings', '--file', file({ findings: [finding] }), '--diff', diff)
    expect(r.code).toBe(1)
    expect(said(r)).toContain(problem)
  })

  test('validate-answers accepts a well-formed file', () => {
    const items = file(['r1-1', 'r1-2'])
    const answers = [
      { id: 'r1-1', action: 'fixed', reply: 'done' },
      { id: 'r1-2', action: 'declined', reply: 'no' },
    ]
    const r = run('validate-answers', '--file', file({ answers }), '--items', items)
    expect(r.code).toBe(0)
    expect(r.json).toEqual({ ok: true, answers: 2 })
  })

  test.each([
    [
      'an id not in the items',
      [{ id: 'r1-1' }, { id: 'r1-2' }, { id: 'r2-1' }],
      'is not an open item',
    ],
    ['an item with no answer', [{ id: 'r1-1' }], 'has no answer'],
    ['a duplicate id', [{ id: 'r1-1' }, { id: 'r1-1' }, { id: 'r1-2' }], 'duplicate id'],
  ])('validate-answers rejects %s', (_what, partial, problem) => {
    const answers = partial.map((p) => ({ ...p, action: 'fixed', reply: 'done' }))
    const r = run(
      'validate-answers',
      '--file',
      file({ answers }),
      '--items',
      file(['r1-1', 'r1-2']),
    )
    expect(r.code).toBe(1)
    expect(said(r)).toContain(problem)
  })

  test('a missing flag and unreadable JSON are refused', () => {
    expect(run('validate-findings', '--file', file({ findings: [] })).code).not.toBe(0)
    expect(run('validate-findings', '--file', file('not json'), '--diff', diff).code).toBe(1)
  })
})
