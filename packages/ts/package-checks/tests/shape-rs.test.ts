import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test } from 'vitest'

import { section, shapeRs } from '@osdlc/package-checks'

const {
  changelogProblems,
  checkWorkspace,
  crateProblems,
  isUnpublished,
  layoutProblems,
  manifestProblems,
  parseToml,
  publishedManifestProblems,
  readmeProblems,
  workspaceMembers,
} = shapeRs

const GOOD_TOML = `
# a comment
[package]
name = "demo"
version = "0.1.0"
edition.workspace = true
rust-version.workspace = true
description = "A demo # not a comment."
license.workspace = true
repository.workspace = true
readme = "README.md"
keywords = ["a", "b"]
categories = ["filesystem"]
include = [
  "src/**/*.rs", # trailing comment
  "README.md",
  "CHANGELOG.md",
  "LICENSE-MIT",
  "LICENSE-APACHE",
]

[dependencies]
thiserror = { workspace = true }

[lints]
workspace = true
`

const GOOD_README =
  '# demo\n\n## Install\n\n```sh\ncargo add demo\n```\n\n## License\n\nMIT or Apache.\n'
const GOOD_ENTRIES = {
  files: ['Cargo.toml', 'README.md', 'CHANGELOG.md', 'LICENSE-MIT', 'LICENSE-APACHE'],
  dirs: ['src', 'examples'],
}
const good = () => ({
  dirName: 'demo',
  manifest: parseToml(GOOD_TOML),
  entries: GOOD_ENTRIES,
  readme: GOOD_README,
  changelog: '# Changelog\n',
})

test('parseToml reads tables, dotted keys, multi-line arrays and strips comments', () => {
  const t = parseToml(GOOD_TOML)
  assert.equal(t.package.name, 'demo')
  assert.deepEqual(t.package['rust-version'], { workspace: true })
  assert.equal(t.package.description, 'A demo # not a comment.')
  assert.equal(t.package.include.length, 5)
  assert.deepEqual(t.dependencies.thiserror, { workspace: true })
  assert.deepEqual(t.lints, { workspace: true })
})

test('parseToml reads [[array]] tables', () => {
  const t = parseToml('[[test]]\nname = "a"\n\n[[test]]\nname = "b"\n')
  assert.deepEqual(t.test, [{ name: 'a' }, { name: 'b' }])
})

test('workspaceMembers reads the members list, however it is wrapped', () => {
  assert.deepEqual(workspaceMembers('[workspace]\nmembers = ["a", "b"]\n'), ['a', 'b'])
  assert.deepEqual(workspaceMembers('[workspace]\nmembers = [\n  "a",\n  "b",\n]\n'), ['a', 'b'])
  assert.deepEqual(workspaceMembers('[package]\nname = "x"\n'), [])
})

test('a crate in the shape has no problems', () => {
  assert.deepEqual(crateProblems(good()), [])
})

test('a published crate is held to its stability markers, when its sources are given', () => {
  const readme = `${GOOD_README}\n## Stability\n\nExperimental:\n\n- \`b\`\n`
  const sources = [{ path: 'lib.rs', text: '/// **Experimental.**\npub fn a() {}\n' }]
  const problems = crateProblems({ ...good(), readme, sources })
  assert.equal(problems.length, 2)
  assert.match(problems.join('\n'), /marks `a` experimental[^]*lists `b` as experimental/)
  assert.deepEqual(crateProblems({ ...good(), readme }), [])
  const manifest = parseToml(GOOD_TOML.replace('[package]', '[package]\npublish = false'))
  assert.deepEqual(crateProblems({ ...good(), manifest, readme, sources }), [])
})

test('every workspace field must come from the workspace', () => {
  for (const key of ['edition', 'rust-version', 'license', 'repository']) {
    const manifest = parseToml(GOOD_TOML)
    manifest.package[key] = key === 'edition' ? '2024' : 'x'
    const problems = manifestProblems('demo', manifest)
    assert.equal(problems.length, 1, key)
    assert.match(problems[0]!, new RegExp(`package.${key}`))
  }
})

test('the name must be the directory name and the description must not be empty', () => {
  const manifest = parseToml(GOOD_TOML)
  manifest.package.name = 'other'
  manifest.package.description = '  '
  assert.equal(manifestProblems('demo', manifest).length, 2)
})

