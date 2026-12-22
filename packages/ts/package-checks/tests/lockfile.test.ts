// Which packages a pnpm-lock.yaml change reaches, over a made-up workspace.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, test, vi } from 'vitest'

import { changedImporters, main, OSDLC, pick, type Manifest } from '@osdlc/package-checks'

// `app` depends on `lib`. `lib` and `other` share `yaml`, `lib` alone has
// `left-pad`, and `app` alone reaches `deep`, through `wrap`. `peer` is `other`'s,
// under an alias and with the peer it resolved. The root has the tools, and
// `docs` is a project outside packages/ts/.
const LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

catalogs:
  default:
    yaml:
      specifier: ^2.9.0
      version: 2.9.1

importers:

  .:
    devDependencies:
      '@x/tool':
        specifier: workspace:^
        version: link:packages/ts/tool

  docs:
    dependencies:
      left-pad:
        specifier: ^1.0.0
        version: 1.0.0

  packages/ts/app:
    dependencies:
      '@x/lib':
        specifier: workspace:^
        version: link:../lib
      wrap:
        specifier: ^3.0.0
        version: 3.0.0

  packages/ts/lib:
    dependencies:
      left-pad:
        specifier: ^1.0.0
        version: 1.0.0
      yaml:
        specifier: 'catalog:'
        version: 2.9.1

  packages/ts/other:
    dependencies:
      renamed:
        specifier: npm:peer@^4.0.0
        version: peer@4.0.0(yaml@2.9.1)
      yaml:
        specifier: 'catalog:'
        version: 2.9.1

  packages/ts/tool:
    dependencies:
      lint:
        specifier: ^5.0.0
        version: 5.0.0

packages:

  deep@6.0.0:
    resolution: {integrity: sha512-deep600}

  left-pad@1.0.0:
    resolution: {integrity: sha512-pad100}

  lint@5.0.0:
    resolution: {integrity: sha512-lint500}

  peer@4.0.0:
    resolution: {integrity: sha512-peer400}

  wrap@3.0.0:
    resolution: {integrity: sha512-wrap300}

  yaml@2.9.1:
    resolution: {integrity: sha512-yaml291}

snapshots:

  deep@6.0.0: {}

  left-pad@1.0.0: {}

  lint@5.0.0: {}

  peer@4.0.0(yaml@2.9.1):
    dependencies:
      yaml: 2.9.1

  wrap@3.0.0:
    dependencies:
      deep: 6.0.0

  yaml@2.9.1: {}
