import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CommandResult, spawnRunnerAsync } from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { AgentInstallError, installAgent, planInstall, runPlan } from '../src/index.ts'

import { fakeRunner } from './fake.ts'

const posix = process.platform === 'linux' || process.platform === 'darwin'

let dir: string
let home: string
let workDir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-install-'))
  home = join(dir, 'home')
  workDir = join(dir, 'work')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const linux = { platform: 'linux', arch: 'x64' }
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const customCursor = '2026.12.01-abc123'

describe('runPlan', () => {
  test('claude: downloads the installer, runs it, then asks the CLI its version', async () => {
    const { runner, calls } = fakeRunner()
    const lines: string[] = []
    const result = await installAgent({
      harness: 'claude',
      version: '2.0.0',
      home,
      workDir,
      ...linux,
      runner,
      log: (line) => lines.push(line),
    })
    expect(result).toEqual({
      harness: 'claude',
      version: '2.0.0',
      binDir: join(home, '.local/bin'),
      cliPath: join(home, '.local/bin/claude'),
      versionOutput: `${join(home, '.local/bin/claude')} 1.2.3`,
    })
    expect(calls.map((c) => c.binary)).toEqual(['curl', 'env', join(home, '.local/bin/claude')])
    expect(calls[1]!.argv).toEqual([
      `HOME=${home}`,
      'bash',
      join(workDir, 'claude-install.sh'),
      '2.0.0',
    ])
    expect(calls.every((c) => c.cwd === workDir)).toBe(true)
    expect(existsSync(join(home, '.local/bin'))).toBe(true)
    expect(lines[0]).toBe(`+ mkdir -p ${join(home, '.local/bin')}`)
    expect(lines).toContain('installed')
  })

  test.runIf(posix)("claude's installer installs under the home it is given", async () => {
    // Stands in for the official script, which installs under `$HOME`.
    const download = `mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho 2.0.0\\n' > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"
`
    const { runner: fake } = fakeRunner({ download })
    expect(homedir()).not.toBe(home)
    const result = await installAgent({
      harness: 'claude',
      version: '2.0.0',
      home,
      workDir,
      ...linux,
      runner: (binary) => (binary === 'curl' ? fake(binary) : spawnRunnerAsync(binary)),
    })
    expect(result.versionOutput).toBe('2.0.0')
  })

  test('cursor: checks the download, unpacks it and links both names', async () => {
    const { runner } = fakeRunner({ download: 'cursor build' })
    const result = await installAgent({
      harness: 'cursor',
      version: customCursor,
      sha256: sha('cursor build'),
      home,
      workDir,
      ...linux,
      runner,
    })
    const binary = join(home, '.local/share/cursor-agent/versions', customCursor, 'cursor-agent')
    expect(readlinkSync(join(home, '.local/bin/agent'))).toBe(binary)
    expect(readlinkSync(join(home, '.local/bin/cursor-agent'))).toBe(binary)
    expect(result.cliPath).toBe(join(home, '.local/bin/agent'))
  })

  test('cursor: a second install replaces the links and the unpacked build', async () => {
    const options = {
      harness: 'cursor',
      version: customCursor,
      sha256: sha('tarball'),
      home,
      workDir,
      ...linux,
    }
    await installAgent({ ...options, runner: fakeRunner().runner })
    await expect(installAgent({ ...options, runner: fakeRunner().runner })).resolves.toBeDefined()
  })

  test('cursor: a download with the wrong checksum stops before anything is unpacked', async () => {
    const { runner, calls } = fakeRunner({ download: 'tampered' })
    const plan = planInstall({
      harness: 'cursor',
      version: customCursor,
      sha256: sha('cursor build'),
      home,
      workDir,
      ...linux,
    })
    const err = await runPlan(plan, { runner }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AgentInstallError)
    expect(err).toMatchObject({ kind: 'checksum-mismatch' })
    expect((err as Error).message).toContain(`got ${sha('tampered')}`)
    expect(calls.map((c) => c.binary)).toEqual(['curl'])
  })

  test('a failing program stops the install and names the step', async () => {
    const { runner, calls } = fakeRunner({ failing: { binary: 'npm', stderr: 'E404 not found' } })
    const err = await installAgent({ harness: 'codex', home, workDir, ...linux, runner }).catch(
      (e: unknown) => e,
    )
    expect(err).toMatchObject({ kind: 'step-failed' })
    expect((err as Error).message).toMatch(/^npm install --global .* failed: E404 not found/)
    expect(calls).toHaveLength(1)
  })

  test.each<[string, Partial<CommandResult>, string]>([
    [
      'a timeout',
      { reason: 'timeout', error: 'timed out after 600000ms', stderr: 'npm warn deprecated\n' },
      'timed out after 600000ms\nnpm warn deprecated',
    ],
    [
      'a timeout with no output',
      { reason: 'timeout', error: 'timed out after 600000ms' },
      'timed out after 600000ms',
    ],
    [
      'a signal',
      { reason: 'signal', signal: 'SIGKILL', stderr: 'npm warn deprecated\n' },
      'ended by SIGKILL\nnpm warn deprecated',
    ],
    [
      'a signal, with text on stdout alone',
      { reason: 'signal', signal: 'SIGKILL', stdout: 'half\n' },
      'ended by SIGKILL\nhalf',
    ],
    ['no reason at all', {}, 'did not exit'],
  ])('a program ended by %s says so, then its own text', async (_, ending, why) => {
    const run = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: '',
      neverExited: true,
      ...ending,
    })
    const err = await installAgent({
      harness: 'codex',
      home,
      workDir,
      ...linux,
      runner: (binary) => ({ binary, run }),
    }).catch((e: unknown) => e)
    expect(err).toMatchObject({ kind: 'step-failed' })
    expect((err as Error).message.split(' failed: ')[1]).toBe(why)
  })

  test("a folder that cannot be made throws Node's own error and runs nothing", async () => {
    writeFileSync(home, 'a file where the home folder should be')
    const { runner, calls } = fakeRunner()
    const err = await installAgent({ harness: 'codex', home, workDir, ...linux, runner }).catch(
      (e: unknown) => e,
    )
    expect(err).not.toBeInstanceOf(AgentInstallError)
    expect(err).toMatchObject({ code: 'ENOTDIR' })
    expect(calls).toEqual([])
  })

  test('an installed CLI that does not answer --version fails the install', async () => {
    const cli = join(home, '.local/bin/codex')
    const { runner } = fakeRunner({ failing: { binary: cli, stderr: 'cannot execute' } })
    await expect(
      installAgent({ harness: 'codex', home, workDir, ...linux, runner }),
    ).rejects.toMatchObject({ kind: 'step-failed' })
  })
})

