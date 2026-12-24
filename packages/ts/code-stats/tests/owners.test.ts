import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, expect, test } from 'vitest'

import { countDirectory } from '../src/files/count.ts'
import { buildCountReport, type CountFile } from '../src/report/count.ts'
import { countByOwner } from '../src/report/owners.ts'
import { packageRoots } from '../src/prep/groups.ts'

const made: string[] = []
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const FILES: Record<string, string> = {
  'package.json': '{}\n',
  'scripts/a.ts': 'a()\n',
  'packages/a/package.json': '{}\n',
  'packages/a/src/x.ts': '// x\nx()\n',
  'packages/a/nested/package.json': '{}\n',
  'packages/a/nested/y.py': 'y()\n',
  'packages/ab/z.ts': 'z()\n',
  'bun.lock': 'x\ny\n',
}
const report = buildCountReport(
  { label: 'test', commit: null },
  [],
  Object.entries(FILES).map(([path, text]): CountFile => ({
    path,
    content: { kind: 'text', text },
  })),
  { detail: true },
)
const owners = ['packages/a', 'packages/a/nested']

test('own counts the files an owner is the deepest of, total everything under it', () => {
  const rows = countByOwner(report, owners)
  expect(rows.map((r) => [r.dir, r.own.files, r.total.files])).toEqual([
    ['', 4, 8],
    ['packages/a', 2, 4],
    ['packages/a/nested', 2, 2],
  ])
  const a = rows[1]!
  expect(a.own.languages.find((l) => l.language === 'TypeScript')?.kinds.comment).toBe(1)
  expect(a.own.languages.some((l) => l.language === 'Python')).toBe(false)
  expect(a.total.languages.some((l) => l.language === 'Python')).toBe(true)
})

test("the top's total is the report's, and the own counts add up to it", () => {
  const rows = countByOwner(report, owners)
  const { files, lines, kinds, languages, groups } = report
  expect(rows[0]!.total).toEqual({ files, lines, kinds, languages, groups })
  expect(rows[0]!.own.groups.generated).toEqual({ files: 1, lines: 2, kinds: null })
  const sum = (of: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + of(r), 0)
  expect(sum((r) => r.own.files)).toBe(files)
  expect(sum((r) => r.own.lines)).toBe(lines)
  expect(sum((r) => r.own.kinds.logic)).toBe(kinds.logic)
  expect(sum((r) => r.own.groups.source.lines)).toBe(groups.source.lines)
})

test('owners are read as directories, whatever their spelling, and once each', () => {
  const dirs = (list: Iterable<string>) => countByOwner(report, list).map((r) => r.dir)
  expect(dirs(['.', './packages/a/', 'packages/a'])).toEqual(['', 'packages/a'])
  expect(dirs(packageRoots(Object.keys(FILES)))).toEqual(['', 'packages/a', 'packages/a/nested'])
  expect(countByOwner(report, ['none'])[1]).toMatchObject({ dir: 'none', total: { files: 0 } })
})

test('an owner outside the count, or a report without rows, is refused', () => {
  for (const dir of ['/abs', '..', '../x']) {
    expect(() => countByOwner(report, [dir])).toThrow('not a directory inside')
  }
  expect(() => countByOwner({ fileList: null }, [])).toThrow('detail: true')
})

test('a file has the same group whichever directory of the repository is counted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'code-stats-owners-'))
  made.push(dir)
  mkdirSync(join(dir, '.git'))
  for (const path of ['docs/page.html', 'lib/docs/render.ts']) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), 'x\n')
  }
  const groupsIn = (sub: string) =>
    countDirectory({ dir: join(dir, sub), detail: true }).fileList!.map((f) => [f.path, f.group])
  expect(groupsIn('docs')).toEqual([['page.html', 'docs']])
  expect(groupsIn('lib')).toEqual([['docs/render.ts', 'source']])
})
