import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test } from 'vitest'

import { loadConfig, OSDLC, pick, readConfig, readWorkspace } from '@osdlc/package-checks'

test('no settings file gives osdlc rules', () => {
  assert.deepEqual(readConfig(undefined), OSDLC)
})

test('a settings file overrides only the keys it names', () => {
  const c = readConfig({ configPackages: ['tsconfig'], author: null, scope: '@acme' })
  assert.deepEqual(c.configPackages, ['tsconfig'])
  assert.equal(c.author, null)
  assert.equal(c.scope, '@acme')
  assert.equal(c.license, OSDLC.license)
})

test('unknown keys and wrong types are refused, each named', () => {
  assert.throws(
    () => readConfig({ licence: 'MIT', catalog: 'yes' }),
    (e: Error) => {
      assert.equal(
        e.message,
        'package-checks.json: unknown key licence\npackage-checks.json: catalog has the wrong type',
      )
      return true
    },
  )
  assert.throws(() => readConfig({ shared: ['('] }), /shared has the wrong type/)
  assert.throws(() => readConfig({ rustShared: ['('] }), /rustShared has the wrong type/)
  assert.throws(() => readConfig({ rustTooling: 'checks' }), /rustTooling has the wrong type/)
  assert.throws(() => readConfig({ rustReads: { 'a/': 'crate' } }), /rustReads has the wrong type/)
  assert.deepEqual(readConfig({ rustReads: { 'a/': ['crate'] } }).rustReads, { 'a/': ['crate'] })
  assert.throws(() => readConfig({ scope: 'osdlc' }), /scope has the wrong type/)
  assert.throws(() => readConfig([]), /is not an object/)
})

test('a key named after an Object.prototype member is unknown', () => {
  for (const key of ['toString', 'constructor', '__proto__']) {
    const raw = JSON.parse(`{"${key}": {}}`) as unknown
    assert.throws(() => readConfig(raw), new RegExp(`unknown key ${key}$`))
  }
})

test('loadConfig reads package-checks.json at the root', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-config-'))
  try {
    assert.deepEqual(loadConfig(root), OSDLC)
    writeFileSync(join(root, 'package-checks.json'), JSON.stringify({ tsDir: 'libs' }))
    assert.equal(loadConfig(root).tsDir, 'libs')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a folder setting takes a leading ./ and a trailing slash, and affected still picks', () => {
  const settings = readConfig({
    tsDir: './libs/',
    rustWorkspace: 'crates//',
    families: './suites/families.json',
  })
  assert.equal(settings.tsDir, 'libs')
  assert.equal(settings.rustWorkspace, 'crates')
  assert.equal(settings.families, 'suites/families.json')
  const root = mkdtempSync(join(tmpdir(), 'package-checks-config-'))
  try {
    mkdirSync(join(root, 'libs', 'a'), { recursive: true })
    writeFileSync(join(root, 'libs', 'a', 'package.json'), '{"name":"@x/a"}')
    const manifests = readWorkspace(root, settings)
    const at = (file: string) => pick({ event: 'pull_request', files: [file], manifests, settings })
    assert.deepEqual(at('libs/a/src/index.ts'), ['libs/a'])
    assert.deepEqual(at('crates/a/src/lib.rs'), ['libs/a'])
    assert.deepEqual(at('suites/families.json'), ['libs/a'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
