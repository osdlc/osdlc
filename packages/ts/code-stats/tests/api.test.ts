import { describe, expect, test } from 'vitest'

import { apiLanguage, diffApi, extractApi, isEntryPoint } from '../src/analysis/api.ts'
import { loadTypeScript } from '../src/analysis/typescript.ts'

const ts = loadTypeScript(process.cwd())

describe('apiLanguage', () => {
  test('entry points only for TS', () => {
    expect(apiLanguage('pkg/src/index.ts')).toBe('ts')
    expect(isEntryPoint('pkg/src/index.ts')).toBe(true)
    expect(isEntryPoint('pkg/src/util.ts')).toBe(false)
    expect(apiLanguage('pkg/src/util.ts')).toBe('ts')
    expect(apiLanguage('pkg/src/util.test.ts')).toBeNull()
    expect(apiLanguage('pkg/index.d.ts')).toBeNull()
    expect(apiLanguage('crates/x/src/lib.rs')).toBe('rust')
  })
})

describe('TS surface', () => {
  const before = `export function a(x: number): number { return x }
export const K = 1
export interface I { a: string }
export { b, c as d } from './m'
export * from './all'
function hidden() {}
`
  const after = `export function a(x: number, y: number): number { return x }
export const K = 2
export type T = string
export {
  b,
  e,
} from './m'
export * from './all'
export default 1
`
  test('added, removed, changed', () => {
    const d = diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts))
    expect(d.changed).toEqual(['a'])
    expect(d.added.sort()).toEqual(['T', 'default', 'e'])
    expect(d.removed.sort()).toEqual(['I', 'I.a', 'd'])
  })
  test('type-only specifiers in a list are keyed by their name', () => {
    expect([...extractApi('ts', 'export {\n  type A,\n  b,\n}', 'x.ts', ts).keys()].sort()).toEqual(
      ['A', 'b'],
    )
  })
  test('a /* inside a string does not hide the exports after it', () => {
    const before = `const GLOB = 'packages/*/src'
export function a() {}
export function b() {}
/** doc */
export function c() {}`
    const after = before
      .replace('export function a() {}', 'export function a(x: number) {}')
      .replace('/** doc */', 'export function added() {}\n/** doc */')
    expect([...extractApi('ts', before, 'x.ts', ts).keys()].sort()).toEqual(['a', 'b', 'c'])
    const d = diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts))
    expect(d).toEqual({ added: ['added'], removed: [], changed: ['a'] })
    const noGlob = before.replace("const GLOB = 'packages/*/src'\n", '')
    expect(
      diffApi(extractApi('ts', noGlob, 'x.ts', ts), extractApi('ts', before, 'x.ts', ts)),
    ).toEqual({
      added: [],
      removed: [],
      changed: [],
    })
  })
  test('a comment that quotes an export is still stripped', () => {
    const src =
      '/**\n * export function fake() {}\n */\n// export const nope = 1\nexport const k = "//x"'
    expect([...extractApi('ts', src, 'x.ts', ts).keys()]).toEqual(['k'])
  })
  test('const initializer change is not an API change', () => {
    expect(extractApi('ts', 'export const K = 1', 'x.ts', ts).get('K')).toBe(
      extractApi('ts', 'export const K = 2', 'x.ts', ts).get('K'),
    )
  })
})

describe('Rust surface', () => {
  test('pub items only', () => {
    const m = extractApi(
      'rust',
      'pub fn a(x: u8) -> u8 {\n}\npub(crate) fn hidden() {}\nfn private() {}\n    pub struct S;\npub async fn b() {}\n',
      'x.rs',
      null,
    )
    expect([...m.keys()].sort()).toEqual(['fn a', 'fn b', 'struct S'])
    expect(m.get('fn a')).toBe('fn a(x: u8) -> u8')
  })
})

describe('exported class and interface members', () => {
  const before = `export class Git {
  private secret = 1
  #hidden = 2
  run(a: string): void {}
  get head(): string { return '' }
}
export interface Opts { a?: string }
class Internal { m() {} }
`
  const after = `export class Git {
  private secret = 1
  #hidden = 2
  run(
    a: string,
    b: number,
  ): void {}
  get head(): string { return '' }
  soft(rev: string): void {}
  static readonly KIND = 'x'
}
export interface Opts { a?: string; b: number }
class Internal { m() {} n() {} }
`
  test('added and changed members are found, private and unexported are not', () => {
    const d = diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts))
    expect(d.added.sort()).toEqual(['Git.KIND', 'Git.soft', 'Opts.b'])
    expect(d.changed).toEqual(['Git.run'])
    expect(d.removed).toEqual([])
  })
})

