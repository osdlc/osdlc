import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

import { test } from 'vitest'

import { stabilityRs } from '@osdlc/package-checks'

const { stabilityProblems } = stabilityRs

const readme = (body: string) => `# demo\n\n## Stability\n\n${body}\n\n## License\n\nMIT\n`
const lib = (text: string) => [{ path: 'lib.rs', text }]
const EXPERIMENTAL = 'These items are experimental and may change:\n\n'

test('a crate without markers is not checked', () => {
  assert.deepEqual(stabilityProblems('# demo\n', lib('pub fn a() {}\n')), [])
  assert.deepEqual(stabilityProblems(readme('This is a 0.x crate.'), lib('pub fn a() {}\n')), [])
})

test('the experimental list and the markers name the same items', () => {
  const src = lib(
    '/// **Experimental.** Not read yet.\n#[must_use]\npub fn a() {}\n\npub fn b() {}\n',
  )
  assert.deepEqual(stabilityProblems(readme(`${EXPERIMENTAL}- \`Tokens::a\``), src), [])
  const missing = stabilityProblems(readme(EXPERIMENTAL), src)
  assert.equal(missing.length, 1)
  assert.match(missing[0]!, /src\/lib\.rs marks `a` experimental/)
  const extra = stabilityProblems(readme(`${EXPERIMENTAL}- \`a\`\n- \`b\``), src)
  assert.equal(extra.length, 1)
  assert.match(extra[0]!, /lists `b` as experimental/)
})

test('markers without a Stability section are a problem', () => {
  const problems = stabilityProblems('# demo\n', lib('/// **Experimental.**\npub fn a() {}\n'))
  assert.match(problems.join(), /add a "## Stability" section/)
})

test('a list whose last marker was deleted is a problem', () => {
  const at = (src: string) => stabilityProblems(readme(`${EXPERIMENTAL}- \`a\``), lib(src))
  assert.match(at('pub fn a() {}\n').join(), /no item in src\/ is marked/)
  // Prose of the crate's own, not the marker: the crate does not use markers.
  assert.deepEqual(at('/// Experimental: may change.\npub fn a() {}\n'), [])
})

test('each kind of item is named, past attributes and comments', () => {
  const marked = (item: string) =>
    stabilityProblems(readme(EXPERIMENTAL), lib(`/// **Experimental.**\n${item}\n`)).join()
  const cases: [string, string][] = [
    ['pub async fn a() {}', 'a'],
    ['pub const fn a() {}', 'a'],
    ['pub unsafe extern "C" fn a() {}', 'a'],
    ['pub const A: u8 = 1;', 'A'],
    ['pub static A: u8 = 1;', 'A'],
    ['pub trait A {}', 'A'],
    ['pub type A = u8;', 'A'],
    ['pub mod a;', 'a'],
    ['pub(crate) struct A;', 'A'],
    ['macro_rules! a {', 'a!'],
    ['pub use b::A;', 'A'],
    ['pub use serde_json;', 'serde_json'],
    ['    Variant(u8),', 'Variant'],
    ['    Last', 'Last'],
    ['    pub field: u8,', 'field'],
    ['// a note\n#[derive(\n    Debug,\n)]\npub enum A {}', 'A'],
    ['#[doc = "[" ]\npub enum A {}', 'A'],
  ]
  for (const [item, name] of cases) {
    assert.ok(marked(item).includes(`marks \`${name}\` experimental`), `${item}: ${marked(item)}`)
  }
})

test('a marker in an attribute counts, and a file may end its lines in CRLF', () => {
  const src = '#[cfg_attr(doc, doc = "\\n**Experimental.**")]\r\npub struct A;\r\n'
  const text = readme(`${EXPERIMENTAL}- \`A\``).replaceAll('\n', '\r\n')
  assert.deepEqual(stabilityProblems(text, lib(src)), [])
})

test('a marker is read from docs, across a blank line, and not from an ordinary comment', () => {
  const at = (src: string) => stabilityProblems(readme(EXPERIMENTAL), lib(src))
  assert.match(at('/// **Experimental.**\n\npub fn a() {}\n').join(), /marks `a` experimental/)
  assert.deepEqual(at('// Items marked **Experimental.** may change.\npub fn a() {}\n'), [])
})

