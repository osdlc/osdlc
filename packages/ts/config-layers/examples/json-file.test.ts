/** Edit one setting of a JSON config file whose path the tool was given. */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, expect, test } from 'vitest'
import { z } from 'zod'

import { envVars, machineConfigFile, setPath, unsetPath } from '@osdlc/config-layers'

const schema = z.strictObject({
  repos: z.array(z.string()).default([]),
  checkout: z.strictObject({ layout: z.string().optional() }).prefault({}),
})
const vendorDirs = { vendor: 'com.example', envVars: envVars('EXAMPLE') }
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'config-layers-json-')))
const file = join(root, 'config.json')
afterAll(() => rmSync(root, { recursive: true, force: true }))

const old = '{\n    "repos": ["~/dev"]\n}\n'
writeFileSync(file, old)

// #region machine-json
const machine = machineConfigFile({ tool: 'tooly', schema, vendorDirs, path: file })
const seen = machine.read()
const before = seen?.text.trim() ? seen.text : '{}\n'
const text = setPath(before, ['checkout', 'layout'], '{dev}/{repo}')
machine.write(text, { etag: seen?.etag ?? null })
// #endregion machine-json

test('the file keeps its own layout, and the edit can be taken back', () => {
  expect(readFileSync(file, 'utf8')).toBe(
    '{\n    "repos": ["~/dev"],\n    "checkout": {\n        "layout": "{dev}/{repo}"\n    }\n}\n',
  )
  expect(unsetPath(text, ['checkout', 'layout'])).toBe(old)
})
