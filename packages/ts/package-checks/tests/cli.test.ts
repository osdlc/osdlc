import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, test, vi } from 'vitest'

import { main } from '@osdlc/package-checks'

let err = ''
let out = ''
beforeEach(() => {
  err = ''
  out = ''
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((err += String(s)), true))
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true))
})
afterEach(() => vi.restoreAllMocks())

test('a bad command line exits 2 with the usage', async () => {
  assert.equal(await main([]), 2)
  assert.equal(await main(['nope']), 2)
  assert.equal(await main(['semver', 'Cargo.toml']), 2)
  assert.equal(await main(['rust', 'extra']), 2)
  assert.equal(await main(['stage']), 2)
  assert.equal(await main(['stage', '--nope', 'x']), 2)
  assert.equal(await main(['affected-crates', 'a', 'b', 'c']), 2)
  assert.equal(await main(['first-release']), 2)
  assert.equal(await main(['unpublished', 'x']), 2)
  assert.equal(await main(['logins', 'x']), 2)
  assert.equal(await main(['publish', 'x']), 2)
  assert.equal(await main(['first-release', '--nope', 'x']), 2)
  assert.match(err, /usage: package-checks ts/)
  // Not read as a folder or a revision.
  for (const command of ['ts', 'layer-smoke', 'affected', 'affected-crates'])
    assert.equal(await main([command, '--nope']), 2, command)
  assert.equal(await main(['semver', '--nope', 'HEAD^1']), 2)
  assert.match(err, /affected takes no option --nope/)
  assert.match(err, /affected-crates takes no option --nope/)
})

test('config prints one setting, with the default filled in', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  try {
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ tsDir: 'libs' }))
    assert.equal(await main(['config', 'tsDir'], root), 0)
    assert.equal(await main(['config', 'licenseFiles'], root), 0)
    assert.equal(out, 'libs\n["LICENSE-MIT","LICENSE-APACHE"]\n')
    assert.equal(await main(['config', 'toString'], root), 2)
    assert.equal(await main(['config'], root), 2)
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ tsDir: 3 }))
    assert.equal(await main(['config', 'tsDir'], root), 1)
    assert.match(err, /tsDir has the wrong type/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ts-api checks the packages the settings name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  try {
    const lib = join(root, 'libs', 'a')
    mkdirSync(lib, { recursive: true })
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ tsDir: 'libs' }))
    writeFileSync(join(lib, 'package.json'), JSON.stringify({ name: '@x/a', private: true }))
    assert.equal(await main(['ts-api'], root), 0)
    assert.match(out, /\| @x\/a \| - \| - \| skipped: private \|/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rust checks the workspace the settings name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  try {
    mkdirSync(join(root, 'crates', 'demo', 'src'), { recursive: true })
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ rustWorkspace: 'crates' }))
    writeFileSync(join(root, 'crates', 'Cargo.toml'), '[workspace]\nmembers = ["demo"]\n')
    writeFileSync(
      join(root, 'crates', 'demo', 'Cargo.toml'),
      '[package]\nname = "demo"\npublish = false\n',
    )
    assert.equal(await main(['rust'], root), 1)
    assert.match(
      err,
      /FAILED: crates\/demo\n {2}package\.edition must be `edition\.workspace = true`/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('affected off a pull request picks every package and writes the outputs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  const output = join(root, 'out.txt')
  const env = { ...process.env }
  try {
    mkdirSync(join(root, 'packages', 'ts', 'a'), { recursive: true })
    writeFileSync(
      join(root, 'packages', 'ts', 'a', 'package.json'),
      JSON.stringify({ name: '@x/a' }),
    )
    writeFileSync(output, '')
    process.env['EVENT'] = 'push'
    process.env['GITHUB_OUTPUT'] = output
    assert.equal(await main(['affected'], root), 0)
    assert.match(
      out,
      /checking every package\npackages=\["packages\/ts\/a"\]\nfilter=--filter \.\/packages\/ts\/a\n/,
    )
  } finally {
    process.env = env
    rmSync(root, { recursive: true, force: true })
  }
})