describe.runIf(posix)('the default work folder', () => {
  let temp: string

  beforeEach(() => {
    temp = join(dir, 'temp')
    mkdirSync(temp)
    chmodSync(temp, 0o1777)
    vi.stubEnv('RUNNER_TEMP', '')
    vi.stubEnv('TMPDIR', temp)
  })
  afterEach(() => vi.unstubAllEnvs())

  test('is new for each plan, open to this user only while it is used, and gone after', async () => {
    const plan = planInstall({ harness: 'claude', home, ...linux })
    expect(plan.workDir.startsWith(join(temp, 'agent-install-'))).toBe(true)
    expect(planInstall({ harness: 'claude', home, ...linux }).workDir).not.toBe(plan.workDir)

    const { runner, calls } = fakeRunner()
    const modes: number[] = []
    await runPlan(plan, {
      runner: (binary) => {
        modes.push(statSync(plan.workDir).mode & 0o777)
        return runner(binary)
      },
    })
    expect(modes).toEqual([0o700, 0o700, 0o700])
    expect(calls.every((c) => c.cwd === plan.workDir)).toBe(true)
    expect(readdirSync(temp)).toEqual([])
  })

  test('a folder that is already there is refused before anything runs', async () => {
    const plan = planInstall({ harness: 'claude', home, ...linux })
    mkdirSync(plan.workDir)
    const { runner, calls } = fakeRunner()
    await expect(runPlan(plan, { runner })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(calls).toEqual([])
  })

  test('a work folder that was passed in is used as it is and kept', async () => {
    const { runner } = fakeRunner()
    const options = { harness: 'claude', home, workDir, ...linux, runner }
    await installAgent(options)
    await installAgent(options)
    expect(existsSync(join(workDir, 'claude-install.sh'))).toBe(true)
  })
})
