/**
 * The command line as the tests run it: `node src/bin.ts` as a child process, so a test sees the
 * exit code and the JSON it printed. Node strips the types itself, so no build is needed.
 */
import { join } from 'node:path'

import { spawnRunner, spawnRunnerAsync } from '@osdlc/command-seam'

export interface Ran {
  code: number
  // The JSON a subcommand prints has no fixed shape.
  // oxlint-disable-next-line typescript/no-explicit-any
  json: any
  /** stderr. */
  err: string
}

export interface RunOptions {
  cwd: string
  env: Record<string, string>
}

export interface Entry {
  name: string
  run(args: string[], opts: RunOptions): Ran
  runAsync(args: string[], opts: RunOptions): Promise<Ran>
}

const parse = (out: string): unknown => (out.trim() ? JSON.parse(out) : null)

const BIN = join(import.meta.dirname, '..', 'src', 'bin.ts')

export const CLI: Entry = {
  name: 'cli',
  run(args, { cwd, env }) {
    const r = spawnRunner(process.execPath).run([BIN, ...args], { cwd, env })
    return { code: r.exitCode, json: parse(r.stdout), err: r.stderr }
  },
  async runAsync(args, { cwd, env }) {
    const r = await spawnRunnerAsync(process.execPath).run([BIN, ...args], { cwd, env })
    return { code: r.exitCode, json: parse(r.stdout), err: r.stderr }
  },
}
