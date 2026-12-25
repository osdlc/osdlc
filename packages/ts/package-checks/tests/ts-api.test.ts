import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, test, vi } from 'vitest'

import {
  apiBreaks,
  declaresBreak,
  latestRelease,
  parseChangeset,
  printTsApiReport,
  tsApiCheck,
  typeEntries,
  type Changeset,
  type Registry,
} from '@osdlc/package-checks'

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'package-checks-ts-api-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const ENTRY = { '.': { types: './dist/index.d.ts', default: './dist/index.js' } }

/** Writes a built package: a package.json and its files under `dir`. */
function write(
  dir: string,
  files: Record<string, string>,
  manifest: Record<string, unknown> = {},
): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: '@x/lib',
      version: '0.2.0',
      type: 'module',
      exports: ENTRY,
      ...manifest,
    }),
  )
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

/** The breaking changes from one `dist/index.d.ts` to another. */
const breaks = (before: string, after: string): string[] =>
  apiBreaks(
    write(join(root, 'old'), { 'dist/index.d.ts': before }),
    write(join(root, 'new'), { 'dist/index.d.ts': after }),
  )

test('an unchanged or added API has no breaking change', () => {
  const api = 'export declare function f(a: string): void\nexport interface O { a: string }\n'
  assert.deepEqual(breaks(api, api), [])
  assert.deepEqual(
    breaks(
      api,
      'export declare function f(a: string, b?: number): void\n' +
        'export interface O { a: string; b?: number }\nexport declare const added: 1\n',
    ),
    [],
  )
})

test('a removed export or entry point is breaking', () => {
  assert.deepEqual(
    breaks('export declare const a: 1\nexport declare const b: 2\n', 'export declare const a: 1\n'),
    ['@x/lib: b is removed'],
  )
  const old = write(
    join(root, 'entries-old'),
    { 'dist/index.d.ts': 'export {}\n', 'dist/plugin.d.ts': 'export {}\n' },
    {
      exports: {
        ...ENTRY,
        './plugin': { types: './dist/plugin.d.ts', default: './dist/plugin.js' },
      },
    },
  )
  const now = write(join(root, 'entries-new'), { 'dist/index.d.ts': 'export {}\n' })
  assert.deepEqual(apiBreaks(old, now), ['@x/lib/plugin: the entry point is removed'])
})

test('moving an export to another file is not breaking', () => {
  const old = write(join(root, 'old'), { 'dist/index.d.ts': 'export declare const a: 1\n' })
  const now = write(join(root, 'new'), {
    'dist/index.d.ts': "export * from './a.js'\n",
    'dist/a.d.ts': 'export declare const a: 1\n',
  })
  assert.deepEqual(apiBreaks(old, now), [])
})

test('a function that needs more arguments or takes fewer is breaking', () => {
  assert.deepEqual(
    breaks(
      'export declare function f(a: string): void\nexport declare function g(a: string, b?: number): void\n',
      'export declare function f(a: string, b: number): void\nexport declare function g(a: string): void\n',
    ),
    ['@x/lib: f() needs 2 arguments, was 1', '@x/lib: g() takes at most 1 argument, was 2'],
  )
  // A rest parameter takes any number, and an overload may keep the old call working.
  assert.deepEqual(
    breaks(
      'export declare function f(a: string, b: number): void\n',
      'export declare function f(...a: unknown[]): void\n',
    ),
    [],
  )
  assert.deepEqual(
    breaks(
      'export declare function f(a: string): void\n',
      'export declare function f(a: string, b: number): void\nexport declare function f(a: string): void\n',
    ),
    [],
  )
  assert.deepEqual(breaks('export declare const f: () => void\n', 'export declare const f: 1\n'), [
    '@x/lib: f can no longer be called',
  ])
})

test('two names for one export are each compared', () => {
  assert.deepEqual(
    breaks(
      'declare function f(a: string): void\nexport { f, f as g }\n',
      'export declare function f(a: string): void\n' +
        'export declare function g(a: string, b: string): void\n',
    ),
    ['@x/lib: g() needs 2 arguments, was 1'],
  )
})

test('an optional method that needs more arguments is breaking', () => {
  assert.deepEqual(
    breaks(
      'export interface A { m?(a: string): void }\n',
      'export interface A { m?(a: string, b: string): void }\n',
    ),
    ['@x/lib: A.m() needs 2 arguments, was 1'],
  )
})

test('a removed property or a property made required is breaking', () => {
  assert.deepEqual(
    breaks(
      'export interface O { a: string; b?: number; c?: boolean }\n',
      'export interface O { b: number; c?: boolean }\n',
    ),
    ['@x/lib: O.a is removed', '@x/lib: O.b is now required'],
  )
  assert.deepEqual(breaks('export type T = { a: string }\n', 'export type T = { b: string }\n'), [
    '@x/lib: T.a is removed',
    // T is no parameter's type, so a new required property breaks no caller.
  ])
})