test('a marker with no item after it is a problem', () => {
  const problems = stabilityProblems(readme(''), lib('/// **Experimental.**\n}\n'))
  assert.match(problems.join(), /src\/lib\.rs:2: no item name after a stability marker/)
})

test('an unstable module is listed by its file name, and covers its items', () => {
  const sources = [
    { path: 'lib.rs', text: '/// **Stability:** stable in 0.x.\npub fn a() {}\n' },
    { path: 'parse.rs', text: '//! **Stability:** unstable. May change.\n\npub fn b() {}\n' },
    { path: 'emit/mod.rs', text: '//! **Stability:** unstable.\n\npub fn c() {}\n' },
  ]
  const body = 'Stable in 0.x: `a`.\n\nUnstable, may change:\n\n- `parse`: the parser.\n- `emit`'
  assert.deepEqual(stabilityProblems(readme(body), sources), [])
})

test('once one item is stable, every public item needs a marker', () => {
  const stable = '/// **Stability:** stable in 0.x.\npub fn a() {}\n\n'
  const at = (rest: string) => stabilityProblems(readme('Stable: `a`.'), lib(stable + rest))
  assert.match(at('pub struct B;\n').join(), /`B` is public and has no stability marker/)
  assert.match(at('#[macro_export]\nmacro_rules! m {\n').join(), /`m!` is public/)
  // Marked in words of its own, private, crate-only, or not at the top level.
  const follows = '/// **Stability:** follows `serde_json` 1.x.\npub use serde_json;\n'
  assert.match(at(follows).join(), /`serde_json` is public; name it in README/)
  assert.deepEqual(
    stabilityProblems(readme('Stable: `a`. Re-exported: `serde_json`.'), lib(stable + follows)),
    [],
  )
  assert.deepEqual(at('macro_rules! m {\n'), [])
  assert.deepEqual(
    at('fn b() {}\npub(crate) fn c() {}\npub mod d;\nimpl X {\n    pub fn e() {}\n}\n'),
    [],
  )
})

test('the README names each stable item, and a "Stable in 0.x:" list names only those', () => {
  const src = lib('/// **Stability:** stable in 0.x.\npub fn a() {}\n')
  assert.match(stabilityProblems(readme('0.x.'), src).join(), /marks `a` stable; name it/)
  assert.deepEqual(stabilityProblems(readme('Stable: `a`, not `b`.'), src), [])
  const listed = stabilityProblems(readme('Stable in 0.x: `a`,\n`b`.'), src)
  assert.match(listed.join(), /lists `b` as stable/)
})

test('only a list introduced as experimental is read, wrapped bullets included', () => {
  const src = lib('/// **Experimental.**\npub fn z() {}\n')
  const at = (body: string) =>
    stabilityProblems(readme(body), src)
      .map((p) => /lists `(\w+)` as experimental/.exec(p)?.[1])
      .filter((name) => name !== undefined)
  const body = [
    'Except these, which are',
    'experimental:',
    '',
    '- `A`, `b::c` and `D`',
    '- `E`: like `F`,',
    '  or `G`',
    '',
    'Notes:',
    '',
    '- `H` is `#[non_exhaustive]`.',
  ].join('\n')
  assert.deepEqual(at(body), ['A', 'c', 'D', 'E'])
  // No blank line before the list, and a paragraph that introduces no list.
  assert.deepEqual(at('Experimental:\n- `A`'), ['A'])
  assert.deepEqual(at('Nothing is experimental.\n\n- `A`'), [])
})

test('a "Stable in 0.x:" list is held to the markers, even when no marker is left', () => {
  const body = 'Stable in 0.x: `a`.\n\nUnstable:\n\n- `b`'
  const at = (src: string) => stabilityProblems(readme(body), lib(src)).join('\n')
  assert.match(at('pub fn a() {}\n/// **Experimental.**\npub fn b() {}\n'), /lists `a` as stable/)
  assert.match(at('pub fn a() {}\npub fn b() {}\n'), /lists `a` as stable/)
  // Named in the section, but not in the paragraph that lists the stable ones.
  const c = '/// **Stability:** stable in 0.x.\npub fn c() {}\n'
  assert.match(
    stabilityProblems(readme('Stable in 0.x: `a`.\n\nSee `c`.'), lib(c)).join('\n'),
    /marks `c` stable; name it/,
  )
})

