/**
 * What `agent-install` runs: `bin/agent-install.js` loads the built copy of
 * this file. It hands `main` the process's arguments, streams and environment,
 * and turns its answer into the exit code.
 */

import { readFileSync } from 'node:fs'

import { forwardedExitCode, installGroupSignalForwarding } from '@osdlc/command-seam'

import { main } from './cli.ts'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string
}

// Each program runs in a process group of its own, which a signal to this process does not reach.
// While one runs, SIGINT, SIGTERM or SIGHUP stops it, and the command exits 128 plus the signal's
// number.
installGroupSignalForwarding()

const code = await main(
  process.argv.slice(2),
  {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    env: process.env,
  },
  pkg.version,
)
process.exitCode = forwardedExitCode() ?? code
