/**
 * The argv modules (`@osdlc/agent-seat/orca`, `@osdlc/agent-seat/herdr-app`) load without zod
 * and without the root of `@osdlc/detect-harness`, so a caller that borrows only the builders
 * does not pay for the rest of the package. Each module is imported in a fresh Node process
 * whose resolver refuses those two packages.
 */
import { fileURLToPath } from 'node:url'

import { spawnRunner } from '@osdlc/command-seam'
import { expect, test } from 'vitest'

const REFUSE = `
import { registerHooks } from 'node:module'
const refused = new Set(['zod', '@osdlc/detect-harness'])
registerHooks({
  resolve(specifier, context, next) {
    if (refused.has(specifier)) throw new Error('loaded ' + specifier)
    return next(specifier, context)
  },
})
await import(process.argv[1])
`

test.each(['orca-argv.ts', 'herdr-app-argv.ts'])(
  '%s loads without zod or detect-harness',
  (file) => {
    const path = fileURLToPath(new URL(`../src/hosts/${file}`, import.meta.url))
    const res = spawnRunner(process.execPath).run(['--input-type=module', '-e', REFUSE, path], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      timeoutMs: 15_000,
    })
    expect(res.stderr).toBe('')
    expect(res.exitCode).toBe(0)
  },
)