test('a new required property breaks a type a caller passes in, not one it gets back', () => {
  const before =
    'export interface Options { a: string; inner?: Inner }\nexport interface Inner { x: number }\n' +
    'export interface Result { ok: boolean }\n' +
    'export declare function run(o: Options, done?: (r: Result) => void): Result\n'
  const after =
    'export interface Options { a: string; b: string; inner?: Inner }\n' +
    'export interface Inner { x: number; y: number }\n' +
    'export interface Result { ok: boolean; count: number }\n' +
    'export declare function run(o: Options, done?: (r: Result) => void): Result\n'
  assert.deepEqual(breaks(before, after), [
    '@x/lib: Options.b is new and required',
    '@x/lib: Inner.y is new and required',
  ])
})

test('a class keeps its public members and how it is constructed', () => {
  assert.deepEqual(
    breaks(
      'export declare class C {\n  private secret;\n  constructor(a?: string)\n  m(): void\n  n(x: number): void\n  static s(): void\n}\n',
      'export declare class C {\n  constructor(a: string)\n  n(): void\n}\n',
    ),
    [
      '@x/lib: new C() needs 1 argument, was 0',
      '@x/lib: C.s is removed',
      '@x/lib: C.m is removed',
      '@x/lib: C.n() takes at most 0 arguments, was 1',
    ],
  )
})

test('a value that becomes a type only, or a type that becomes a value only, is breaking', () => {
  assert.deepEqual(
    breaks(
      'export declare const v: 1\nexport interface T { a: 1 }\n',
      'export type v = 1\nexport declare const T: 1\n',
    ),
    ['@x/lib: v is no longer a value', '@x/lib: T is no longer a type'],
  )
})

test('a removed enum member or namespace member is breaking', () => {
  assert.deepEqual(
    breaks('export declare enum E { A = 0, B = 1 }\n', 'export declare enum E { A = 0 }\n'),
    ['@x/lib: E.B is removed'],
  )
  const old = write(join(root, 'ns-old'), {
    'dist/index.d.ts': "export * as ns from './ns.js'\n",
    'dist/ns.d.ts': 'export declare const a: 1\nexport declare const b: 2\n',
  })
  const now = write(join(root, 'ns-new'), {
    'dist/index.d.ts': "export * as ns from './ns.js'\n",
    'dist/ns.d.ts': 'export declare const a: 1\n',
  })
  assert.deepEqual(apiBreaks(old, now), ['@x/lib: ns.b is removed'])
})

test('the baseline resolves an import it cannot find from the new package', () => {
  // The dependency is installed beside the new package only, as in a workspace,
  // so the baseline sees the property it inherits from it.
  const now = write(join(root, 'ws', 'lib'), {
    'dist/index.d.ts': 'export interface Mine { b: string }\n',
    'node_modules/@x/dep/package.json': JSON.stringify({ name: '@x/dep', types: './index.d.ts' }),
    'node_modules/@x/dep/index.d.ts': 'export interface Dep { a: string }\n',
  })
  const old = write(join(root, 'baseline'), {
    'dist/index.d.ts':
      "import type { Dep } from '@x/dep'\nexport interface Mine extends Dep { b: string }\n",
  })
  assert.deepEqual(apiBreaks(old, now), ['@x/lib: Mine.a is removed'])
})

test('entry points without declarations are left out', () => {
  const dir = write(
    join(root, 'css'),
    { 'dist/index.d.ts': 'export {}\n', 'dist/style.css': '' },
    {
      exports: { ...ENTRY, './style.css': './dist/style.css', './package.json': './package.json' },
    },
  )
  assert.deepEqual([...typeEntries(dir).keys()], ['@x/lib'])
})

const changeset = (text: string): Changeset => parseChangeset('c.md', text)!

test('a changeset gives each package a bump and a summary', () => {
  assert.deepEqual(changeset('---\n"@x/lib": minor\n\'@x/b\': patch\n---\n\nText.\n'), {
    file: 'c.md',
    releases: { '@x/lib': 'minor', '@x/b': 'patch' },
    summary: 'Text.',
  })
  assert.equal(parseChangeset('README.md', '# Changesets\n'), null)
})

