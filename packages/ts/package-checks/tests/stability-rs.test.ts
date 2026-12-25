import { strict as assert } from 'node:assert'

import { test } from 'vitest'

import { stabilityRs } from '@osdlc/package-checks'

const { stabilityLists, stabilityProblems } = stabilityRs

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
  assert.match(problems.join(), /no item name after a stability marker/)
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
  const lists = stabilityLists(
    [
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
    ].join('\n'),
  )
  assert.deepEqual([...lists.experimental], ['A', 'c', 'D', 'E'])
  assert.equal(lists.stable, null)
})