describe('signatures that share a key', () => {
  const delta = (before: string, after: string, lang: 'ts' | 'rust' = 'ts') =>
    diffApi(extractApi(lang, before, 'x.ts', ts), extractApi(lang, after, 'x.ts', ts))

  test('removing a getter that has a setter is a change', () => {
    const before = 'export class A {\n  get x(): number { return 1 }\n  set x(v: number) {}\n}\n'
    const after = 'export class A {\n  set x(v: number) {}\n}\n'
    expect(delta(before, after).changed).toEqual(['A.x'])
  })

  test('adding, removing or changing a method overload is a change', () => {
    const impl = '  m(a: any) {}\n}\n'
    const before = `export class C {\n${impl}`
    const after = `export class C {\n  m(a: number): void\n${impl}`
    expect(delta(before, after).changed).toEqual(['C.m'])
  })

  test('removing a top-level function overload is a change', () => {
    const one = 'export function parse(s: string): number;\n'
    const two = 'export function parse(s: string, radix: number): number;\n'
    const impl = 'export function parse(s: string, radix?: number): number { return 0 }\n'
    expect(delta(one + two + impl, one + impl).changed).toEqual(['parse'])
  })

  test('Rust: `pub const fn` and `pub static mut` are keyed by their own names', () => {
    const before =
      'pub const fn new() -> Self { Self }\npub const fn len(&self) -> usize { 0 }\npub static mut X: u8 = 0;\n'
    const after =
      'pub const fn len(&self) -> usize { 0 }\npub static mut X: u8 = 0;\npub extern "C" fn ffi() {}\n'
    const m = extractApi('rust', before, 'x.ts', ts)
    expect([...m.keys()].sort()).toEqual(['fn len', 'fn new', 'static X'])
    expect(m.get('fn len')).toBe('const fn len(&self) -> usize')
    expect(delta(before, after, 'rust')).toEqual({
      added: ['fn ffi'],
      removed: ['fn new'],
      changed: [],
    })
  })

  test('reordering a getter and its setter, or merged declarations, is no change', () => {
    const getSet = 'export class A {\n  get x(): number { return 1 }\n  set x(v: number) {}\n}\n'
    const setGet = 'export class A {\n  set x(v: number) {}\n  get x(): number { return 1 }\n}\n'
    expect(delta(getSet, setGet)).toEqual({ added: [], removed: [], changed: [] })
    const iface = 'export interface X { a: number }\n'
    const value = 'export const X = 1\n'
    expect(delta(iface + value, value + iface)).toEqual({ added: [], removed: [], changed: [] })
  })

  test('Rust: adding `unsafe` or dropping `const` on a public fn is a change', () => {
    const plain = 'pub fn f() {}\n'
    expect(delta(plain, 'pub unsafe fn f() {}\n', 'rust').changed).toEqual(['fn f'])
    expect(delta('pub const fn f() {}\n', plain, 'rust').changed).toEqual(['fn f'])
    expect(delta('pub static X: u8 = 0;\n', 'pub static mut X: u8 = 0;\n', 'rust').changed).toEqual(
      ['static X'],
    )
  })
})

