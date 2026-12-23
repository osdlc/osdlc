import { strict as assert } from 'node:assert'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { test, vi } from 'vitest'

import { githubRepository, readTarget, stage, trustArgs } from '@osdlc/package-checks'

import { listsPublisher, prepareSteps, runSteps } from '../src/stage.ts'

test('the GitHub repository comes from any form of repository.url', () => {
  for (const url of [
    'git+https://github.com/osdlc/markdown.git',
    'https://github.com/osdlc/markdown',
    'git@github.com:osdlc/markdown.git',
    'ssh://git@github.com/osdlc/markdown.git',
    'git://github.com/osdlc/markdown.git',
    'github:osdlc/markdown',
    'osdlc/markdown',
    'https://github.com/osdlc/markdown/',
    'https://github.com/osdlc/markdown/tree/main/packages/x',
    'https://user@github.com/osdlc/markdown.git',
    'https://GitHub.com/osdlc/markdown',
    'git+ssh://git@github.com/osdlc/markdown.git#main',
    'github:osdlc/markdown#main',
    'osdlc/markdown#semver:^1',
    'osdlc/markdown.git',
  ]) {
    assert.equal(githubRepository(url), 'osdlc/markdown', url)
  }
  for (const url of [
    'https://gitlab.com/osdlc/markdown.git',
    'https://github.com@example.com/osdlc/markdown',
    'https://example.com/github.com/osdlc/markdown',
    'https://github.com/osdlc/markdown/issues',
    'https://github.com/osdlc',
  ]) {
    assert.equal(githubRepository(url), null, url)
  }
})

