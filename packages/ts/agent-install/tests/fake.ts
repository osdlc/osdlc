/**
 * A fake for every program an install starts. It records each call and acts
 * like the real program where the next step depends on it: curl writes the
 * file it was asked for, tar unpacks a `cursor-agent`, and the installed CLI
 * answers `--version`.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AsyncCommandRunner, CommandResult } from '@osdlc/command-seam'

/** One program call the fake saw. */
export interface Call {
  binary: string
  argv: string[]
  cwd: string
}

/** What the fake does differently from a clean run. */
export interface FakeOptions {
  /** What curl writes. Default: `tarball`. */
  download?: string
  /** A binary that exits 1 with this stderr. */
  failing?: { binary: string; stderr: string }
}

/** The runner factory and the calls it recorded. */
export function fakeRunner(options: FakeOptions = {}): {
  runner: (binary: string) => AsyncCommandRunner
  calls: Call[]
} {
  const calls: Call[] = []
  const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' })
  const runner = (binary: string): AsyncCommandRunner => ({
    binary,
    run: async (argv, opts) => {
      calls.push({ binary, argv, cwd: opts.cwd })
      if (options.failing?.binary === binary) {
        return { exitCode: 1, stdout: '', stderr: options.failing.stderr }
      }
      if (binary === 'curl') {
        writeFileSync(argv[argv.indexOf('-o') + 1]!, options.download ?? 'tarball')
        return ok()
      }
      if (binary === 'tar') {
        const dest = argv[argv.indexOf('-C') + 1]!
        mkdirSync(dest, { recursive: true })
        writeFileSync(join(dest, 'cursor-agent'), '#!/bin/sh\n')
        return ok()
      }
      if (argv[0] === '--version') return ok(`${binary} 1.2.3\n`)
      return ok('installed\n')
    },
  })
  return { runner, calls }
}
