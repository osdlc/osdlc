/**
 * The README's library quick start, as it shows it, and its `inspect`
 * example on the same plugin: the candidate goes through survey, plan and
 * clean, and the receipt keeps its result sentence. Then the Descriptors
 * section's file reads back, and a bad one names its problems.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, vi } from 'vitest'

import { clean, plan, survey, type Plugin, type RunCtx } from '@osdlc/workstation-cleaner'
import { inspect } from '@osdlc/workstation-cleaner'
import { DescriptorError, readDescriptor } from '@osdlc/workstation-cleaner'

// A plugin that owns one candidate: a cache directory idle for a week, inside the target.
const dir = join(process.cwd(), 'build-cache')
const cache: Plugin = {
  name: 'cache',
  detect: () => true,
  discover: () => [
    {
      id: `artifact:${dir}`,
      kind: 'artifact',
      path: dir,
      owner: 'cache',
      why: 'idle for a week',
      evidence: { bytes: 4096 },
    },
  ],
  delete: (c) => `removed ${c.path}`,
}

const ctx: RunCtx = { cwd: process.cwd(), targets: [process.cwd()], targetsGiven: true, allow: [] }
const found = await survey([cache], ctx) // scope, discover, object
const receipt = await clean(plan(found), [cache], ctx) // re-check, prepare, delete, deleted

test("the quick start's candidate goes through survey, plan and clean", () => {
  expect(found.candidates.map((c) => c.id)).toEqual([`artifact:${dir}`])
  expect(receipt.status).toBe('complete')
  expect(receipt.steps).toMatchObject([
    { id: `artifact:${dir}`, owner: 'cache', result: 'ok', delete: `removed ${dir}` },
  ])
})

test('inspect asks the same plugin where it stands, and proposes nothing', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const seen = await inspect([cache], ctx) // detect, scope, roots; seen.ctx has the scoped targets
    // prettier-ignore
    for (const p of seen.plugins) console.log(p.name, p.detected ? p.roots : (p.reason ?? 'not detected'))

    expect(seen.plugins).toMatchObject([{ name: 'cache', detected: true }])
    expect(seen.ctx.targets).toEqual([process.cwd()])
    expect(log).toHaveBeenCalledWith('cache', [])
  } finally {
    log.mockRestore()
  }
})

test("the README's descriptor reads back, and a bad one lists its problems", () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const yaml = /### Descriptors[\s\S]*?```yaml\n([\s\S]*?)```/.exec(readme)?.[1]
  expect(yaml).toBeDefined()
  const folder = mkdtempSync(join(tmpdir(), 'hc-readme-'))
  try {
    const file = join(folder, 'uv.yaml')
    writeFileSync(file, yaml!)
    expect(readDescriptor(file)).toMatchObject({
      descriptor: 1,
      paths: { cache: { all: '~/.cache/uv' } },
      candidates: [{ path: 'cache', removes: 'unused' }],
    })

    writeFileSync(file, yaml!.replace('- path: cache', '- path: models'))
    let issues: readonly string[] = []
    try {
      readDescriptor(file)
    } catch (err) {
      if (err instanceof DescriptorError) issues = err.issues
    }
    expect(issues).toEqual(['line 8: candidates.0.path: no folder named "models" in paths'])
    // The README shows the same line as its example error.
    expect(readme).toContain(`\`${issues[0]}\``)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