test('a "Stable in 0.x:" list may be bullets', () => {
  const src = lib('/// **Stability:** stable in 0.x.\npub fn a() {}\n')
  assert.deepEqual(stabilityProblems(readme('Stable in 0.x:\n\n- `a`: the first.'), src), [])
  assert.match(
    stabilityProblems(readme('Stable in 0.x:\n\n- `a`\n- `b`'), src).join(),
    /lists `b` as stable/,
  )
})

test('a word that only contains "unstable" does not hide a deleted marker', () => {
  const src = lib('pub fn a() {\n    v.sort_unstable();\n}\n')
  assert.match(
    stabilityProblems(readme(`${EXPERIMENTAL}- \`a\``), src).join(),
    /no item in src\/ is marked/,
  )
})

test('a re-export of a marked item needs no marker, and one of an unmarked item does', () => {
  const at = (use: string) =>
    stabilityProblems(readme('Stable in 0.x: `Value`.'), [
      { path: 'lib.rs', text: `mod value;\n${use}\n` },
      { path: 'value.rs', text: '/// **Stability:** stable in 0.x.\npub struct Value;\n' },
    ])
  assert.deepEqual(at('pub use value::Value;'), [])
  assert.match(at('pub use value::Other;').join(), /`Other` is public/)
})

test('an unstable module covers the files in its folder, and no others', () => {
  const at = (path: string) =>
    stabilityProblems(readme('Stable in 0.x: `a`.\n\nUnstable:\n\n- `parse`\n- `emit`'), [
      { path: 'lib.rs', text: '/// **Stability:** stable in 0.x.\npub fn a() {}\n' },
      { path, text: 'pub fn lex() {}\n' },
      { path: 'parse.rs', text: '//! **Stability:** unstable.\n\npub mod lexer;\n' },
      { path: 'emit/mod.rs', text: '//! **Stability:** unstable.\n' },
    ])
  assert.deepEqual(at('parse/lexer.rs'), [])
  assert.deepEqual(at('emit/deep/x.rs'), [])
  assert.match(at('parser/lexer.rs').join(), /`lex` is public/)
})

test('a marker in the docs of the crate root marks no module', () => {
  const at = (path: string) =>
    stabilityProblems('# demo\n', [{ path, text: '//! **Stability:** unstable.\n' }])
  assert.deepEqual(at('lib.rs'), [])
  assert.deepEqual(at('main.rs'), [])
  assert.match(at('parse.rs').join(), /add a "## Stability" section/)
})

test('a method needs no marker, documented or not', () => {
  const src = lib(
    '/// **Stability:** stable in 0.x.\npub struct A;\nimpl A {\n    /// Makes one.\n    pub fn new() {}\n}\n',
  )
  assert.deepEqual(stabilityProblems(readme('Stable in 0.x: `A`.'), src), [])
})

test('a misspelt marker is a problem, with its line', () => {
  const at = (doc: string) =>
    stabilityProblems('# demo\n', lib(`pub fn z() {}\n${doc}\npub fn a() {}\n`)).join()
  assert.match(at('/// **Experimental**: new.'), /src\/lib\.rs:3: not a stability marker/)
  assert.match(at('/// **Experimental:** new.'), /not a stability marker/)
  assert.match(at('/// **Stability:** experimental'), /not a stability marker/)
  assert.equal(at('/// **Experimental features** are off.'), '')
})

test('the example in the README passes', () => {
  const text = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const block = (lang: string) =>
    new RegExp(`## Stability markers[^]*?\`\`\`${lang}\\n([^]*?)\`\`\``).exec(text)![1]!
  assert.deepEqual(stabilityProblems(block('md'), lib(block('rust'))), [])
})