test('a target is public, in its scope, licensed, and on GitHub', () => {
  const dir = mkdtempSync(join(tmpdir(), 'package-checks-stage-'))
  const write = (pkg: object) => writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
  try {
    mkdirSync(dir, { recursive: true })
    const good = {
      name: '@osdlc/x',
      license: 'MIT',
      repository: { type: 'git', url: 'git+https://github.com/osdlc/markdown.git' },
    }
    write(good)
    assert.deepEqual(readTarget(dir), { dir, name: '@osdlc/x', repository: 'osdlc/markdown' })
    write({ ...good, name: '@acme/x' })
    assert.throws(() => readTarget(dir), /not in the @osdlc scope/)
    assert.equal(readTarget(dir, null).name, '@acme/x')
    write({ ...good, private: true })
    assert.throws(() => readTarget(dir), /private/)
    write({ ...good, repository: 'https://example.com/x.git' })
    assert.throws(() => readTarget(dir), /does not name a GitHub repository/)
    write({ ...good, license: undefined })
    assert.throws(() => readTarget(dir), /no license/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the trusted publisher names the package repository, the workflow and the environment', () => {
  const target = { dir: '.', name: '@osdlc/x', repository: 'osdlc/markdown' }
  assert.deepEqual(trustArgs(target, 'packages-publish.yml', undefined), [
    'trust',
    'github',
    '--file',
    'packages-publish.yml',
    '--repository',
    'osdlc/markdown',
    '--allow-publish',
  ])
  assert.deepEqual(trustArgs(target, 'p.yml', 'npm').slice(5, 8), [
    'osdlc/markdown',
    '--environment',
    'npm',
  ])
})

test('stage reads each package folder from the root, not the working directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-root-'))
  try {
    assert.throws(
      () => stage(['packages/ts/new-lib'], { root, dryRun: true }),
      (e: Error) => e.message === `${join(root, 'packages/ts/new-lib')}: no package.json`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('preparing a package installs only when node_modules is missing, then builds its workspace dependencies', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-prepare-'))
  try {
    const needed = (steps: ReturnType<typeof prepareSteps>) =>
      steps.filter((s) => s.needed).map((s) => [s.command, ...s.argv].join(' '))
    assert.deepEqual(needed(prepareSteps('@osdlc/x', root)), [
      'pnpm install',
      'pnpm --filter @osdlc/x... --fail-if-no-match run --if-present build',
    ])
    mkdirSync(join(root, 'node_modules'))
    assert.equal(needed(prepareSteps('@osdlc/x', root, join(root, 'new-lib'))).length, 2)
    assert.deepEqual(needed(prepareSteps('@osdlc/x', root)), [
      'pnpm --filter @osdlc/x... --fail-if-no-match run --if-present build',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the first failing step is named and later steps do not run', () => {
  const step = (label: string, needed = true) => ({
    label,
    command: label,
    argv: [],
    cwd: '.',
    needed,
  })
  const ran: string[] = []
  const run = (command: string) => {
    ran.push(command)
    return command === 'two' ? 1 : 0
  }
  assert.equal(
    runSteps([step('one'), step('skipped', false), step('two'), step('three')], run),
    'two',
  )
  assert.deepEqual(ran, ['one', 'two'])
  assert.equal(
    runSteps([step('one')], () => 0),
    null,
  )
})

test('npm trust list --json prints one object for each publisher, and nothing for none', () => {
  const at = (stdout: string, exitCode = 0) => listsPublisher({ exitCode, stdout })
  const one = '\n{\n  "id": "a1",\n  "type": "github",\n  "file": "p.yml"\n}\n\n'
  assert.equal(at(one), true)
  // Two objects in a row are not one JSON text.
  assert.equal(at(one + one), true)
  assert.equal(at(''), false)
  assert.equal(at('[]\n'), false)
  assert.equal(at('{ "error": { "code": "EOTP" } }', 1), false)
})

// The stand-in for npx has a `#!` line, which Windows does not run.
test.skipIf(process.platform === 'win32')(
  'a package that has its trusted publisher is left as it is',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-trusted-'))
    const path = process.env['PATH']
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const calls = join(root, 'calls')
      const npx = join(root, 'npx')
      // argv is `-y npm@<version> <command> ...`.
      writeFileSync(
        npx,
        `#!${process.execPath}
const argv = process.argv.slice(4).join(' ')
require('node:fs').appendFileSync(${JSON.stringify(calls)}, argv + '\\n')
const asked = require('node:fs').readFileSync(${JSON.stringify(calls)}, 'utf8').includes('trust github')
const needsLogin = process.env.OTP === 'always' || (process.env.OTP === 'first' && !asked)
if (argv.startsWith('trust list') && needsLogin) {
  console.log('{ "error": { "code": "EOTP" } }')
  console.error('npm error code EOTP')
  process.exit(1)
} else if (argv.startsWith('trust list')) console.log('\\n{ "id": "a1", "type": "github" }\\n')
else if (argv.startsWith('trust')) process.exit(1)
`,
      )
      chmodSync(npx, 0o755)
      process.env['PATH'] = `${root}${delimiter}${path}`
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ name: '@osdlc/x', license: 'MIT', repository: 'osdlc/markdown' }),
      )
      assert.equal(stage(['.'], { root }), 0)
      assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
        'whoami',
        'view @osdlc/x name',
        'trust list @osdlc/x --json',
      ])

      // npm lists them only after the login that adding one asks for.
      process.env['OTP'] = 'first'
      writeFileSync(calls, '')
      assert.equal(stage(['.'], { root }), 0)
      assert.match(String(err.mock.calls[0]?.[0]), /could not list .*\nnpm error code EOTP/)
      assert.match(String(log.mock.calls.at(-1)?.[0]), /already has a trusted publisher/)

      // npm never lists them: the add failed, and it says when that is fine.
      process.env['OTP'] = 'always'
      writeFileSync(calls, '')
      assert.equal(stage(['.'], { root }), 1)
      assert.match(String(err.mock.calls.at(-1)?.[0]), /a 409.*nothing is\n/)
    } finally {
      process.env['PATH'] = path
      delete process.env['OTP']
      log.mockRestore()
      err.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  },
)
