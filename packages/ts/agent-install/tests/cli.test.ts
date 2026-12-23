import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { type CliContext, main } from '../src/cli.ts'
import { DEFAULT_VERSIONS } from '../src/index.ts'

import { fakeRunner } from './fake.ts'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-install-cli-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function context(env: Record<string, string> = {}) {
  const out = { stdout: '', stderr: '' }
  const { runner, calls } = fakeRunner()
  const ctx: CliContext = {
    stdout: (t) => (out.stdout += t),
    stderr: (t) => (out.stderr += t),
    env: { RUNNER_TEMP: dir, ...env },
    home: join(dir, 'home'),
    runner,
  }
  return { ctx, out, calls }
}

// The CLI runs on Linux and macOS; on any other runner it refuses, which other tests cover.
const posix = process.platform === 'linux' || process.platform === 'darwin'

describe('agent-install', () => {
  test.runIf(posix)('prints the CLI path and fills GITHUB_PATH and GITHUB_OUTPUT', async () => {
    const githubPath = join(dir, 'path')
    const githubOutput = join(dir, 'output')
    writeFileSync(githubPath, '')
    writeFileSync(githubOutput, '')
    const { ctx, out, calls } = context({ GITHUB_PATH: githubPath, GITHUB_OUTPUT: githubOutput })

    expect(await main(['codex@0.150.0'], ctx, '0.1.0')).toBe(0)

    const bin = join(dir, 'home', '.local', 'bin')
    expect(out.stdout).toBe(`${join(bin, 'codex')}\n`)
    expect(out.stderr).toContain('+ npm install --global')
    expect(calls[0]!.argv).toContain('@openai/codex@0.150.0')
    expect(readFileSync(githubPath, 'utf8')).toBe(`${bin}\n`)
    expect(readFileSync(githubOutput, 'utf8')).toBe(
      `cli-path=${join(bin, 'codex')}\nversion=0.150.0\n`,
    )
  })

  test.runIf(posix)('downloads go under RUNNER_TEMP from the context', async () => {
    const { ctx, calls } = context()
    expect(await main(['claude'], ctx, '0.1.0')).toBe(0)
    expect(calls.map((c) => c.cwd)).toEqual(Array(calls.length).fill(join(dir, 'agent-install')))
  })

  test.runIf(posix)('without RUNNER_TEMP, downloads go to a new private folder', async () => {
    const { ctx, out } = context()
    ctx.env = {}
    expect(await main(['claude', '--dry-run', '--json'], ctx, '0.1.0')).toBe(0)
    const plan = JSON.parse(out.stdout)
    expect(plan.workDir.startsWith(join(tmpdir(), 'agent-install-'))).toBe(true)
    expect(plan.steps).toContainEqual({ kind: 'mkdir', path: plan.workDir, private: true })
    expect(plan.steps.at(-1)).toEqual({ kind: 'remove', path: plan.workDir })
  })

  test.runIf(posix)('--json prints one document with what was installed', async () => {
    const { ctx, out } = context()
    expect(await main(['claude', '--json'], ctx, '0.1.0')).toBe(0)
    expect(JSON.parse(out.stdout)).toMatchObject({
      schemaVersion: 1,
      kind: 'agent-install',
      harness: 'claude',
      version: DEFAULT_VERSIONS.claude,
      cliPath: join(dir, 'home', '.local', 'bin', 'claude'),
    })
  })

  test.runIf(posix)('--dry-run prints the steps and runs nothing', async () => {
    const { ctx, out, calls } = context()
    expect(await main(['cursor', '--dry-run'], ctx, '0.1.0')).toBe(0)
    expect(calls).toEqual([])
    expect(out.stdout).toContain('+ check sha256 of ')
    expect(out.stdout.trim().split('\n').at(-1)).toMatch(/agent --version$/)
  })

  test.runIf(posix)('--dry-run --json prints the plan', async () => {
    const { ctx, out } = context()
    expect(await main(['codex', '--dry-run', '--json'], ctx, '0.1.0')).toBe(0)
    const doc = JSON.parse(out.stdout)
    expect(doc).toMatchObject({ schemaVersion: 1, kind: 'agent-install-plan', harness: 'codex' })
    expect(doc.steps.at(-1).kind).toBe('check')
  })

  test('--version and --help answer without installing', async () => {
    const { ctx, out, calls } = context()
    expect(await main(['--version'], ctx, '0.1.0')).toBe(0)
    expect(await main(['--version', '--json'], ctx, '0.1.0')).toBe(0)
    expect(await main(['--help'], ctx, '0.1.0')).toBe(0)
    const [text, json, ...help] = out.stdout.split('\n')
    expect(text).toBe('agent-install 0.1.0')
    expect(JSON.parse(json!)).toEqual({
      schemaVersion: 1,
      kind: 'version',
      name: 'agent-install',
      version: '0.1.0',
    })
    expect(help.join('\n')).toContain('Usage: agent-install <harness>[@<version>]')
    expect(calls).toEqual([])
  })

  test.each([
    [[], 'name one harness'],
    [['claude', 'codex'], 'name one harness'],
    [['claude@'], "no version after '@'"],
    [['gemini'], 'harness must be one of'],
    [['claude', '--frobnicate'], "Unknown option '--frobnicate'"],
  ])('%o is a usage error, exit 2', async (argv, message) => {
    const { ctx, out } = context()
    expect(await main(argv, ctx, '0.1.0')).toBe(2)
    expect(out.stdout).toBe('')
    expect(out.stderr).toContain(message)
    expect(out.stderr).toContain('See "agent-install --help".')
  })

  test('under --json a failure is an error document', async () => {
    const { ctx, out } = context()
    expect(await main(['claude@nope', '--json'], ctx, '0.1.0')).toBe(2)
    expect(JSON.parse(out.stdout)).toMatchObject({
      schemaVersion: 1,
      kind: 'error',
      code: 'usage',
      exit: 2,
    })
  })

  test.runIf(posix)('a failed install exits 1 with the reason on stderr', async () => {
    const { ctx, out } = context()
    ctx.runner = fakeRunner({
      failing: { binary: 'curl', stderr: 'could not resolve host' },
    }).runner
    expect(await main(['claude'], ctx, '0.1.0')).toBe(1)
    expect(out.stdout).toBe('')
    expect(out.stderr).toContain('could not resolve host')
  })

  test.runIf(posix)("a folder that cannot be made exits 1 with code 'error'", async () => {
    writeFileSync(join(dir, 'home'), 'a file where the home folder should be')
    const { ctx, out, calls } = context()
    expect(await main(['codex', '--json'], ctx, '0.1.0')).toBe(1)
    const doc = JSON.parse(out.stdout)
    expect(doc).toMatchObject({ kind: 'error', code: 'error', exit: 1 })
    expect(doc.message).toContain('ENOTDIR')
    expect(doc).not.toHaveProperty('hint')
    expect(calls).toEqual([])
  })
})
