/**
 * Runs each script in `examples/` as its header says to: `node examples/<name>.ts`. The
 * scripts import the package by name, which Node.js resolves to `dist/`, so build first.
 * Skipped under a Node.js that cannot run a TypeScript file.
 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { procArgsSupport } from '../src/index.ts'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const support = procArgsSupport()

function run(name: string, ...args: string[]): string {
  return execFileSync(process.execPath, [join('examples', name), ...args], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

describe.skipIf(!process.features.typescript)('the example scripts', () => {
  test.skipIf(support.supported)('each says why it cannot read here', () => {
    for (const name of ['read-pid.ts', 'ps-versus-exact.ts', 'find-by-program.ts']) {
      expect(run(name)).toMatch(/^cannot read here \((not-macos|no-ffi)\): /)
    }
  })

  test.skipIf(!support.supported)('read-pid.ts prints its own arguments', () => {
    const lines = run('read-pid.ts').split('\n')
    expect(lines[1]).toMatch(/^executable {2}\//)
    expect(lines).toContain(`argv[1]     ${JSON.stringify(join('examples', 'read-pid.ts'))}`)
    expect(lines.at(-2)).toMatch(/^environment \d+ variables: /)
  })

  test.skipIf(!support.supported)('read-pid.ts says when a pid is not known', () => {
    expect(run('read-pid.ts', '1')).toMatch(/^pid 1: not known /)
  })

  test.skipIf(!support.supported)('ps-versus-exact.ts shows the joined line and the parts', () => {
    const out = run('ps-versus-exact.ts')
    expect(out).toContain('--prompt fix the  login bug  --name=My App --verbose\n')
    expect(out).toContain('readProcArgs returns 8 arguments:\n')
    expect(out).toContain(
      '  "--"\n  "--prompt"\n  "fix the  login bug"\n  ""\n  "--name=My App --verbose"\n',
    )
    expect(out).toContain('  {"GREETING":"hello world","PATHS":"/a b:/c"}\n')
  })

  test.skipIf(!support.supported)('find-by-program.ts finds this test run', () => {
    // The script runs under the same program as this test, so it finds at least itself.
    const name = process.execPath.split('/').at(-1)!
    const out = run('find-by-program.ts', name)
    expect(out).toMatch(/^\d+ processes, \d+ not readable/)
    expect(out).toContain(JSON.stringify(join('examples', 'find-by-program.ts')))
  })
})