`

const manifests = new Map<string, Manifest>([
  ['packages/ts/app', { name: '@x/app', dependencies: { '@x/lib': 'workspace:^' } }],
  ['packages/ts/lib', { name: '@x/lib' }],
  ['packages/ts/other', { name: '@x/other' }],
  ['packages/ts/tool', { name: '@x/tool' }],
])
const ALL = [...manifests.keys()]

/** `LOCK` with each `from` replaced everywhere; every one must be there. */
function edit(...changes: [from: string, to: string][]): string {
  let out = LOCK
  for (const [from, to] of changes) {
    assert.ok(out.includes(from), from)
    out = out.replaceAll(from, to)
  }
  return out
}

/** The packages a pull request that changes only the lockfile checks. */
const picked = (head: string) =>
  pick({
    event: 'pull_request',
    files: ['pnpm-lock.yaml'],
    importers: changedImporters(LOCK, head),
    manifests,
  })

test('a bump of one package’s dependency picks it and its dependents', () => {
  // Written out, so `docs` keeps the old version and both are in the file.
  const head = LOCK.replace(
    /(packages\/ts\/lib:\n {4}dependencies:\n {6}left-pad:\n {8}specifier: \^1\.0\.0\n {8}version: )1\.0\.0/,
    '$11.0.1',
  )
    .replace(
      '  lint@5.0.0:\n    resolution',
      '  left-pad@1.0.1:\n    resolution: {integrity: sha512-pad101}\n\n  lint@5.0.0:\n    resolution',
    )
    .replace('  lint@5.0.0: {}', '  left-pad@1.0.1: {}\n\n  lint@5.0.0: {}')
  assert.deepEqual(changedImporters(LOCK, head), ['packages/ts/app', 'packages/ts/lib'])
  assert.deepEqual(picked(head), ['packages/ts/app', 'packages/ts/lib'])
})

test('a bump of a shared dependency picks every package that has it, and no other', () => {
  const head = edit(['2.9.1', '2.9.2'], ['yaml291', 'yaml292'])
  assert.deepEqual(picked(head), ['packages/ts/app', 'packages/ts/lib', 'packages/ts/other'])
})

test('a bump deep in the tree picks the package that reaches it', () => {
  const head = edit(['deep: 6.0.0', 'deep: 6.0.1'], ['deep@6.0.0', 'deep@6.0.1'])
  assert.deepEqual(picked(head), ['packages/ts/app'])
})

test('the same version with another tarball counts as a change', () => {
  assert.deepEqual(picked(edit(['sha512-deep600', 'sha512-other'])), ['packages/ts/app'])
  // Through an alias and a resolved peer.
  assert.deepEqual(picked(edit(['sha512-peer400', 'sha512-other'])), ['packages/ts/other'])
})

test('a wider catalog range counts for the packages that use the catalog entry', () => {
  assert.deepEqual(picked(edit(['specifier: ^2.9.0', 'specifier: ^2.9.1'])), [
    'packages/ts/app',
    'packages/ts/lib',
    'packages/ts/other',
  ])
})

test('a new project is picked, and one outside the packages folder is not', () => {
  const base = LOCK.replace(/ {2}packages\/ts\/other:\n(?: {4}.*\n)+\n/, '')
  assert.ok(!base.includes('packages/ts/other'))
  const importers = changedImporters(base, LOCK)
  assert.deepEqual(importers, ['packages/ts/other'])

  const docs = LOCK.replace(
    /(docs:\n {4}dependencies:\n {6}left-pad:\n {8}specifier: )\S+/,
    '$1~1.0.0',
  )
  assert.deepEqual(changedImporters(LOCK, docs), ['docs'])
  assert.deepEqual(picked(docs), [])
})

test('a project missing from the new lockfile counts as changed', () => {
  // Other projects still use what each one had, so no entry is left over.
  const docs = LOCK.replace(/ {2}docs:\n(?: {4}.*\n)+\n/, '')
  assert.deepEqual(changedImporters(LOCK, docs), ['docs'])

  const twice = LOCK.replace(
    '  packages/ts/tool:\n',
    "  packages/ts/twin:\n    dependencies:\n      yaml:\n        specifier: 'catalog:'\n        version: 2.9.1\n\n  packages/ts/tool:\n",
  )
  assert.deepEqual(changedImporters(twice, LOCK), ['packages/ts/twin'])
})

test('a change the root project reaches picks every package', () => {
  const head = edit(['5.0.0', '5.0.1'], ['lint500', 'lint501'])
  assert.deepEqual(changedImporters(LOCK, head), ['.', 'packages/ts/tool'])
  assert.deepEqual(picked(head), ALL)
})

test('an unchanged lockfile changes nothing', () => {
  assert.deepEqual(changedImporters(LOCK, LOCK), [])
})

test('a lockfile that cannot be accounted for throws', () => {
  const bad: [string, RegExp][] = [
    ['', /not a mapping/],
    ['<<<<<<< HEAD\n' + LOCK, /./],
    [LOCK.slice(0, LOCK.indexOf('snapshots:')), /no snapshot for/],
    [LOCK.slice(0, LOCK.indexOf('  yaml@2.9.1: {}')), /no snapshot for yaml@2\.9\.1/],
    [edit(["lockfileVersion: '9.0'", "lockfileVersion: '10.0'"]), /lockfileVersion is not 9/],
    [edit(['autoInstallPeers: true', 'autoInstallPeers: false']), /whole workspace changed/],
    [
      edit(['importers:\n', 'overrides:\n  deep: 6.0.0\n\nimporters:\n']),
      /whole workspace changed/,
    ],
    [edit(['link:../lib', 'link:../gone']), /links packages\/ts\/gone/],
    [LOCK + '\n  stray@1.0.0: {}\n', /no package for stray@1\.0\.0/],
    [
      edit(['packages:\n\n', 'packages:\n\n  stray@1.0.0:\n    resolution: {}\n\n']) +
        '\n  stray@1.0.0: {}\n',
      /nothing refers to stray@1\.0\.0/,
    ],
  ]
  for (const [text, message] of bad) assert.throws(() => changedImporters(LOCK, text), message)
  assert.throws(() => changedImporters('not: a lockfile', LOCK), /lockfileVersion/)
})

test('known importers replace only the lockfile’s own match', () => {
  const at = (files: string[], shared: string[] = []) =>
    pick({
      event: 'pull_request',
      files,
      importers: ['packages/ts/other'],
      manifests,
      settings: { ...OSDLC, shared },
    })
  assert.deepEqual(at(['pnpm-lock.yaml']), ['packages/ts/other'])
  assert.deepEqual(at(['pnpm-lock.yaml', 'packages/ts/tool/a.ts']), [
    'packages/ts/other',
    'packages/ts/tool',
  ])
  assert.deepEqual(at(['pnpm-lock.yaml', 'package.json']), ALL)
  assert.deepEqual(at(['pnpm-lock.yaml', 'pnpm-workspace.yaml']), ALL)
  // A repository that lists the lockfile in `shared` keeps the full run.
  assert.deepEqual(at(['pnpm-lock.yaml'], ['^pnpm-lock\\.yaml$']), ALL)
  assert.deepEqual(
    pick({ event: 'push', files: null, importers: ['packages/ts/other'], manifests }),
    ALL,
  )
})

let out = ''
let root = ''
beforeEach(() => {
  out = ''
  root = mkdtempSync(join(tmpdir(), 'package-checks-lockfile-'))
  vi.stubEnv('EVENT', 'pull_request')
  vi.stubEnv('GITHUB_OUTPUT', '')
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

/** Commits `lockfile` (null for none) over the workspace at `root`. */
function commit(lockfile: string | null): void {
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, stdio: 'pipe' },
    )
  git('init', '-q')
  for (const [dir, manifest] of manifests) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(manifest))
  }
  if (lockfile !== null) writeFileSync(join(root, 'pnpm-lock.yaml'), lockfile)
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', 'c')
}

test('affected compares the lockfile at the two revisions', async () => {
  commit(LOCK)
  commit(edit(['deep: 6.0.0', 'deep: 6.0.1'], ['deep@6.0.0', 'deep@6.0.1']))
  assert.equal(await main(['affected'], root), 0)
  assert.match(out, /pnpm-lock\.yaml changes the dependencies of: packages\/ts\/app\n/)
  assert.match(out, /\npackages=\["packages\/ts\/app"\]\n/)
})

test('affected checks every package when either lockfile cannot be read', async () => {
  const all = `\npackages=${JSON.stringify(ALL)}\n`
  commit(LOCK)
  commit(LOCK.replace('snapshots:', '<<<<<<< HEAD\nsnapshots:'))
  assert.equal(await main(['affected'], root), 0)
  assert.match(out, /checking every package, pnpm-lock\.yaml cannot be compared: /)
  assert.ok(out.includes(all), out)

  // The base is unreadable now, and the head is good.
  out = ''
  commit(LOCK)
  assert.equal(await main(['affected'], root), 0)
  assert.match(out, /cannot be compared: /)
  assert.ok(out.includes(all), out)
})

test('affected checks every package when the base has no lockfile', async () => {
  commit(null)
  commit(LOCK)
  assert.equal(await main(['affected'], root), 0)
  assert.match(out, /cannot be compared: /)
  assert.ok(out.includes(`\npackages=${JSON.stringify(ALL)}\n`), out)
})
