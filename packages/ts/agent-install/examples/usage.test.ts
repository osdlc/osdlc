/**
 * The package used the way a consumer uses it: through its name only. Each
 * export appears here at least once. A fake runner stands in for curl, npm and
 * the installed CLI, so nothing is downloaded.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AsyncCommandRunner } from '@osdlc/command-seam'
import { afterAll, expect, test } from 'vitest'

import {
  AgentInstallError,
  type AgentInstallErrorKind,
  CURSOR_CHECKSUMS,
  DEFAULT_VERSIONS,
  describeStep,
  HARNESSES,
  type Harness,
  type InstallArch,
  installAgent,
  type InstallOptions,
  type InstallPlan,
  type InstallPlatform,
  type InstallResult,
  type InstallStep,
  isHarness,
  planInstall,
  type RunOptions,
  runPlan,
  VERSION_PATTERNS,
} from '@osdlc/agent-install'

const home = mkdtempSync(join(tmpdir(), 'agent-install-example-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

/** Answers every program with exit 0, and the CLI's --version with a version. */
const runner = (binary: string): AsyncCommandRunner => ({
  run: async (argv) => ({
    exitCode: 0,
    stdout: argv[0] === '--version' ? `${binary} 0.150.0` : '',
    stderr: '',
  }),
})

test('the defaults and what they accept', () => {
  const harness: Harness = 'codex'
  expect(HARNESSES).toEqual(['claude', 'codex', 'cursor'])
  expect(isHarness(harness)).toBe(true)
  expect(isHarness('gemini')).toBe(false)
  expect(VERSION_PATTERNS.codex.test(DEFAULT_VERSIONS.codex)).toBe(true)
  const platform: InstallPlatform = 'linux'
  const arch: InstallArch = 'x64'
  expect(CURSOR_CHECKSUMS[DEFAULT_VERSIONS.cursor]?.[`${platform}-${arch}`]).toHaveLength(64)
})

test('plan, show and run an install', async () => {
  const options: InstallOptions = {
    harness: 'codex',
    version: '0.150.0',
    home,
    workDir: join(home, 'work'),
    platform: 'linux',
  }
  const plan: InstallPlan = planInstall(options)
  const lines = plan.steps.map((step: InstallStep) => describeStep(step))
  expect(lines).toContain(
    `+ npm install --global --prefix ${join(home, '.local')} @openai/codex@0.150.0`,
  )

  const run: RunOptions = { runner, log: () => {} }
  const result: InstallResult = await runPlan(plan, run)
  expect(result.cliPath).toBe(join(home, '.local', 'bin', 'codex'))

  // Or both steps at once.
  expect((await installAgent({ ...options, ...run })).versionOutput).toContain('0.150.0')
})

test('options that cannot work are an AgentInstallError with a kind', () => {
  const err = (() => {
    try {
      return planInstall({ harness: 'claude', version: 'latest' })
    } catch (e) {
      return e
    }
  })()
  expect(err).toBeInstanceOf(AgentInstallError)
  const kind: AgentInstallErrorKind = (err as AgentInstallError).kind
  expect(kind).toBe('usage')
})
