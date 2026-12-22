/**
 * Runs `scripts/check-release.ts` as a program, in a copy of the folders it reads and against a
 * fake `npm` that serves versions from a folder, so no test reaches the registry.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

const NAME = '@osdlc/harness-knowledge'
const SCRIPT = join(import.meta.dirname, '../scripts/check-release.ts')

/**
 * `npm view <name> versions --json` and `npm pack <name>@<version>`, as far as the script uses
 * them. A package nobody published is an E404, on stdout as JSON.
 */
const FAKE_NPM = `#!/bin/sh
case "$1" in
view)
  if [ -n "$FAKE_NPM_BROKEN" ]; then echo '{"error":{"code":"E500","summary":"not an E404"}}'; exit 1; fi
  if [ ! -d "$FAKE_REGISTRY" ]; then
    echo '{"error":{"code":"E404"}}'
    exit 1
  fi
  sep='['
  for dir in "$FAKE_REGISTRY"/*; do printf '%s"%s"' "$sep" "$(basename "$dir")"; sep=','; done
  echo ']' ;;
pack)
  tar -czf package.tgz -C "$FAKE_REGISTRY/\${2##*@}" package || exit 1
  echo package.tgz ;;
esac
`

/** A compiled data file with one value, as the script reads it. */
const compiled = (commit: string, value: string): string =>
  JSON.stringify({
    corpus: { repo: 'o/r', path: 'corpus', commit },
    values: [{ value, basis: `https://github.com/o/r/blob/${commit}/corpus/statements/A.md` }],
  })

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hk-check-release-'))
  write('bin/npm', FAKE_NPM)
  chmodSync(join(root, 'bin/npm'), 0o755)
  write('.changeset/README.md', `---\n"${NAME}": patch\n---\n`)
  mkdirSync(join(root, 'packages/ts/hk/scripts'), { recursive: true })
  copyFileSync(SCRIPT, join(root, 'packages/ts/hk/scripts/check-release.ts'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

/** Puts `version` on the fake registry. */
function publish(version: string, value: string): void {
  write(`registry/${version}/package/data/harness-knowledge.json`, compiled('published', value))
  write(`registry/${version}/package/data/harness-knowledge.schema.json`, '{}\n')
}

/** Runs the check for a checkout whose package.json has `version` and whose data has `value`. */
function check(
  version: string,
  value: string,
  env: Record<string, string> = {},
): { status: number | null; text: string } {
  write('packages/ts/hk/package.json', JSON.stringify({ name: NAME, version, type: 'module' }))
  write('packages/ts/hk/data/harness-knowledge.json', compiled('here', value))
  write('packages/ts/hk/data/harness-knowledge.schema.json', '{}\n')
  const r = spawnSync(process.execPath, [join(root, 'packages/ts/hk/scripts/check-release.ts')], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
      FAKE_REGISTRY: join(root, 'registry'),
      ...env,
    },
  })
  return { status: r.status, text: r.stdout + r.stderr }
}

const changeset = (bump: string): void =>
  write('.changeset/some-change.md', `---\n"${NAME}": ${bump}\n---\n\nThe data changed.\n`)

const PENDING = { status: 0, text: expect.stringContaining('a release is pending') }
const SAME = { status: 0, text: expect.stringContaining('the data is what') }
const RELEASED = { status: 0, text: expect.stringContaining('a changeset releases the package') }
const UNRELEASED = { status: 1, text: expect.stringContaining('no changeset releases') }

test('passes when the data is what the published version ships', () => {
  publish('0.4.1', 'a')
  expect(check('0.4.1', 'a')).toMatchObject(SAME)
})

test('changed data needs a changeset that releases the package', () => {
  publish('0.4.1', 'a')
  expect(check('0.4.1', 'b')).toMatchObject(UNRELEASED)
  changeset('patch')
  expect(check('0.4.1', 'b')).toMatchObject(RELEASED)
})

test('a changeset that bumps nothing does not count', () => {
  publish('0.4.1', 'a')
  changeset('none')
  expect(check('0.4.1', 'b')).toMatchObject(UNRELEASED)
})

test('passes when the version is not on npm yet, whether or not the package is', () => {
  expect(check('0.4.2', 'b')).toMatchObject(PENDING)
  publish('0.4.1', 'a')
  expect(check('0.4.2', 'b')).toMatchObject(PENDING)
})

test('a checkout behind npm is compared with its own version, not passed', () => {
  publish('0.4.0', 'a')
  publish('0.4.1', 'newer')
  expect(check('0.4.0', 'a')).toMatchObject(SAME)
  expect(check('0.4.0', 'b')).toMatchObject(UNRELEASED)
})

test('a registry failure fails the check', () => {
  publish('0.4.1', 'a')
  expect(check('0.4.1', 'a', { FAKE_NPM_BROKEN: '1' })).toMatchObject({
    status: 1,
    text: expect.stringContaining('npm view'),
  })
})
