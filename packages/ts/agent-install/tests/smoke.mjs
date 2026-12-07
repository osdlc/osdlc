// Runs the built package under Node. The unit tests resolve the package name to
// the TypeScript source, so a broken emit could pass them and fail on the
// consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a
// consumer would. `pnpm run smoke` runs it here, where the name resolves to
// this package's own dist/. `package-checks ts` copies it into a clean project
// that installed the tarball, so it must not import other repo files. It is
// not a test-runner suite and is not in `files`. Nothing is downloaded: the
// bin runs with --dry-run only.

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  AgentInstallError,
  DEFAULT_VERSIONS,
  describeStep,
  planInstall,
} from '@osdlc/agent-install'

const plan = planInstall({ harness: 'codex', home: '/h', workDir: '/w', platform: 'linux' })
assert.equal(plan.cliPath, '/h/.local/bin/codex')
assert.equal(
  describeStep(plan.steps[2]),
  `+ npm install --global --prefix /h/.local @openai/codex@${DEFAULT_VERSIONS.codex}`,
)
assert.throws(() => planInstall({ harness: 'gemini' }), AgentInstallError)

// The bin, under node and, once installed, as npm links it in node_modules/.bin.
const bin = join(
  dirname(fileURLToPath(import.meta.resolve('@osdlc/agent-install'))),
  '..',
  'bin',
  'agent-install.js',
)
const runs = [[process.execPath, [bin]]]
const installed = join(process.cwd(), 'node_modules', '.bin', 'agent-install')
if (existsSync(installed)) runs.push([installed, []])
for (const [command, prefix] of runs) {
  const version = spawnSync(command, [...prefix, '--version'], { encoding: 'utf8' })
  assert.equal(version.status, 0, `${command} --version: ${version.stderr}`)
  assert.match(version.stdout, /^agent-install \d+\.\d+\.\d+/)
  if (process.platform === 'linux' || process.platform === 'darwin') {
    const dry = spawnSync(command, [...prefix, 'claude', '--dry-run', '--json'], {
      encoding: 'utf8',
    })
    assert.equal(dry.status, 0, `${command} --dry-run: ${dry.stderr}`)
    assert.equal(JSON.parse(dry.stdout).kind, 'agent-install-plan')
  }
  const bad = spawnSync(command, [...prefix, 'gemini'], { encoding: 'utf8' })
  assert.equal(bad.status, 2, `${command} on an unknown harness: ${bad.stderr}`)
}

console.log('agent-install smoke: OK')
