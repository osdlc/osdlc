/**
 * The README's plugin example (`scratch-plugin.ts`), written with
 * `@osdlc/workstation-cleaner/plugin` alone, keeps the contract on a folder
 * where it finds something.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { pluginKit } from '@osdlc/workstation-cleaner/plugin'
import { contractSuite, fakeContext, tempHome } from '@osdlc/workstation-cleaner/testing'

import scratch from './scratch-plugin.ts'

test("the README's plugin keeps the contract", async () => {
  const home = tempHome()
  try {
    const dir = join(home.home, '.scratch')
    mkdirSync(join(dir, 'out'), { recursive: true })
    writeFileSync(join(dir, 'out', 'a.bin'), 'x')
    const plugin = scratch.create({
      settings: scratch.settings.parse({ dir }),
      env: home.env,
      kit: pluginKit(scratch.name, { env: home.env }),
    })
    expect(await contractSuite(plugin, { cwd: home.home })).toEqual([])
  } finally {
    home.cleanup()
  }
})

test("the README's plugin needs an out folder and an absolute dir", async () => {
  const home = tempHome()
  try {
    const plugin = scratch.create({
      settings: scratch.settings.parse({ dir: home.home }),
      env: home.env,
      kit: pluginKit(scratch.name, { env: home.env }),
    })
    expect(await plugin.discover?.(fakeContext({ cwd: home.home }))).toEqual([])
    expect(scratch.settings.safeParse({ dir: '~/scratch' }).success).toBe(false)
  } finally {
    home.cleanup()
  }
})
