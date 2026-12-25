// Which crates a Cargo.lock or workspace Cargo.toml change touches.
import { strict as assert } from 'node:assert'

import { test } from 'vitest'

import { changedLockedCrates, changedWorkspaceDependencies } from '@osdlc/package-checks'

const SOURCE = 'registry+https://github.com/rust-lang/crates.io-index'
const pkg = (
  name: string,
  version: string,
  deps: string[] = [],
  checksum = `sum-${name}-${version}`,
) =>
  `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "${SOURCE}"\nchecksum = "${checksum}"\n${deps.length > 0 ? `dependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n` : ''}`
const member = (name: string, deps: string[]) =>
  `[[package]]\nname = "${name}"\nversion = "0.1.0"\ndependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n`
const lock = (...packages: string[]) => `version = 4\n\n${packages.join('\n')}`

// `app` depends on `lib`; `lib` on `serde`, which needs `itoa`; `solo` on `rand`.
// Two versions of `rand` are locked, so a line names the one it means.
const BASE = [
  member('app', ['lib']),
  member('lib', ['serde']),
  member('solo', ['rand 0.9.0']),
  pkg('serde', '1.0.0', ['itoa']),
  pkg('itoa', '1.0.0'),
  pkg('rand', '0.8.0'),
  pkg('rand', '0.9.0'),
]
const MEMBERS = ['app', 'lib', 'solo']
const withPackage = (at: number, text: string) => lock(...BASE.map((p, i) => (i === at ? text : p)))

test('the same Cargo.lock touches no crate', () => {
  assert.deepEqual(changedLockedCrates(lock(...BASE), lock(...BASE), MEMBERS), [])
})

test('a changed package touches each crate that reaches it', () => {
  const itoa = withPackage(4, pkg('itoa', '1.0.0', [], 'another-sum'))
  assert.deepEqual(changedLockedCrates(lock(...BASE), itoa, MEMBERS), ['app', 'lib'])
  const rand = withPackage(6, pkg('rand', '0.9.0', [], 'another-sum'))
  assert.deepEqual(changedLockedCrates(lock(...BASE), rand, MEMBERS), ['solo'])
  // The other `rand` is locked for no crate here.
  const unused = withPackage(5, pkg('rand', '0.8.0', [], 'another-sum'))
  assert.deepEqual(changedLockedCrates(lock(...BASE), unused, MEMBERS), [])
})

test('a crate with a new dependency, or a new crate, is touched', () => {
  const head = lock(...BASE.map((p, i) => (i === 2 ? member('solo', ['rand 0.9.0', 'itoa']) : p)))
  assert.deepEqual(changedLockedCrates(lock(...BASE), head, MEMBERS), ['solo'])
  const added = lock(...BASE, member('fresh', ['itoa']))
  assert.deepEqual(changedLockedCrates(lock(...BASE), added, [...MEMBERS, 'fresh']), ['fresh'])
  // A member the lockfile does not have.
  assert.deepEqual(changedLockedCrates(lock(...BASE), lock(...BASE), ['ghost']), ['ghost'])
})

test('a line that names no one package touches its crate', () => {
  const head = lock(...BASE.map((p, i) => (i === 2 ? member('solo', ['rand']) : p)))
  assert.deepEqual(changedLockedCrates(head, head, MEMBERS), ['solo'])
})

test('a Cargo.lock that cannot be compared gives null', () => {
  assert.equal(
    changedLockedCrates(
      lock(...BASE),
      lock(...BASE).replace('version = 4', 'version = 3'),
      MEMBERS,
    ),
    null,
  )
  assert.equal(changedLockedCrates(lock(...BASE), 'not = [toml', MEMBERS), null)
  assert.equal(changedLockedCrates('version = 4\n', lock(...BASE), MEMBERS), null)
})

const MANIFEST = `[workspace]
resolver = "3"
members = ["app", "lib"]

[workspace.package]
edition = "2024"

[workspace.dependencies]
serde = "1"
lib = { path = "lib", version = "0.1.0" }
`

test('a workspace Cargo.toml change gives the dependency keys that differ', () => {
  assert.deepEqual(changedWorkspaceDependencies(MANIFEST, MANIFEST), [])
  assert.deepEqual(changedWorkspaceDependencies(MANIFEST, `# a comment\n${MANIFEST}`), [])
  assert.deepEqual(
    changedWorkspaceDependencies(MANIFEST, MANIFEST.replace('serde = "1"', 'serde = "1.0.200"')),
    ['serde'],
  )
  assert.deepEqual(changedWorkspaceDependencies(MANIFEST, `${MANIFEST}rand = "0.9"\n`), ['rand'])
  assert.deepEqual(changedWorkspaceDependencies(`${MANIFEST}rand = "0.9"\n`, MANIFEST), ['rand'])
  assert.deepEqual(
    changedWorkspaceDependencies(
      MANIFEST,
      MANIFEST.replace('version = "0.1.0"', 'version = "0.2.0"'),
    ),
    ['lib'],
  )
})

test('a new member alone changes no dependency', () => {
  assert.deepEqual(
    changedWorkspaceDependencies(MANIFEST, MANIFEST.replace('"lib"]', '"lib", "new"]')),
    [],
  )
})

test('any other workspace Cargo.toml change gives null', () => {
  assert.equal(changedWorkspaceDependencies(MANIFEST, MANIFEST.replace('"app", ', '')), null)
  assert.equal(changedWorkspaceDependencies(MANIFEST, MANIFEST.replace('2024', '2021')), null)
  assert.equal(changedWorkspaceDependencies(MANIFEST, MANIFEST.replace('"3"', '"2"')), null)
  assert.equal(
    changedWorkspaceDependencies(MANIFEST, `${MANIFEST}\n[profile.release]\nlto = true\n`),
    null,
  )
  assert.equal(
    changedWorkspaceDependencies(
      MANIFEST,
      `${MANIFEST}\n[workspace.lints.rust]\nunsafe_code = "forbid"\n`,
    ),
    null,
  )
  assert.equal(changedWorkspaceDependencies(MANIFEST, 'not = [toml'), null)
})