test('a break is declared by the version, or by a changeset with the bump and a Breaking line', () => {
  const breaking = changeset('---\n"@x/lib": minor\n---\n\nAdds a.\n\n**Breaking:** b is gone.\n')
  const listed = changeset('---\n"@x/lib": minor\n---\n\n- **Breaking:** b is gone.\n')
  const unmarked = changeset('---\n"@x/lib": minor\n---\n\nb is gone.\n')
  const patch = changeset('---\n"@x/lib": patch\n---\n\n**Breaking:** b is gone.\n')
  const other = changeset('---\n"@x/other": major\n---\n\n**Breaking:** b is gone.\n')

  assert.equal(declaresBreak('@x/lib', '0.3.0', '0.2.5', []), 'version')
  assert.equal(declaresBreak('@x/lib', '0.3.0-rc.1', '0.2.5', []), 'version')
  assert.equal(declaresBreak('@x/lib', '0.2.5', '0.2.5', [breaking]), 'changeset')
  assert.equal(declaresBreak('@x/lib', '0.2.5', '0.2.5', [listed]), 'changeset')
  assert.equal(declaresBreak('@x/lib', '0.2.5', '0.2.5', [unmarked, patch, other]), null)
  // From 1.0 a break needs a major bump.
  assert.equal(declaresBreak('@x/lib', '1.2.0', '1.2.0', [breaking]), null)
  assert.equal(declaresBreak('@x/lib', '2.0.0', '1.2.0', []), 'version')
})

test('the baseline is the highest release, not a pre-release', () => {
  assert.equal(latestRelease(['0.0.1-stage', '0.10.0', '0.9.3', '0.11.0-rc.1']), '0.10.0')
  assert.equal(latestRelease(['0.0.0-stage', '0.0.1-stage']), null)
})

test('the check skips, passes and fails each package, and prints the report', () => {
  const ts = join(root, 'packages', 'ts')
  const lib = (name: string, dts: string, manifest: Record<string, unknown> = {}) =>
    write(join(ts, name), { 'dist/index.d.ts': dts }, { name: `@x/${name}`, ...manifest })
  lib('private', '', { private: true })
  lib('unstaged', 'export {}\n')
  lib('stage-only', 'export {}\n')
  lib('same', 'export declare const a: 1\n')
  lib('broken', 'export {}\n')
  lib('declared', 'export {}\n')
  lib('unbuilt', '')
  rmSync(join(ts, 'unbuilt', 'dist'), { recursive: true })
  lib('config', '', { exports: { './base': './base.json' } })
  write(join(root, '.changeset'), {
    'declared.md': '---\n"@x/declared": minor\n---\n\n**Breaking:** a is gone.\n',
  })

  // Every release on the fake registry exports `a`.
  const unpacked: string[] = []
  const registry: Registry = {
    versions: (name) =>
      name === '@x/unstaged'
        ? null
        : name === '@x/stage-only'
          ? ['0.0.1-stage']
          : ['0.1.0', '0.2.0'],
    unpack(name, version, dest) {
      unpacked.push(`${name}@${version}`)
      return write(
        join(dest, 'package'),
        { 'dist/index.d.ts': 'export declare const a: 1\n' },
        { name, version },
      )
    },
  }
  const report = tsApiCheck(root, [], { registry })
  assert.deepEqual(
    report.rows.map((r) => `${r.name} ${r.baseline} ${r.result}`),
    [
      '@x/broken 0.2.0 fail: breaking, needs a minor changeset',
      '@x/config 0.2.0 skipped: no type declarations',
      '@x/declared 0.2.0 pass: the changeset is already breaking',
      '@x/private - skipped: private',
      '@x/same 0.2.0 pass: no breaking change found',
      '@x/stage-only - skipped: not on npm',
      '@x/unbuilt 0.2.0 error: not built',
      '@x/unstaged - skipped: not on npm',
    ],
  )
  // A package that declares its break is not downloaded.
  assert.deepEqual(unpacked, ['@x/broken@0.2.0', '@x/same@0.2.0'])
  assert.equal(report.problems.length, 2)
  assert.equal(
    report.problems[0],
    '@x/broken (packages/ts/broken) has breaking changes against 0.2.0 on npm:\n' +
      '  - @x/broken: a is removed\n' +
      'Add a changeset that gives @x/broken a minor bump, with a `**Breaking:**` line ' +
      'that says what changed and what replaces it.',
  )

  let out = ''
  let err = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true))
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((err += String(s)), true))
  const summary = join(root, 'summary.md')
  vi.stubEnv('GITHUB_STEP_SUMMARY', summary)
  try {
    assert.equal(printTsApiReport(report), 1)
    assert.equal(printTsApiReport({ rows: report.rows, problems: [] }), 0)
  } finally {
    vi.unstubAllEnvs()
  }
  assert.match(out, /^\| package \| version \| baseline \| result \|\n\|---\|/)
  assert.match(
    err,
    /^::error::@x\/broken \(packages\/ts\/broken\) has breaking changes against 0\.2\.0 on npm:\n {2}- @x\/broken: a is removed\n/,
  )
})
