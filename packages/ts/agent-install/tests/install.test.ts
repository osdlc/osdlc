import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { AgentInstallError, installAgent, planInstall, runPlan } from '../src/index.ts'

import { fakeRunner } from './fake.ts'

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
    expect(calls.map((c) => c.binary)).toEqual(['curl', 'bash', join(home, '.local/bin/claude')])
    expect(calls[1]!.argv).toEqual([join(workDir, 'claude-install.sh'), '2.0.0'])
    expect(calls.every((c) => c.cwd === workDir)).toBe(true)
    expect(existsSync(join(home, '.local/bin'))).toBe(true)
    expect(lines[0]).toBe(`+ mkdir -p ${join(home, '.local/bin')}`)
    expect(lines).toContain('installed')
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
