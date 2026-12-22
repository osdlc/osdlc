/**
 * The order names are listed in does not follow the host's locale. A process
 * takes its locale from the environment it starts with, so the check runs
 * `readPlugin` in a child process under an Estonian locale, which puts `z`
 * before `t`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunnerAsync } from '@osdlc/command-seam'
import { describe, expect, test } from 'vitest'

import { compareNames } from '../src/collate.ts'

const DERIVE = new URL('../src/model/derive.ts', import.meta.url).href

describe('compareNames', () => {
  test('letters without regard to case first, then punctuation before letters', () => {
    expect(['b', 'A', 'a', '_x', 'B'].sort(compareNames)).toEqual(['_x', 'a', 'A', 'b', 'B'])
  })

  test('two names the locale holds equal have one order, whichever comes first', () => {
    const [composed, decomposed] = ['\u00e9', 'e\u0301'] as const
    expect(composed.localeCompare(decomposed, 'en')).toBe(0)
    expect([composed, decomposed].sort(compareNames)).toEqual([decomposed, composed])
    expect([decomposed, composed].sort(compareNames)).toEqual([decomposed, composed])
  })

  // Node on Windows takes its locale from the system, not from the environment.
  test.skipIf(process.platform === 'win32')('is the same under another locale', async () => {
    const root = mkdtempSync(join(tmpdir(), 'detect-harness-locale-'))
    try {
      for (const name of ['t', 'z']) {
        mkdirSync(join(root, 'skills', name), { recursive: true })
        writeFileSync(join(root, 'skills', name, 'SKILL.md'), `# ${name}\n`)
      }
      const script = `
        const { readPlugin } = await import(${JSON.stringify(DERIVE)})
        const names = readPlugin(process.argv[1]).capabilities.map((c) => c.name)
        console.log(JSON.stringify([Intl.Collator().resolvedOptions().locale, names]))`
      const res = await spawnRunnerAsync(process.execPath).run(
        ['--input-type=module', '--eval', script, root],
        { cwd: root, env: { ...process.env, LC_ALL: 'et_EE.UTF-8' } },
      )
      expect(res).toMatchObject({ exitCode: 0 })
      expect(JSON.parse(res.stdout)).toEqual(['et-EE', ['t', 'z']])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
