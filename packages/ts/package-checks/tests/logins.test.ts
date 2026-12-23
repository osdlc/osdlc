// The login checks. npx and gh are stand-ins on the PATH and fetch is stubbed.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterEach, beforeEach, describe, test, vi } from 'vitest'

import { cratesIoLogin, githubLogin, logins, npmLogin, stage } from '@osdlc/package-checks'

const realFetch = globalThis.fetch
const env = { ...process.env }
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'logins-'))
  process.env['PATH'] = `${dir}${delimiter}${env['PATH']}`
})
afterEach(() => {
  vi.restoreAllMocks()
  globalThis.fetch = realFetch
  process.env = { ...env }
  rmSync(dir, { recursive: true, force: true })
})

/** crates.io answers every request with `status` and the error `detail`. */
function refuse(status: number, detail: string) {
  globalThis.fetch = (async () =>
    Response.json({ errors: [{ detail }] }, { status })) as typeof fetch
}

test('a crates.io token is good when only the account id is refused', async () => {
  refuse(403, 'this action requires authentication as the specified user')
  assert.equal((await cratesIoLogin('t')).ok, true)
})

test('a refused, missing or unchecked crates.io token says so', async () => {
  refuse(403, 'authentication failed')
  const refused = await cratesIoLogin('t')
  assert.equal(refused.ok, false)
  assert.match(refused.detail, /refused: authentication failed\. Create a token at/)
  assert.match((await cratesIoLogin(null)).detail, /^no token\. Create a token at/)
  refuse(503, 'down')
  const down = await cratesIoLogin('t')
  assert.equal(down.ok, false)
  assert.match(down.detail, /not checked: crates\.io answered 503: down/)
})

// The stand-ins are scripts with a `#!` line, which Windows does not run.
describe.skipIf(process.platform === 'win32')('npm and gh', () => {
  const program = (name: string, code: number, stdout: string, stderr = '') => {
    writeFileSync(
      join(dir, name),
      `#!${process.execPath}
process.stdout.write(${JSON.stringify(stdout)})
process.stderr.write(${JSON.stringify(stderr)})
process.exitCode = ${code}`,
    )
    chmodSync(join(dir, name), 0o755)
  }

  test('npm names the account, or tells a missing login from another failure', () => {
    program('npx', 0, 'someone\n')
    assert.deepEqual(npmLogin(dir), { service: 'npm', ok: true, detail: 'logged in as someone' })
    program('npx', 1, '', 'npm error code ENEEDAUTH\n')
    assert.match(npmLogin(dir).detail, /Run `npm login`/)
    program('npx', 1, '', 'npm error code ENOTFOUND\n')
    assert.match(npmLogin(dir).detail, /^npm whoami failed:\nnpm error code ENOTFOUND$/)
  })

  test('gh must reach the repository as an admin', () => {
    program('gh', 0, 'true\n')
    assert.equal(githubLogin('acme/repo', dir).ok, true)
    program('gh', 0, 'false\n')
    assert.match(githubLogin('acme/repo', dir).detail, /not an admin of acme\/repo/)
    program('gh', 4, '', 'To get started, run: gh auth login')
    assert.match(githubLogin('acme/repo', dir).detail, /cannot read acme\/repo: To get started/)
  })

  test('logins prints every check and fails when one is missing', async () => {
    let out = ''
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/repo.git'], { cwd: dir })
    process.env['CARGO_REGISTRY_TOKEN'] = 't'
    refuse(403, 'this action requires authentication as the specified user')
    program('npx', 0, 'someone\n')
    program('gh', 0, 'true\n')
    assert.equal(await logins(dir), 0)
    program('npx', 1, '', 'npm error code E401\n')
    out = ''
    assert.equal(await logins(dir), 1)
    assert.match(out, /^MISSING {2}npm: .*\nok {2}crates\.io: .*\nok {2}GitHub: .*acme\/repo\n$/)
  })

  test('stage stops before it publishes when npm is not logged in', () => {
    let err = ''
    vi.spyOn(console, 'error').mockImplementation((s) => void (err += String(s)))
    program('npx', 1, '', 'npm error code ENEEDAUTH\n')
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: '@osdlc/x', license: 'MIT', repository: 'osdlc/x' }),
    )
    assert.equal(stage(['.'], { root: dir }), 1)
    assert.match(err, /^Nothing was published\.\nMISSING {2}npm: not logged in/)
  })
})
