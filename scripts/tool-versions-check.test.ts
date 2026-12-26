import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { readFiles, toolVersionProblems, type Files } from './tool-versions-check.ts'

const MISE = `[tools]
node = "24"
pnpm = "10.1.0"
rust = { version = "1.98.0", components = "rustfmt,clippy" }
release-plz = "0.3.172"
`
const LOCK = `[[tools.node]]
version = "24.24.0"
[[tools.pnpm]]
version = "10.1.0"
[[tools.rust]]
version = "1.98.0"
[[tools.release-plz]]
version = "0.3.172"
`
const good: Files = {
  'mise.toml': MISE,
  'mise.lock': LOCK,
  'packages/rust/rust-toolchain.toml':
    '[toolchain]\nchannel = "1.98.0"\ncomponents = ["clippy", "rustfmt"]\n',
  'package.json': '{"packageManager":"pnpm@10.1.0"}',
  'site/package.json': '{"packageManager":"pnpm@10.1.0+sha512.abc"}',
  '.github/workflows/release-plz.yml': 'env:\n  RELEASE_PLZ_VERSION: 0.3.172\n',
  '.github/workflows/ts-packages-ci.yml':
    "      main-node:\n        type: string\n        default: '24'\n      other:\n        default: '1'\n",
}
const problems = (change: Files): string => toolVersionProblems({ ...good, ...change }).join('\n')

test('this repository agrees with itself', () => {
  assert.deepEqual(toolVersionProblems(readFiles(join(import.meta.dirname, '..'))), [])
})

test('versions that agree are no problem', () => assert.equal(problems({}), ''))

test('each file that repeats a version is compared', () => {
  const toolchain = good['packages/rust/rust-toolchain.toml']!
  assert.match(
    problems({ 'packages/rust/rust-toolchain.toml': toolchain.replace('1.98', '1.99') }),
    /rust 1\.98\.0, .* has 1\.99\.0/,
  )
  assert.match(
    problems({ 'packages/rust/rust-toolchain.toml': toolchain.replace('"clippy", ', '') }),
    /components clippy, rustfmt, .* has rustfmt/,
  )
  assert.match(problems({ 'package.json': '{"packageManager":"pnpm@10.2.0"}' }), /pnpm@10\.2\.0/)
  assert.match(problems({ 'site/package.json': '{}' }), /site\/package\.json is undefined/)
  assert.match(
    problems({ '.github/workflows/release-plz.yml': 'env:\n  RELEASE_PLZ_VERSION: 0.4.0\n' }),
    /RELEASE_PLZ_VERSION in .* is 0\.4\.0/,
  )
  assert.match(
    problems({ '.github/workflows/release-plz.yml': 'env: {}\n' }),
    /RELEASE_PLZ_VERSION in .* is undefined/,
  )
  const ci = '.github/workflows/ts-packages-ci.yml'
  assert.match(problems({ [ci]: good[ci]!.replace('24', '26') }), /main-node in .* to 26/)
  // The next input's default is not main-node's.
  assert.match(
    problems({ [ci]: good[ci]!.replace(/.*'24'\n/, '') }),
    /main-node in .* to undefined/,
  )
})

test('the lockfile holds each tool, at a version mise.toml allows, and no other', () => {
  assert.match(problems({ 'mise.lock': LOCK.replace('24.24.0', '26.1.0') }), /node 26\.1\.0/)
  // 2 is not 24, though the text starts the same.
  assert.match(problems({ 'mise.toml': MISE.replace('"24"', '"2"') }), /node 24\.24\.0/)
  assert.match(problems({ 'mise.toml': `${MISE}jq = "1"\n` }), /jq \(nothing\)/)
  assert.match(problems({ 'mise.lock': `${LOCK}[[tools.jq]]\nversion = "1.8"\n` }), /has jq, which/)
})

test('a workflow does not type a version', () => {
  const at = (path: string, line: string) => problems({ [path]: `steps:\n  ${line}\n` })
  const ci = '.github/workflows/ci.yml'
  assert.match(at(ci, "node-version: '24'"), /ci\.yml:2 types a node version/)
  assert.match(at(ci, 'bun-version: 1.4.4'), /types a bun version/)
  assert.match(at(ci, '- uses: taiki-e/install-action@abc # v2'), /installs a tool by hand/)
  assert.equal(at(ci, 'node-version: ${{ matrix.node }}'), '')
})

test('a workflow that may type Node types the one in mise.toml', () => {
  const path = '.github/workflows/ts-packages-release.yml'
  assert.equal(problems({ [path]: "node-version: '24'\n" }), '')
  assert.match(problems({ [path]: "node-version: '22'\n" }), /has Node 22, mise\.toml has 24/)
  assert.match(problems({ [path]: 'bun-version: 1.4.4\n' }), /types a bun version/)
})

test('a missing file and a missing tool are named', () => {
  const { 'mise.lock': _, ...rest } = good
  assert.match(toolVersionProblems(rest).join('\n'), /mise\.lock is missing/)
  assert.match(problems({ 'mise.toml': MISE.replace(/^pnpm.*\n/m, '') }), /mise\.toml has no pnpm/)
})