describe('comments and strings', () => {
  test('a `/*` inside a string does not open a comment that swallows exports', () => {
    const before =
      "const GLOB = 'src/*.ts'\nexport function keep(a: string): void {}\nexport function f(a: string): void {}\nconst X = '*/'\n"
    const after = before.replace('f(a: string)', 'f(a: number, b: number)')
    expect([...extractApi('ts', before, 'x.ts', ts).keys()].sort()).toEqual(['f', 'keep'])
    expect(
      diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts)).changed,
    ).toEqual(['f'])
  })

  test('adding a doc comment after a glob string does not add an export', () => {
    const before =
      "export const GLOB = 'packages/*/package.json'\nexport function alpha() {}\nexport function beta() {}\n/** gamma doc */\nexport function gamma() {}\n"
    const after = before.replace('export function beta', '/** beta doc */\nexport function beta')
    expect(
      diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts)),
    ).toEqual({
      added: [],
      removed: [],
      changed: [],
    })
  })

  test('a trailing line comment in an export list is not part of the next name', () => {
    const before = "export {\n  foo, // the foo\n  bar,\n} from './impl.ts'\n"
    expect([...extractApi('ts', before, 'x.ts', ts).keys()].sort()).toEqual(['bar', 'foo'])
    const after = before.replace('the foo', 'the foo, now cached')
    expect(
      diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts)),
    ).toEqual({
      added: [],
      removed: [],
      changed: [],
    })
  })

  test('a `/*` inside a regex literal does not open a comment that swallows exports', () => {
    const source =
      'const SLASH_OR_STAR = /[/*]/\nexport const a = 1\nexport function b(): void {}\n'
    expect([...extractApi('ts', source, 'x.ts', null).keys()].sort()).toEqual(['a', 'b'])
  })

  test('Rust: a lifetime opens no string, so a comment after it is still stripped', () => {
    const source = [
      "pub fn name<'a>(x: &'a str) -> &'a str { x } // pub use hidden::Old;",
      "impl<'a> Wrap<'a> {} /* pub use hidden::Gone; */",
      'pub use crate::shown::New;',
    ].join('\n')
    expect([...extractApi('rust', source, 'lib.rs', null).keys()].sort()).toEqual([
      'fn name',
      'use New',
    ])
  })

  test('Rust: a `pub` item inside a block comment is not API', () => {
    const source = [
      '/*',
      'pub fn old() {}',
      '*/',
      'pub fn kept() -> &\'static str { "pub fn not_this" }',
    ].join('\n')
    const api = extractApi('rust', source, 'lib.rs', null)
    expect([...api.keys()]).toEqual(['fn kept'])
    expect(api.get('fn kept')).toBe("fn kept() -> &'static str")
  })

  test('a const cut at its initializer keeps an arrow in its type', () => {
    const before = 'export const f: (a: number) => number = (a) => a'
    const after = 'export const f: (a: number) => string = (a) => String(a)'
    expect(extractApi('ts', before, 'x.ts', ts).get('f')).toBe('const f: (a: number) => number')
    expect(
      diffApi(extractApi('ts', before, 'x.ts', ts), extractApi('ts', after, 'x.ts', ts)).changed,
    ).toEqual(['f'])
  })
})

test('Rust items that share a name across impl blocks are all compared', () => {
  const before =
    'impl A {\n    pub fn new(x: u32) -> Self { A }\n}\nimpl B {\n    pub fn new() -> Self { B }\n}\n'
  const after =
    'impl A {\n    pub fn new(x: u64, y: bool) -> Self { A }\n}\nimpl B {\n    pub fn new() -> Self { B }\n}\n'
  const d = diffApi(
    extractApi('rust', before, 'x.rs', null),
    extractApi('rust', after, 'x.rs', null),
  )
  expect(d.changed).toEqual(['fn new'])
})

test("Rust's pub use re-exports are API: removing one is reported", () => {
  const before = [
    'pub use crate::inner::Widget;',
    'pub use crate::x::{',
    '  A,',
    '  b::C as D,',
    '  e::{self, F},',
    '  g::*,',
    '};',
    'pub(crate) use crate::hidden::H;',
    '// pub use commented::Out;',
    'pub mod inner;',
  ].join('\n')
  const api = extractApi('rust', before, 'lib.rs', null)
  expect([...api.keys()].sort()).toEqual(
    [
      'mod inner',
      'use * from crate::x::g',
      'use A',
      'use D',
      'use F',
      'use Widget',
      'use e',
    ].sort(),
  )
  expect(api.get('use D')).toBe('pub use crate::x::b::C as D')
  const after = before.replace('pub use crate::inner::Widget;\n', '')
  expect(diffApi(api, extractApi('rust', after, 'lib.rs', null))).toEqual({
    added: [],
    removed: ['use Widget'],
    changed: [],
  })
})

