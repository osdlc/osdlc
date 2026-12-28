import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { afterEach, beforeEach, test, vi } from 'vitest'

import {
  apiBreaks,
  declaresBreak,
  latestRelease,
  npmRegistry,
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

test('a type a method takes gains no required property, unless the caller implements the method', () => {
  const input = (rest: string) => [
    `export interface O { a: string }\n${rest}`,
    `export interface O { a: string; b: string }\n${rest}`,
  ]
  const required = ['@x/lib: O.b is new and required']
  const [c0, c1] = input('export interface C { send(o: O): void }\n')
  assert.deepEqual(breaks(c0!, c1!), required)
  const [v0, v1] = input('export declare const api: { run(o: O): void }\n')
  assert.deepEqual(breaks(v0!, v1!), required)
  // The caller passes the listener, so the library builds the O it gets.
  const [l0, l1] = input(
    'export interface L { on(o: O): void }\nexport declare function f(l: L): void\n',
  )
  assert.deepEqual(breaks(l0!, l1!), [])
  // The same for a listener that only another type's method takes.
  const [m0, m1] = input(
    'export interface C { sub(l: L): void }\nexport interface L { on(o: O): void }\n',
  )
  assert.deepEqual(breaks(m0!, m1!), [])
  // A type that is both taken and handed out may be the caller's own: missed, never a false failure.
  const [h0, h1] = input(
    'export interface H { write(o: O): void }\n' +
      'export declare function open(): H\nexport declare function close(h: H): void\n',
  )
  assert.deepEqual(breaks(h0!, h1!), [])
  // A type no entry point exports counts, however the caller gets it.
  for (const out of [
    'export declare function open(): Promise<H>',
    'export declare const open: () => H',
    'export declare const conn: H',
    'export declare class C { open(): H }',
    'export declare class C { get conn(): H }',
    'export declare class C { conn: H }',
  ]) {
    const [r0, r1] = input(`interface H { write(o: O): void }\n${out}\nexport {}\n`)
    assert.deepEqual(breaks(r0!, r1!), required, out)
  }
  // A setter or a function field takes a type too, so its methods are the caller's.
  // The last is a miss: `on` may be a callback the caller assigns, which calls `h.write`.
  for (const members of [
    'get h(): H; set h(h: H)',
    'on: (h: H) => void; current(): H',
    'on: (h: H) => void',
  ]) {
    const [s0, s1] = input(
      `interface H { write(o: O): void }\nexport declare class C { ${members} }\nexport { H }\n`,
    )
    assert.deepEqual(breaks(s0!, s1!), [], members)
  }
  // A function field may be a callback the caller assigns, which the library calls.
  const [k0, k1] = input('export declare class C { onO: (o: O) => void }\n')
  assert.deepEqual(breaks(k0!, k1!), [])
  // What a setter takes is an input.
  const [p0, p1] = input('export declare class C { set o(o: O) }\n')
  assert.deepEqual(breaks(p0!, p1!), required)
  // A method that takes its own type does not make the type the caller's.
  const [x0, x1] = input('export interface Tx { run(o: O): void; join(other: Tx): void }\n')
  assert.deepEqual(breaks(x0!, x1!), required)
  // An input's inherited properties are the caller's to fill in.
  assert.deepEqual(
    breaks(
      'export interface B { a: string }\nexport interface I extends B {}\nexport declare function f(i: I): void\n',
      'export interface B { a: string; b: string }\nexport interface I extends B {}\nexport declare function f(i: I): void\n',
    ),
    ['@x/lib: B.b is new and required', '@x/lib: I.b is new and required'],
  )
  // Type aliases, of a function and of an object type.
  const [a0, a1] = input('export type F = (o: O) => void\n')
  assert.deepEqual(breaks(a0!, a1!), required)
  const [t0, t1] = input('export type T = { run: (o: O) => void }\n')
  assert.deepEqual(breaks(t0!, t1!), required)
  // A caller's object still fits when the property is left out or optional.
  const [w0, w1] = input(
    "export declare function f(o: Partial<O>): void\nexport declare function g(o: Omit<O, 'b'>): void\n",
  )
  assert.deepEqual(breaks(w0!, w1!), [])
})

test('a public member made private or protected is breaking', () => {
  assert.deepEqual(
    breaks(
      'export declare class A { x: number; m(): void; protected p: number }\n',
      'export declare class A { private x; protected m(): void; protected p: number }\n',
    ),
    ['@x/lib: A.x is now private', '@x/lib: A.m is now protected'],
  )
})

test('the value of `export =` is compared', () => {
  const f = 'declare function f(a: string): void\nexport = f\n'
  assert.deepEqual(breaks(f, f), [])
  assert.deepEqual(breaks(f, 'declare function f(a: string, b: string): void\nexport = f\n'), [
    '@x/lib: export =() needs 2 arguments, was 1',
  ])
  assert.deepEqual(breaks(f, 'export {}\n'), ['@x/lib: export = is removed'])
})

test('a property no member of a union has any more is removed', () => {
  assert.deepEqual(
    breaks(
      "export type R = { k: 'a'; x: 1 } | { k: 'b'; x: 2 }\n",
      "export type R = { k: 'a' } | { k: 'b' }\n",
    ),
    ['@x/lib: R.x is removed'],
  )
  // A caller may still pass the member it passed before.
  const f = 'export declare function f(o: O): void\n'
  assert.deepEqual(
    breaks(
      `export type O = { path: string }\n${f}`,
      `export type O = { path: string } | { url: string }\n${f}`,
    ),
    [],
  )
  // It fits none of these.
  assert.deepEqual(
    breaks(
      `export type O = { path: string }\n${f}`,
      `export type O = { path: string; force: boolean } | { url: string; a: 1; b: 1 }\n${f}`,
    ),
    ['@x/lib: O.force is new and required'],
  )
})

test('a member of a function and namespace is reported once', () => {
  assert.deepEqual(
    breaks(
      'export declare function f(): void\nexport declare namespace f { const a: 1; const b: 1 }\n',
      'export declare function f(): void\nexport declare namespace f { const b: 1 }\n',
    ),
    ['@x/lib: f.a is removed'],
  )
})

test('an entry point a pattern now covers is not removed', () => {
  const files = { 'dist/plugin.d.ts': 'export declare const p: 1\n' }
  const old = write(join(root, 'old'), files, {
    exports: { './plugin': { types: './dist/plugin.d.ts' } },
  })
  const exports = { './*': { types: './dist/*.d.ts' } }
  assert.deepEqual(apiBreaks(old, write(join(root, 'new'), files, { exports })), [])
  assert.deepEqual(apiBreaks(old, write(join(root, 'gone'), {}, { exports })), [
    '@x/lib/plugin: the entry point is removed',
  ])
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

test('the Breaking marker may follow the group', () => {
  const at = (summary: string) =>
    declaresBreak('@x/lib', '0.2.0', '0.2.0', [
      { file: 'a.md', releases: { '@x/lib': 'minor' }, summary },
    ])
  assert.equal(at('Removed: **Breaking:** `x`.'), 'changeset')
  assert.equal(at('**Breaking:** Removed: `x`.'), 'changeset')
  assert.equal(at('Not **Breaking:** at all.'), null)
})

// The stand-in for npm is a shell script.
test.skipIf(process.platform === 'win32')(
  'npmRegistry reads versions and unpacks a release',
  () => {
    const lib = write(join(root, 'package'), { 'dist/index.d.ts': 'export {}\n' })
    execFileSync('tar', ['-czf', 'lib.tgz', 'package'], { cwd: root })
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'npm'),
      `#!/bin/sh
case "$1 $2" in
  'view @x/one') echo '"0.1.0"' ;;
  'view @x/two') echo '["0.1.0","0.2.0"]' ;;
  'view @x/none') echo 'npm error code E404' >&2; exit 1 ;;
  'view @x/down') echo 'npm error code ECONNREFUSED' >&2; exit 1 ;;
  'pack @x/lib@0.2.0') cp '${root}/lib.tgz' "$6" ;;
esac
`,
      { mode: 0o755 },
    )
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env['PATH']}`)
    try {
      const npm = npmRegistry(root)
      assert.deepEqual(npm.versions('@x/one'), ['0.1.0'])
      assert.deepEqual(npm.versions('@x/two'), ['0.1.0', '0.2.0'])
      assert.equal(npm.versions('@x/none'), null)
      assert.throws(() => npm.versions('@x/down'), /ECONNREFUSED/)
      const dest = join(root, 'dest')
      mkdirSync(dest)
      const unpacked = npm.unpack('@x/lib', '0.2.0', dest)
      assert.equal(unpacked, join(dest, 'package'))
      assert.deepEqual(apiBreaks(unpacked, lib), [])
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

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
  lib('pattern', '', { exports: { './*': { types: './dist/*.d.ts' } } })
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
      '@x/pattern 0.2.0 skipped: no type declarations',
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
