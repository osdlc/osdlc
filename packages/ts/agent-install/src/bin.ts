/**
 * What `agent-install` runs: `bin/agent-install.js` loads the built copy of
 * this file. The one place that touches the process: it reads the arguments
 * and environment, and turns `main`'s answer into the exit code.
 */

import { readFileSync } from 'node:fs'

import { main } from './cli.ts'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string
}

process.exitCode = await main(
  process.argv.slice(2),
  {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    env: process.env,
  },
  pkg.version,
)