describe('what is not a declaration here, and what a signature holds', () => {
  const keys = (lang: 'ts' | 'rust', source: string) => [
    ...extractApi(lang, source, lang === 'ts' ? 'x.ts' : 'x.rs', null).keys(),
  ]
  const changed = (lang: 'ts' | 'rust', before: string, after: string) =>
    diffApi(extractApi(lang, before, 'x', null), extractApi(lang, after, 'x', null)).changed

  test('a file with CRLF line ends has the API it has with LF', () => {
    const tsSource = "export const a = 1\nexport function f() {}\nexport { b } from './b'\n"
    const rustSource = 'pub fn f() {}\npub use a::B;\n'
    for (const [lang, source] of [
      ['ts', tsSource],
      ['rust', rustSource],
    ] as const) {
      const lf = extractApi(lang, source, 'x', null)
      expect(lf.size).toBeGreaterThan(1)
      expect(extractApi(lang, source.replaceAll('\n', '\r\n'), 'x', null)).toEqual(lf)
    }
  })

  test('code inside a string is not this file’s API', () => {
    const template = 'const code = `\nexport const inner = 1\nexport { a }\nexport default 1\n`\n'
    expect(keys('ts', `${template}export const real = code\n`)).toEqual(['real'])
    expect(keys('ts', "const s = 'export { a }'\nconst t = \"export * from 'x'\"\n")).toEqual([])
    expect(keys('ts', 'const a = 1; export { a }\n')).toEqual(['a'])
    expect(keys('rust', 'const T: &str = r#"\npub fn inner() {}\n"#;\npub fn real() {}\n')).toEqual(
      ['fn real'],
    )
  })

  test('a lone backtick, which opens no template, hides no export after it', () => {
    const source = (text: string) =>
      `export const Hint = () => <p>Press ${text}</p>\nexport const B = 1\nexport function C() {}\n`
    expect(keys('ts', source('the key'))).toEqual(['Hint', 'B', 'C'])
    expect(keys('ts', source('the ` key'))).toEqual(['Hint', 'B', 'C'])
  })

  test('the parser, when there is one, says which lines are quoted', () => {
    const ts = loadTypeScript(import.meta.dirname)
    const parsed = (source: string) => [...extractApi('ts', source, 'x.tsx', ts).keys()]
    // Two backticks no template opens, and then one that a template does.
    const lone = 'export const A = () => <p>Press ` now</p>\n'
    const other = 'export const Z = () => <p>Or ` again</p>\n'
    expect(parsed(`${lone}export const b = 1\n${other}export const c = 1\n`)).toEqual([
      'A',
      'b',
      'Z',
      'c',
    ])
    const template =
      '\uFEFFconst t = `\r\nexport const zero = 0 ${x}\r\nexport const one = 1\r\n${y}\r\nexport const two = 2\r\n`\r\nexport const real = "a\\\r\nexport const three = 3"\r\nexport const last = `\r\n`\r\n'
    expect(parsed(template)).toEqual(['real', 'last'])
    // The lexer, out of step after the lone backtick, takes the template's lines for code.
    expect(parsed(`${lone}const t = \`\nexport const no = 1\n\`\nexport const b = 1\n`)).toEqual([
      'A',
      'b',
    ])
    expect(parsed('const t = `\n`; export { t }\n')).toEqual(['t'])
    expect(parsed('const t = `\n${"a"} /* `; export { t }\n')).toEqual(['t'])
    expect(parsed('type T = `\nexport const no = 1\n${string}`; export { T }\n')).toEqual(['T'])
    expect(parsed('const a = <p title="\nexport const no = 1\n" />\nexport { a }\n')).toEqual(['a'])
    expect(parsed('const t = `\n${1} export { no }\n`\nexport { t }\n')).toEqual(['t'])
    // The end of a string is no start of a regex, which would run on into the next `/`.
    const slashes =
      '" />{`/api/${1}`}</p>\nexport const r = [`/v1/*`, `/v2/*`]\nexport const b = 1\n'
    expect(parsed(`export const a = <p><hr className="\n${slashes}`)).toEqual(['a', 'r', 'b'])
    // Nor does JSX text open a string or a comment.
    const after = 'export const b = 1\n'
    expect(parsed(`export const a = <>src/* don't\nexport const no = 1</>\n${after}`)).toEqual([
      'a',
      'b',
    ])
    expect(parsed(`export const a = <p>Don't <I t={\`/api/*\n\`} /></p>\n${after}`)).toEqual([
      'a',
      'b',
    ])
    const tags =
      'export const a = <p><b>x</b> and/or <i t={`/v1/${1}`}>y</i></p>\nexport const r = `/v1/*`\n'
    expect(parsed(tags + after)).toEqual(['a', 'r', 'b'])
    expect(parsed(`export const a = <p><b>x</b> don't /*</p>\n${after}`)).toEqual(['a', 'b'])
    // Nor does a backtick in a regex the lexer takes for a division.
    const regex = 'export function f(s) {\n  if (s) /`/.test(s)\n}\n'
    expect(parsed(`${regex}${after}${regex.replace('f(', 'g(')}`)).toEqual(['f', 'b', 'g'])
    const nested = '(\n<p>\n<b>x</b>\nexport const no = 1\n</p>\n)\n'
    expect(parsed(`export const a = ${nested}${after}`)).toEqual(['a', 'b'])
    // A JSX attribute has no escapes: this backslash is the whole of it.
    expect(parsed(`export const a = <p t="\\" u="/*" />\n${after}`)).toEqual(['a', 'b'])
    const fallback = (text: string) =>
      extractApi('ts', `export function f(x = <i>${text}</i>) {}\n`, 'x.tsx', ts)
    expect(diffApi(fallback('it’s'), fallback("it's")).changed).toEqual(['f'])
    expect(parsed(`const s = \`x; export { no }\n\`\n${after}`)).toEqual(['b'])
    // With a syntax error the parser's ends are guesses, and the lexer reads the file alone.
    for (const start of ['`\n', '`${1}\n', '`\n${1}\n', '`x ${`y\n']) {
      expect(parsed(`const u = ${start}export const b = 1\n`)).toEqual(['b'])
    }
    // `<T>` of a Flow function reads as a tag; ended by the next closing tag, quoted or not.
    for (const open of [
      '<T>(x: T): T => x',
      '<p>hi',
      '<>hi',
      '<p><b>hi</b>',
      '<p a="b"',
      '<p>hi</p',
    ]) {
      expect(parsed(`export const a = ${open}\nexport const b = 1\nexport { c }\n`)).toEqual([
        'a',
        'b',
        'c',
      ])
    }
    const quotedTag = "export const m = 1\nconst h = '</b>'\n"
    expect(parsed(`export const a = <T>(x: T): T => x\n${quotedTag}${after}`)).toEqual([
      'a',
      'm',
      'b',
    ])
    const type = (path: string) => extractApi('ts', `export type P = \`${path}\n/x\`\n`, 'x.ts', ts)
    expect(diffApi(type('/v1/${string}'), type('/v2/${string}')).changed).toEqual(['P'])
    const deep = `const t = \`\n\`\nexport const s = ${'"a" + '.repeat(8000)}"a"\n`
    expect(parsed(deep)).toEqual(['s'])
  })

  test('a type-only star export is read, and is not the same as a plain one', () => {
    const plain = "export * from './a'\nexport * as ns from './b'\n"
    const typed = plain.replaceAll('export *', 'export type *')
    expect(keys('ts', typed)).toEqual(['* from ./a', 'ns'])
    expect(changed('ts', plain, typed)).toEqual(['* from ./a', 'ns'])
  })

  test('the members of a one-line `const enum` are left out, as an `enum`’s are', () => {
    expect(changed('ts', 'export enum E { A }', 'export enum E { A, B }')).toEqual([])
    expect(changed('ts', 'export const enum E { A }', 'export const enum E { A, B }')).toEqual([])
  })

  test('Rust: a new `const` or `static` value is no change, a new type is', () => {
    expect(changed('rust', 'pub const A: u32 = 1;', 'pub const A: u32 = 2;')).toEqual([])
    expect(changed('rust', 'pub static A: &str = "a";', 'pub static A: &str = "b;";')).toEqual([])
    expect(changed('rust', 'pub const A: u32 = 1;', 'pub const A: u64 = 1;')).toEqual(['const A'])
    expect(changed('rust', 'pub type T = u8;', 'pub type T = u16;')).toEqual(['type T'])
    const signature = (source: string) => [...extractApi('rust', source, 'x', null).values()]
    expect(signature('pub const F: fn(u8) -> Vec<<T as I<Item = u8>>::X> = f;')).toEqual([
      'const F: fn(u8) -> Vec<<T as I<Item = u8>>::X>',
    ])
    expect(signature('pub const M: [u8; 1 << 4] = m();')).toEqual(['const M: [u8; 1 << 4]'])
    for (const type of [
      'Foo<{ 8 >> 1 }, Item = u8>',
      'Foo<{ 1 < 2 }>',
      'Foo<fn() -> u8, Item = u8>',
    ]) {
      expect(signature(`pub const T: ${type} = t;`)).toEqual([`const T: ${type}`])
    }
  })

  test('Rust: the `;` of an array type does not end the signature', () => {
    const before = 'pub fn f(x: [u8; 4], y: u8) -> [u8; 2] {}'
    expect(extractApi('rust', before, 'x', null).get('fn f')).toBe(
      'fn f(x: [u8; 4], y: u8) -> [u8; 2]',
    )
    expect(changed('rust', before, before.replace('y: u8', 'y: u16'))).toEqual(['fn f'])
    const braced = 'pub fn g(x: Foo<{ N }>, y: u8) -> u8 { 1 }'
    expect(extractApi('rust', braced, 'x', null).get('fn g')).toBe(
      'fn g(x: Foo<{ N }>, y: u8) -> u8',
    )
    expect(changed('rust', braced, braced.replace('y: u8', 'y: u16'))).toEqual(['fn g'])
    expect(changed('rust', 'pub struct S(pub [u8; 4]);', 'pub struct S(pub [u8; 8]);')).toEqual([
      'struct S',
    ])
  })
})
