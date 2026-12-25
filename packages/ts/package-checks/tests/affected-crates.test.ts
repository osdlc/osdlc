// The affected-crate pick, over a made-up workspace.
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test } from 'vitest'

import {
  crateOutputs,
  OSDLC,
  pickCrates,
  readCrates,
  type Crates,
  type Families,
  type Manifest,
} from '@osdlc/package-checks'

// `app` depends on `lib`, which depends on `base`. `solo` stands alone, and
// `gh` reads a folder of the TypeScript workspace in its tests.
const crate = (name: string, on: string[] = [], inherits: string[] = []) =>
  [
    `packages/rust/${name}`,
    { name, dependsOn: on.map((d) => `packages/rust/${d}`), inherits },
  ] as const
const crates: Crates = new Map([
  crate('app', ['lib'], ['serde']),
  crate('base', [], ['regex']),
  crate('gh'),
  crate('lib', ['base'], ['base']),
  // The folder is not the package name.
  ['packages/rust/solo-dir', { name: 'solo', dependsOn: [], inherits: ['serde'] }],
])
const ALL = ['app', 'base', 'gh', 'lib', 'solo']
const manifests = new Map<string, Manifest>([
  [
    'packages/ts/checks',
    {
      name: '@x/checks',
      dependencies: { '@x/run': 'workspace:^' },
      devDependencies: { '@x/config': 'workspace:^' },
    },
  ],
  ['packages/ts/run', { name: '@x/run' }],
  ['packages/ts/config', { name: '@x/config' }],
  ['packages/ts/other', { name: '@x/other' }],
])
const families: Families = new Map([
  [
    'dirs',
    { implementations: ['packages/ts/other', 'packages/rust/base'], readers: ['packages/rust/gh'] },
  ],
  ['ts-only', { implementations: ['packages/ts/other'], readers: [] }],
])
const settings = {
  ...OSDLC,
  rustShared: ['^\\.github/workflows/rust-ci\\.yml$'],
  rustTooling: ['checks'],
  rustReads: { 'packages/ts/other/fixtures/': ['gh'] },
}
type Extra = Partial<Parameters<typeof pickCrates>[0]>
const pr = (files: string[] | null, extra: Extra = {}) =>
  pickCrates({ event: 'pull_request', files, crates, manifests, families, settings, ...extra })
const picked = (files: string[] | null, extra: Extra = {}) => pr(files, extra).crates
const EVERY = { all: true, crates: ALL }
const NONE = { all: false, crates: [] }

test('a crate change picks that crate and the crates that depend on it', () => {
  assert.deepEqual(pr(['packages/rust/lib/src/lib.rs']), { all: false, crates: ['app', 'lib'] })
  assert.deepEqual(picked(['packages/rust/app/README.md']), ['app'])
  assert.deepEqual(picked(['packages/rust/base/Cargo.toml']), ['app', 'base', 'lib'])
  assert.deepEqual(picked(['packages/rust/solo-dir/src/lib.rs']), ['solo'])
})

test('a file outside every crate picks none', () => {
  assert.deepEqual(
    pr(['packages/ts/other/src/a.ts', 'docs/a.md', '.github/workflows/site.yml']),
    NONE,
  )
  assert.deepEqual(pr([]), NONE)
})

test('a workspace file in no crate picks every crate', () => {
  assert.deepEqual(pr(['packages/rust/rust-toolchain.toml']), EVERY)
  assert.deepEqual(pr(['packages/rust/not-a-member/src/lib.rs']), EVERY)
})

test('a picked set of every crate is every crate', () => {
  assert.deepEqual(
    pr(['packages/rust/base/a', 'packages/rust/gh/a', 'packages/rust/solo-dir/a']),
    EVERY,
  )
})

test('Cargo.lock picks the crates it changes, or every crate when not narrowed', () => {
  const file = 'packages/rust/Cargo.lock'
  assert.deepEqual(pr([file]), EVERY)
  assert.deepEqual(pr([file], { cargoLockCrates: [] }), NONE)
  assert.deepEqual(picked([file], { cargoLockCrates: ['base'] }), ['app', 'base', 'lib'])
  // A name that is no crate of the workspace picks nothing.
  assert.deepEqual(picked([file], { cargoLockCrates: ['gone', 'solo'] }), ['solo'])
  // Unread when the file did not change.
  assert.deepEqual(pr(['docs/a.md'], { cargoLockCrates: ['base'] }), NONE)
})

test('the workspace Cargo.toml picks the crates that take a changed dependency', () => {
  const file = 'packages/rust/Cargo.toml'
  assert.deepEqual(pr([file]), EVERY)
  assert.deepEqual(pr([file], { workspaceDependencies: [] }), NONE)
  assert.deepEqual(picked([file], { workspaceDependencies: ['serde'] }), ['app', 'solo'])
  assert.deepEqual(picked([file], { workspaceDependencies: ['regex'] }), ['app', 'base', 'lib'])
  assert.deepEqual(pr([file], { workspaceDependencies: ['unused'] }), NONE)
})

test('a family suite picks the crates that implement or read it', () => {
  assert.deepEqual(picked(['packages/conformance/dirs/suite.json']), ['app', 'base', 'gh', 'lib'])
  assert.deepEqual(pr(['packages/conformance/ts-only/suite.json']), NONE)
  // The TypeScript implementation alone does not: its suite changes when it matters.
  assert.deepEqual(pr(['packages/ts/other/src/a.ts']), NONE)
})

test('the registry, or a suite of no family, picks every crate', () => {
  assert.deepEqual(pr(['packages/conformance/families.json']), EVERY)
  assert.deepEqual(pr(['packages/conformance/config.json']), EVERY)
  assert.deepEqual(pr(['packages/conformance/unlisted/suite.json']), EVERY)
})

