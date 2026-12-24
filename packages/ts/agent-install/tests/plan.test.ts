import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  AgentInstallError,
  CURSOR_CHECKSUMS,
  DEFAULT_VERSIONS,
  describeStep,
  planInstall,
} from '../src/index.ts'

const base = { home: '/h', workDir: '/w', platform: 'linux', arch: 'x64' }

function thrown(f: () => unknown): AgentInstallError {
  try {
    f()
  } catch (err) {
    if (err instanceof AgentInstallError) return err
    throw err
  }
  throw new Error('expected an AgentInstallError')
}

describe('planInstall', () => {
  test('claude downloads the official installer and passes it the version', () => {
    const plan = planInstall({ ...base, harness: 'claude' })
    expect(plan).toMatchObject({
      harness: 'claude',
      version: DEFAULT_VERSIONS.claude,
      binDir: '/h/.local/bin',
      cliPath: '/h/.local/bin/claude',
      workDir: '/w',
    })
    expect(plan.steps).toEqual([
      { kind: 'mkdir', path: '/h/.local/bin' },
      { kind: 'mkdir', path: '/w' },
      { kind: 'download', url: 'https://claude.ai/install.sh', to: '/w/claude-install.sh' },
      {
        kind: 'run',
        command: 'env',
        args: ['HOME=/h', 'bash', '/w/claude-install.sh', DEFAULT_VERSIONS.claude],
      },
      { kind: 'check', cli: '/h/.local/bin/claude' },
    ])
  })

  test('codex is an npm install under ~/.local', () => {
    const plan = planInstall({ ...base, harness: 'codex', version: '0.150.0' })
    expect(plan.steps).toContainEqual({
      kind: 'run',
      command: 'npm',
      args: ['install', '--global', '--prefix', '/h/.local', '@openai/codex@0.150.0'],
    })
    expect(plan.cliPath).toBe('/h/.local/bin/codex')
  })

  test('cursor downloads its tarball, checks it, unpacks it and links both names', () => {
    const plan = planInstall({ ...base, harness: 'cursor', platform: 'darwin', arch: 'arm64' })
    const version = DEFAULT_VERSIONS.cursor
    const dest = `/h/.local/share/cursor-agent/versions/${version}`
    expect(plan.steps.slice(2)).toEqual([
      {
        kind: 'download',
        url: `https://downloads.cursor.com/lab/${version}/darwin/arm64/agent-cli-package.tar.gz`,
        to: '/w/cursor-agent.tar.gz',
      },
      {
        kind: 'verify-sha256',
        file: '/w/cursor-agent.tar.gz',
        sha256: CURSOR_CHECKSUMS[version]!['darwin-arm64'],
      },
      { kind: 'remove', path: dest },
      { kind: 'mkdir', path: dest },
      {
        kind: 'run',
        command: 'tar',
        args: ['--strip-components=1', '-xzf', '/w/cursor-agent.tar.gz', '-C', dest],
      },
      { kind: 'symlink', target: `${dest}/cursor-agent`, path: '/h/.local/bin/agent' },
      { kind: 'symlink', target: `${dest}/cursor-agent`, path: '/h/.local/bin/cursor-agent' },
      { kind: 'check', cli: '/h/.local/bin/agent' },
    ])
  })

  test('the architecture names uname prints are accepted', () => {
    const plan = planInstall({ ...base, harness: 'cursor', arch: 'aarch64' })
    expect(plan.steps[2]).toMatchObject({ url: expect.stringContaining('/linux/arm64/') })
  })

  test('a cursor build with no built-in checksum takes one passed in', () => {
    const sha256 = 'a'.repeat(64)
    const plan = planInstall({ ...base, harness: 'cursor', version: '2026.12.01-abc123', sha256 })
    expect(plan.steps).toContainEqual(expect.objectContaining({ kind: 'verify-sha256', sha256 }))
  })

  test('a cursor build with no checksum at all is refused', () => {
    const err = thrown(() =>
      planInstall({ ...base, harness: 'cursor', version: '2026.12.01-abc123' }),
    )
    expect(err.kind).toBe('no-checksum')
    expect(err.message).toContain('https://downloads.cursor.com/lab/2026.12.01-abc123/linux/x64/')
  })

  test('carriage returns and blanks from a workflow input are dropped', () => {
    expect(planInstall({ ...base, harness: 'codex', version: '0.150.0\r' }).version).toBe('0.150.0')
    expect(planInstall({ ...base, harness: 'codex', version: ' ' }).version).toBe(
      DEFAULT_VERSIONS.codex,
    )
  })

  test.each([
    [{ harness: 'gemini' }, 'usage', 'harness must be one of claude, codex, cursor'],
    [{ harness: 'claude', version: 'latest' }, 'usage', "invalid claude version 'latest'"],
    [{ harness: 'cursor', version: '2.1.0' }, 'usage', "invalid cursor version '2.1.0'"],
    [{ harness: 'cursor', sha256: 'ABC' }, 'usage', 'sha256 must be 64 lowercase hex'],
    [{ harness: 'codex', sha256: 'a'.repeat(64) }, 'usage', 'codex has no download to check'],
    [{ harness: 'claude', platform: 'win32' }, 'unsupported', 'runs on Linux and macOS, not win32'],
    [{ harness: 'cursor', arch: 'ia32' }, 'unsupported', 'cursor is not available on ia32'],
  ])('%o is refused as %s', (options, kind, message) => {
    const err = thrown(() => planInstall({ ...base, ...options }))
    expect(err.kind).toBe(kind)
    expect(err.message).toContain(message)
  })

  test('a relative home or work folder starts at the current folder', () => {
    const plan = planInstall({ ...base, harness: 'codex', home: 'h', workDir: 'w' })
    expect(plan.binDir).toBe(join(process.cwd(), 'h', '.local', 'bin'))
    expect(plan.workDir).toBe(join(process.cwd(), 'w'))
  })

  test('a `..` is dropped from every path, not from some', () => {
    // Through a symbolic link, `/l/../h` and `/h` can be two folders.
    const options = { ...base, harness: 'claude', home: '/l/../h/', workDir: '/l/../w' }
    const plan = planInstall(options)
    expect(JSON.stringify(plan)).not.toContain('..')
    expect(plan.binDir).toBe('/h/.local/bin')
    expect(plan.steps).toContainEqual(
      expect.objectContaining({ command: 'env', args: expect.arrayContaining(['HOME=/h']) }),
    )
  })

  test('codex and claude do not care about the architecture', () => {
    expect(() => planInstall({ ...base, harness: 'codex', arch: 'ia32' })).not.toThrow()
  })
})

describe('describeStep', () => {
  test('prints each step as a shell-like line, quoting where needed', () => {
    expect(describeStep({ kind: 'mkdir', path: '/a b' })).toBe("+ mkdir -p '/a b'")
    expect(describeStep({ kind: 'mkdir', path: '/t/x', private: true })).toBe('+ mkdir -m 700 /t/x')
    expect(describeStep({ kind: 'download', url: 'https://x/y', to: '/w/f' })).toBe(
      '+ curl -fsSL --proto =https --tlsv1.2 --retry 3 https://x/y -o /w/f',
    )
    expect(describeStep({ kind: 'verify-sha256', file: '/w/f', sha256: 'ab' })).toBe(
      '+ check sha256 of /w/f is ab',
    )
    expect(describeStep({ kind: 'remove', path: '/d' })).toBe('+ rm -rf /d')
    expect(describeStep({ kind: 'symlink', target: '/t', path: '/l' })).toBe('+ ln -sf /t /l')
    expect(describeStep({ kind: 'run', command: 'npm', args: ['i', 'x@1'] })).toBe('+ npm i x@1')
    expect(describeStep({ kind: 'check', cli: '/b/claude' })).toBe('+ /b/claude --version')
  })
})
