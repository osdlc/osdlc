// What `publish` says and does about the npm publish workflow. gh is a stand-in.
import { strict as assert } from 'node:assert'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterEach, beforeEach, describe, test, vi } from 'vitest'

import { npmWorkflow, type Unpublished } from '@osdlc/package-checks'

const path = process.env['PATH']
let dir = ''
let out = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'publish-'))
  out = ''
  vi.spyOn(console, 'log').mockImplementation((s) => void (out += `${s}\n`))
  vi.spyOn(console, 'error').mockImplementation((s) => void (out += `${s}\n`))
  process.env['PATH'] = `${dir}${delimiter}${path}`
})
afterEach(() => {
  vi.restoreAllMocks()
  process.env['PATH'] = path
  rmSync(dir, { recursive: true, force: true })
})

const pkg: Unpublished = {
  name: '@osdlc/x',
  version: '0.1.0',
  target: 'packages/ts/x',
  state: 'npm has only the placeholder',
  step: 'first',
}

// The stand-in is a script with a `#!` line, which Windows does not run.
describe.skipIf(process.platform === 'win32')('npmWorkflow', () => {
  /** Runs it with a last run of this status and conclusion; returns the `gh run rerun` calls. */
  function run(status: string, conclusion: string, dryRun = false, code = 0): string[] {
    const file = join(dir, 'calls')
    rmSync(file, { force: true })
    const runs = [{ databaseId: 7, status, conclusion, url: 'https://run/7' }]
    writeFileSync(
      join(dir, 'gh'),
      `#!${process.execPath}
const argv = process.argv.slice(2)
if (argv[1] === 'list') console.log(${JSON.stringify(JSON.stringify(runs))})
else {
  require('node:fs').appendFileSync(${JSON.stringify(file)}, argv.join(' ') + '\\n')
  process.exitCode = ${code}
}`,
    )
    chmodSync(join(dir, 'gh'), 0o755)
    assert.equal(npmWorkflow([pkg], 'acme/repo', dir, dryRun), code === 0)
    return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : []
  }

  test('a failed run starts again with its failed jobs, a cancelled one as a whole', () => {
    assert.deepEqual(run('completed', 'failure'), ['run rerun 7 --repo acme/repo --failed'])
    assert.deepEqual(run('completed', 'cancelled'), ['run rerun 7 --repo acme/repo'])
    assert.match(out, /@osdlc\/x 0\.1\.0: published by the workflow/)
  })

  test('a run on its way, a passed one, and a dry run are left alone', () => {
    assert.deepEqual(run('in_progress', ''), [])
    assert.match(out, /A run is in progress and publishes them: https:\/\/run\/7/)
    assert.deepEqual(run('completed', 'success'), [])
    assert.deepEqual(run('completed', 'failure', true), [])
    assert.match(out, /would start its last run again \(failure\)/)
  })

  test('a run that does not start again is a failure', () => {
    run('completed', 'failure', false, 1)
    assert.match(out, /did not start again/)
  })
})