test('rustReads picks the crates that read a folder', () => {
  assert.deepEqual(picked(['packages/ts/other/fixtures/a.json']), ['gh'])
  assert.throws(
    () => pr([], { settings: { ...settings, rustReads: { 'x/': ['nope'] } } }),
    /rustReads: x\/ names an unknown crate nope/,
  )
})

test('rustShared and the tooling pick every crate', () => {
  assert.deepEqual(pr(['.github/workflows/rust-ci.yml']), EVERY)
  assert.deepEqual(pr(['packages/ts/checks/src/a.ts']), EVERY)
  // A run-time dependency of the tooling, but not a development one.
  assert.deepEqual(pr(['packages/ts/run/src/a.ts']), EVERY)
  assert.deepEqual(pr(['packages/ts/config/base.json']), NONE)
  assert.throws(
    () => pr([], { settings: { ...settings, rustTooling: ['nope'] } }),
    /rustTooling names an unknown package nope/,
  )
})

test('the lockfile picks every crate only when it changes the root or the tooling', () => {
  const at = (lockfileImporters: string[] | null) => pr(['pnpm-lock.yaml'], { lockfileImporters })
  assert.deepEqual(at(null), EVERY)
  assert.deepEqual(pr(['pnpm-lock.yaml']), EVERY)
  assert.deepEqual(at([]), NONE)
  assert.deepEqual(at(['packages/ts/other', 'packages/ts/config']), NONE)
  assert.deepEqual(at(['.']), EVERY)
  assert.deepEqual(at(['packages/ts/checks']), EVERY)
  assert.deepEqual(at(['packages/ts/run']), EVERY)
  // Unread when the lockfile did not change.
  assert.deepEqual(pr(['docs/a.md'], { lockfileImporters: ['.'] }), NONE)
})

test('no diff picks every crate', () => {
  assert.deepEqual(pr(null), EVERY)
  assert.deepEqual(pickCrates({ event: 'workflow_dispatch', files: null, crates }), EVERY)
})

test('any event but a pull request picks every crate or none', () => {
  for (const event of ['push', 'workflow_dispatch', undefined]) {
    const at = (files: string[]) =>
      pickCrates({ event, files, crates, manifests, families, settings })
    assert.deepEqual(at(['packages/rust/app/src/lib.rs']), EVERY)
    assert.deepEqual(at(['packages/conformance/dirs/suite.json']), EVERY)
    assert.deepEqual(at(['docs/a.md']), NONE)
  }
})

test('the settings move the folders', () => {
  const moved: Crates = new Map([['crates/app', { name: 'app', dependsOn: [], inherits: [] }]])
  const s = { ...OSDLC, rustWorkspace: 'crates', families: 'suites/families.json' }
  const at = (files: string[]) =>
    pickCrates({ event: 'pull_request', files, crates: moved, settings: s })
  assert.deepEqual(at(['crates/app/src/lib.rs']), { all: true, crates: ['app'] })
  assert.deepEqual(at(['packages/rust/app/src/lib.rs']), NONE)
  assert.deepEqual(at(['suites/families.json']), { all: true, crates: ['app'] })
})

test('the outputs are cargo flags', () => {
  assert.deepEqual(crateOutputs(EVERY), {
    any: 'true',
    all: 'true',
    crates: JSON.stringify(ALL),
    packages: '--workspace',
  })
  assert.deepEqual(crateOutputs({ all: false, crates: ['app', 'lib'] }), {
    any: 'true',
    all: 'false',
    crates: '["app","lib"]',
    packages: '-p app -p lib',
  })
  assert.deepEqual(crateOutputs(NONE), { any: 'false', all: 'false', crates: '[]', packages: '' })
})

test('readCrates reads each crate and the workspace crates it depends on', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-crates-'))
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  try {
    write(
      'crates/Cargo.toml',
      '[workspace]\nmembers = ["app", "libs/*"]\n\n[workspace.dependencies]\nbase = { path = "libs/base", version = "0.1.0" }\nserde = "1"\n',
    )
    write(
      'crates/app/Cargo.toml',
      [
        '[package]\nname = "the-app"',
        '[dependencies]\nbase = { workspace = true }\nserde = { workspace = true }\nregex = "1"',
        // Itself, for a feature in its tests.
        '[dev-dependencies]\nthe-app = { path = ".", features = ["testing"] }',
        '[target.\'cfg(unix)\'.dependencies]\nunix = { path = "../libs/unix" }',
        '[build-dependencies]\noutside = { path = "../../elsewhere" }\n',
      ].join('\n\n'),
    )
    write('crates/libs/base/Cargo.toml', '[package]\nname = "base"\n')
    write(
      'crates/libs/unix/Cargo.toml',
      '[package]\nname = "unix"\n\n[dependencies]\nbase.workspace = true\n',
    )
    write('crates/libs/README.md', 'not a crate\n')
    const settings = { ...OSDLC, rustWorkspace: 'crates' }
    assert.deepEqual(
      [...readCrates(root, settings)],
      [
        [
          'crates/app',
          {
            name: 'the-app',
            dependsOn: ['crates/libs/base', 'crates/libs/unix'],
            inherits: ['base', 'serde'],
          },
        ],
        ['crates/libs/base', { name: 'base', dependsOn: [], inherits: [] }],
        ['crates/libs/unix', { name: 'unix', dependsOn: ['crates/libs/base'], inherits: ['base'] }],
      ],
    )
    write('crates/Cargo.toml', '[workspace]\nmembers = ["a*"]\n')
    assert.throws(() => readCrates(root, settings), /cannot read the workspace member pattern a\*/)
    write('crates/Cargo.toml', '[workspace]\nmembers = ["gone"]\n')
    assert.throws(() => readCrates(root, settings))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