test('a settings file it cannot read fails the command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  try {
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ nope: 1 }))
    assert.equal(await main(['rust'], root), 1)
    assert.match(err, /unknown key nope/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A repository with two packages and two crates, and one commit that gives
// `a` and `one` a new dependency each, in both lockfiles.
function lockfileChangeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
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
  const pnpmLock = (a: string, installed = '') =>
    `lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\n  packages/ts/a:${a}\n\n  packages/ts/b: {}\n${installed}`
  const crate = (name: string, deps: string) =>
    `[[package]]\nname = "${name}"\nversion = "0.1.0"\n${deps}`
  const cargoLock = (one: string) =>
    `version = 4\n\n${crate('one', one)}\n${crate('two', '')}\n[[package]]\nname = "itoa"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "sum"\n`
  git('init', '-q')
  for (const name of ['a', 'b'])
    write(`packages/ts/${name}/package.json`, JSON.stringify({ name: `@x/${name}` }))
  write('packages/rust/Cargo.toml', '[workspace]\nmembers = ["one", "two"]\n')
  for (const name of ['one', 'two'])
    write(`packages/rust/${name}/Cargo.toml`, `[package]\nname = "${name}"\n`)
  write('pnpm-lock.yaml', pnpmLock(' {}'))
  write('packages/rust/Cargo.lock', cargoLock(''))
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  write(
    'pnpm-lock.yaml',
    pnpmLock(
      '\n    dependencies:\n      left:\n        specifier: ^1.0.0\n        version: 1.0.0',
      '\npackages:\n\n  left@1.0.0:\n    resolution: {integrity: sha512-left}\n\nsnapshots:\n\n  left@1.0.0: {}\n',
    ),
  )
  write('packages/rust/Cargo.lock', cargoLock('dependencies = [\n "itoa",\n]\n'))
  git('commit', '-q', '-a', '-m', 'head')
  return root
}

test('on a pull request a lockfile change picks the packages and crates it changes', async () => {
  const root = lockfileChangeRepo()
  const env = { ...process.env }
  try {
    process.env['EVENT'] = 'pull_request'
    delete process.env['GITHUB_OUTPUT']
    assert.equal(await main(['affected'], root), 0)
    assert.match(out, /pnpm-lock\.yaml changes what these install: packages\/ts\/a\n/)
    assert.match(out, /packages=\["packages\/ts\/a"\]\n/)
    out = ''
    assert.equal(await main(['affected-crates'], root), 0)
    assert.match(out, /changed files: 2\nany=true\nall=false\ncrates=\["one"\]\npackages=-p one\n/)
    // Off a pull request: nothing without a base, all or none with one.
    process.env['EVENT'] = 'push'
    out = ''
    assert.equal(await main(['affected-crates'], root), 0)
    assert.match(
      out,
      /no diff to read\nany=true\nall=true\ncrates=\["one","two"\]\npackages=--workspace\n/,
    )
    out = ''
    assert.equal(await main(['affected-crates', 'HEAD^1', 'HEAD'], root), 0)
    assert.match(out, /all=true/)
    out = ''
    assert.equal(await main(['affected-crates', 'HEAD', 'HEAD'], root), 0)
    assert.match(out, /changed files: 0\nany=false\nall=false\ncrates=\[\]\npackages=\n/)
    // A base that is not there is no diff.
    out = ''
    assert.equal(await main(['affected-crates', 'nope', 'HEAD'], root), 0)
    assert.match(out, /no diff to read\nany=true\nall=true/)
  } finally {
    process.env = env
    rmSync(root, { recursive: true, force: true })
  }
})

test('affected-crates fails on a workspace it cannot read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-cli-'))
  try {
    assert.equal(await main(['affected-crates'], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
