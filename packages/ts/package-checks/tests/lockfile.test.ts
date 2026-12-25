// Which workspace folders a pnpm lockfile change touches, over made-up lockfiles.
import { strict as assert } from 'node:assert'

import { test } from 'vitest'

import { changedImporters } from '@osdlc/package-checks'

// `app` installs `left`, which installs `pad`; `lib` installs `right`; the
// root installs `tool`. `app` links to `lib`.
const BASE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

catalogs:
  default:
    left:
      specifier: ^1.0.0
      version: 1.0.0

importers:

  .:
    devDependencies:
      tool:
        specifier: ^1.0.0
        version: 1.0.0

  packages/ts/app:
    dependencies:
      '@x/lib':
        specifier: workspace:^
        version: link:../lib
      left:
        specifier: 'catalog:'
        version: 1.0.0(peer@1.0.0)

  packages/ts/lib:
    devDependencies:
      right:
        specifier: ^1.0.0
        version: 1.0.0

packages:

  left@1.0.0:
    resolution: {integrity: sha512-left}

  pad@1.0.0:
    resolution: {integrity: sha512-pad}

  peer@1.0.0:
    resolution: {integrity: sha512-peer}

  right@1.0.0:
    resolution: {integrity: sha512-right}

  tool@1.0.0:
    resolution: {integrity: sha512-tool}

snapshots:

  left@1.0.0(peer@1.0.0):
    dependencies:
      pad: 1.0.0
      peer: 1.0.0

  pad@1.0.0: {}

  peer@1.0.0: {}

  right@1.0.0: {}

  tool@1.0.0: {}
`

const edit = (...pairs: [string, string][]) =>
  pairs.reduce((text, [from, to]) => {
    assert.ok(text.includes(from), from)
    return text.replaceAll(from, to)
  }, BASE)

test('the same lockfile touches no folder', () => {
  assert.deepEqual(changedImporters(BASE, BASE), [])
  // Key order and the catalogs do not count.
  assert.deepEqual(
    changedImporters(
      BASE,
      edit([
        '      specifier: ^1.0.0\n      version: 1.0.0\n\nimporters',
        '      specifier: ^1\n      version: 1.0.0\n\nimporters',
      ]),
    ),
    [],
  )
})

test('a new version of a direct dependency touches the folder that has it', () => {
  const head = edit(
    ['right@1.0.0', 'right@1.0.1'],
    ['        version: 1.0.0\n\npackages', '        version: 1.0.1\n\npackages'],
  )
  assert.deepEqual(changedImporters(BASE, head), ['packages/ts/lib'])
})

test('a change deep in the tree touches each folder that reaches it', () => {
  // `pad` moves, and only `left`'s snapshot names it.
  const head = edit(['pad@1.0.0', 'pad@1.0.1'], ['      pad: 1.0.0', '      pad: 1.0.1'])
  assert.deepEqual(changedImporters(BASE, head), ['packages/ts/app'])
  // Same version, other bytes.
  assert.deepEqual(changedImporters(BASE, edit(['sha512-pad', 'sha512-other'])), [
    'packages/ts/app',
  ])
  assert.deepEqual(changedImporters(BASE, edit(['sha512-tool', 'sha512-other'])), ['.'])
})

test('a workspace link is not followed', () => {
  // `app` links to `lib`, whose dependency changed: `pick` adds the dependents.
  assert.deepEqual(changedImporters(BASE, edit(['sha512-right', 'sha512-other'])), [
    'packages/ts/lib',
  ])
})

test('a folder only one side lists is touched', () => {
  const added = `${BASE.replace('\npackages:\n', '\n  packages/ts/new: {}\n\npackages:\n')}`
  assert.deepEqual(changedImporters(BASE, added), ['packages/ts/new'])
  assert.deepEqual(changedImporters(added, BASE), ['packages/ts/new'])
})

test('a specifier change alone touches the folder', () => {
  const head = edit([
    '        specifier: ^1.0.0\n        version: 1.0.0\n\npackages',
    '        specifier: ^1.0.1\n        version: 1.0.0\n\npackages',
  ])
  assert.deepEqual(changedImporters(BASE, head), ['packages/ts/lib'])
})

test('a lockfile that is not whole gives null, on either side', () => {
  const broken = [
    // A snapshot a folder's own entry names, and one deeper in the tree.
    edit(['  right@1.0.0: {}\n', '']),
    edit(['  pad@1.0.0: {}\n', '']),
    // A snapshot with no package, and one nothing reaches.
    edit(['  pad@1.0.0:\n    resolution: {integrity: sha512-pad}\n', '']),
    `${edit(['packages:\n', 'packages:\n\n  stray@1.0.0:\n    resolution: {integrity: sha512-stray}\n'])}\n  stray@1.0.0: {}\n`,
    // A link to a folder the lockfile does not list.
    edit(['link:../lib', 'link:../gone']),
  ]
  for (const text of broken) {
    assert.equal(changedImporters(BASE, text), null)
    assert.equal(changedImporters(text, BASE), null)
    assert.equal(changedImporters(text, text), null)
  }
})

test('an aliased dependency is followed by its real name', () => {
  const alias = (integrity: string) =>
    edit(
      [
        '      right:\n        specifier: ^1.0.0\n        version: 1.0.0',
        '      right-cjs:\n        specifier: npm:right@^1.0.0\n        version: right@1.0.0',
      ],
      ['sha512-right', integrity],
    )
  assert.deepEqual(changedImporters(alias('sha512-right'), alias('sha512-right')), [])
  assert.deepEqual(changedImporters(alias('sha512-right'), alias('sha512-other')), [
    'packages/ts/lib',
  ])
})

test('what cannot be compared folder by folder gives null', () => {
  assert.equal(
    changedImporters(BASE, edit(['autoInstallPeers: true', 'autoInstallPeers: false'])),
    null,
  )
  assert.equal(changedImporters(BASE, `${BASE}\noverrides:\n  pad: 1.0.1\n`), null)
  assert.equal(
    changedImporters(BASE, edit(["lockfileVersion: '9.0'", "lockfileVersion: '6.0'"])),
    null,
  )
  assert.equal(changedImporters(BASE, 'importers: [not, a, lockfile'), null)
  assert.equal(changedImporters('', BASE), null)
  // A lockfile of one package has no importers.
  assert.equal(changedImporters(BASE, "lockfileVersion: '9.0'\n"), null)
})