test('[lints] must be workspace = true', () => {
  const manifest = parseToml(GOOD_TOML)
  delete manifest.lints
  assert.match(manifestProblems('demo', manifest).join('\n'), /\[lints\]/)
})

test('a published crate needs readme, keywords, categories and include', () => {
  const manifest = parseToml(GOOD_TOML)
  manifest.package.readme = 'README.txt'
  manifest.package.keywords = []
  delete manifest.package.categories
  assert.equal(publishedManifestProblems(manifest).length, 3)
})

test('keywords are capped at five', () => {
  const manifest = parseToml(GOOD_TOML)
  manifest.package.keywords = ['a', 'b', 'c', 'd', 'e', 'f']
  assert.match(publishedManifestProblems(manifest).join('\n'), /allows 5/)
})

test('include must ship src, the README, the CHANGELOG and both licences, and may ship more', () => {
  const manifest = parseToml(GOOD_TOML)
  manifest.package.include = ['tests/**/*.rs', 'README.md']
  const problems = publishedManifestProblems(manifest).join('\n')
  assert.match(problems, /src\//)
  assert.match(problems, /CHANGELOG\.md/)
  assert.match(problems, /LICENSE-MIT/)
  assert.match(problems, /LICENSE-APACHE/)
  manifest.package.include = [...parseToml(GOOD_TOML).package.include, 'tests/**/*.rs']
  assert.deepEqual(publishedManifestProblems(manifest), [])
  delete manifest.package.include
  assert.match(publishedManifestProblems(manifest).join('\n'), /include is missing/)
})

test('a published crate keeps its files and directories', () => {
  assert.deepEqual(layoutProblems(GOOD_ENTRIES, true), [])
  const problems = layoutProblems({ files: ['Cargo.toml'], dirs: [] }, true)
  assert.equal(problems.length, 6)
})

test('README.md needs its title, Install with cargo add, and License naming both licences', () => {
  assert.deepEqual(readmeProblems('demo', GOOD_README), [])
  assert.equal(readmeProblems('demo', '# other\n').length, 3)
  assert.match(
    readmeProblems('demo', '# demo\n\n## Install\n\nnothing\n\n## License\n\nMIT\n').join('\n'),
    /cargo add demo/,
  )
  assert.match(
    readmeProblems('demo', '# demo\n\n## Install\n\ncargo add demo\n\n## License\n\nMIT\n').join(
      '\n',
    ),
    /each of MIT and Apache/,
  )
})

test('a heading inside a fence is not a section', () => {
  assert.equal(section('```\n## Install\n```\n', 'Install'), null)
})

test('CHANGELOG.md starts "# Changelog"', () => {
  assert.deepEqual(changelogProblems('# Changelog\n'), [])
  assert.equal(changelogProblems('# demo\n').length, 1)
})

test('a crate with publish = false keeps only the code-health subset', () => {
  const manifest = parseToml(`
[package]
name = "demo"
edition.workspace = true
rust-version.workspace = true
description = "wasm wrapper"
license.workspace = true
repository.workspace = true
publish = false

[lints]
workspace = true
`)
  assert.equal(isUnpublished(manifest), true)
  const entries = {
    files: ['Cargo.toml', 'README.md', 'LICENSE-MIT', 'LICENSE-APACHE'],
    dirs: ['src'],
  }
  assert.deepEqual(
    crateProblems({ dirName: 'demo', manifest, entries, readme: null, changelog: null }),
    [],
  )
  // It still needs the workspace fields, the licence files and src/.
  manifest.package.edition = '2021'
  const bad = crateProblems({
    dirName: 'demo',
    manifest,
    entries: { files: [], dirs: [] },
    readme: null,
    changelog: null,
  })
  assert.equal(bad.length, 4)
})

test('a multi-line string parses, and text that is not TOML throws', () => {
  assert.equal(
    parseToml('[package]\nname = "demo"\ndescription = """\nA long\n"""\n').package.description,
    'A long\n',
  )
  assert.throws(() => parseToml('[package\nname = "demo"\n'))
})

test('triple quotes inside a one-line string are ordinary text', () => {
  assert.equal(parseToml(`description = "it'''s"\n`).description, "it'''s")
  assert.equal(parseToml(`a = 'say """'\n`).a, 'say """')
})

test('checkWorkspace reports a manifest that is not TOML as a problem for its crate', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-shape-rs-'))
  try {
    const rust = join(root, 'packages', 'rust')
    mkdirSync(join(rust, 'demo'), { recursive: true })
    writeFileSync(join(rust, 'Cargo.toml'), '[workspace]\nmembers = ["demo"]\n')
    writeFileSync(join(rust, 'demo', 'Cargo.toml'), '[package\nname = "demo"\n')
    const [result] = checkWorkspace(root) as [{ member: string; problems: string[] }]
    assert.equal(result.member, 'demo')
    assert.equal(result.problems.length, 1)
    assert.match(result.problems[0]!, /^cannot parse packages\/rust\/demo\/Cargo\.toml: /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('every crate in this repository is in the shape', () => {
  const failing = checkWorkspace(join(import.meta.dirname, '../../../..')).filter(
    (r) => r.problems.length > 0,
  )
  assert.deepEqual(failing, [])
})

test('licence words come from the SPDX expression, and the settings move the workspace', () => {
  assert.deepEqual(shapeRs.licenceWords('MIT OR Apache-2.0'), ['MIT', 'Apache'])
  assert.deepEqual(shapeRs.licenceWords('(MIT AND BSD-3-Clause)'), ['MIT', 'BSD'])
  assert.deepEqual(
    readmeProblems('demo', '# demo\n\n## Install\n\ncargo add demo\n\n## License\n\nMIT\n', 'MIT'),
    [],
  )
  const root = mkdtempSync(join(tmpdir(), 'package-shape-rs-'))
  try {
    mkdirSync(join(root, 'crates'), { recursive: true })
    writeFileSync(join(root, 'crates', 'Cargo.toml'), '[workspace]\nmembers = []\n')
    const settings = { license: 'MIT', licenseFiles: ['LICENSE'], rustWorkspace: 'crates' }
    assert.deepEqual(checkWorkspace(root, settings), [
      { member: 'crates/Cargo.toml', problems: ['the workspace lists no members'] },
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('README.md must add this crate, not one whose name starts the same', () => {
  const at = (line: string) => readmeProblems('demo', GOOD_README.replace('cargo add demo', line))
  assert.match(at('cargo add demo-core').join(), /does not show `cargo add demo`/)
  assert.deepEqual(at('cargo add demo@0.1 --features x'), [])
  assert.deepEqual(readmeProblems('demo', GOOD_README.replaceAll('\n', '\r\n')), [])
  assert.deepEqual(changelogProblems('# Changelog\r\n'), [])
})

test('a publish list without crates-io keeps a crate off crates.io, like publish = false', () => {
  const at = (publish: unknown) => isUnpublished({ package: { publish } })
  assert.equal(at([]), true)
  assert.equal(at(['other']), true)
  assert.equal(at(['other', 'crates-io']), false)
  assert.equal(at(true), false)
  assert.equal(at(undefined), false)
})

test('checkWorkspace reads nested members and globs, and names a crate by its own folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-shape-rs-'))
  try {
    const rust = join(root, 'packages', 'rust')
    const crate = (dir: string) => {
      mkdirSync(join(rust, dir, 'src'), { recursive: true })
      for (const f of ['LICENSE-MIT', 'LICENSE-APACHE']) writeFileSync(join(rust, dir, f), '')
      const keys = ['edition', 'rust-version', 'license', 'repository']
      writeFileSync(
        join(rust, dir, 'Cargo.toml'),
        `[package]\nname = "${dir.split('/').at(-1)}"\ndescription = "d"\npublish = false\n${keys
          .map((k) => `${k}.workspace = true\n`)
          .join('')}[lints]\nworkspace = true\n`,
      )
    }
    for (const dir of ['tools/gen', 'libs/a', 'libs/b', 'libs/old']) crate(dir)
    mkdirSync(join(rust, 'libs', 'no-crate'))
    writeFileSync(
      join(rust, 'Cargo.toml'),
      '[workspace]\nmembers = ["tools/gen", "libs/*", "libs/a/", "none/*"]\nexclude = ["./libs/old/"]\n',
    )
    assert.deepEqual(checkWorkspace(root), [
      { member: 'tools/gen', problems: [] },
      { member: 'libs/a', problems: [] },
      { member: 'libs/b', problems: [] },
      { member: 'none/*', problems: ['Cargo.toml is missing'] },
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
