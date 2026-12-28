/**
 * Every sub-path of the package (`@osdlc/agent-seat/orca` and the others) loads without zod and without the root of `@osdlc/detect-harness`, so a caller that borrows only the builders
 * does not pay for the rest of the package. Each module is imported in a fresh Node process
 * whose resolver refuses those two packages.
 */
import { readFileSync } from 'node:fs'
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

const { exports } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { exports: Record<string, { default: string }> }
const subPaths = Object.entries(exports).filter(([name]) => name !== '.')

test('each host with a command line of its own has a sub-path', () => {
  expect(subPaths.map(([name]) => name)).toEqual(
    ['cmux', 'herdr', 'herdr-app', 'orca', 'otty', 'tmux', 'wezterm', 'window'].map(
      (h) => `./${h}`,
    ),
  )
})

test.each(subPaths)('%s loads without zod or detect-harness', (_name, entry) => {
  const file = entry.default.replace('./dist/', '../src/').replace(/\.js$/, '.ts')
  const path = fileURLToPath(new URL(file, import.meta.url))
  const res = spawnRunner(process.execPath).run(['--input-type=module', '-e', REFUSE, path], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    timeoutMs: 15_000,
  })
  expect(res.stderr).toBe('')
  expect(res.exitCode).toBe(0)
})
