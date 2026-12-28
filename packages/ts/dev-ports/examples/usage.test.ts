// The README's table and example, run through the package name.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadRegistry, registryProblems, resolveDevPort } from '@osdlc/dev-ports'
import { afterAll, expect, test } from 'vitest'

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const table = /```yaml\n([\s\S]*?)```/.exec(readme)![1]!
const cwd = mkdtempSync(join(tmpdir(), 'dev-ports-example-'))
writeFileSync(join(cwd, 'dev-ports.yaml'), table)
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

test('the table in the README has no problems', () => {
  expect(registryProblems(loadRegistry(cwd))).toEqual([])
})

test('a name becomes a port in its band', async () => {
  const { port, declared, release } = await resolveDevPort('web', { cwd })
  expect(declared).toBe(14000)
  expect(port).toBeGreaterThanOrEqual(14000)
  expect(port).toBeLessThanOrEqual(14099)
  release()
})
