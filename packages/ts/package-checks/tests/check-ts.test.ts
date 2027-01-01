import { strict as assert } from 'node:assert'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { test, vi } from 'vitest'

import { checkTsPackages, OSDLC, packageDirs } from '@osdlc/package-checks'

test('a package named by a relative root and folder matches its listed copy', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'package-checks-dirs-')))
  try {
    for (const name of ['a', 'b']) {
      mkdirSync(join(root, 'libs', name), { recursive: true })
      writeFileSync(join(root, 'libs', name, 'package.json'), '{}')
    }
    mkdirSync(join(root, 'libs', 'not-a-package'))
    const settings = { ...OSDLC, tsDir: 'libs' }
    const rel = relative(process.cwd(), root)
    const { all, picked } = packageDirs(rel, ['libs/a', './libs/a/'], settings)
    assert.deepEqual(all, [join(root, 'libs/a'), join(root, 'libs/b')])
    assert.deepEqual(picked, [join(root, 'libs/a')])
    assert.deepEqual(packageDirs(root, [], settings).picked, all)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkTsPackages checks a Nuxt layer against the layer shape', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'package-checks-layer-')))
  try {
    const dir = join(root, 'packages', 'nuxt-layer')
    cpSync(fileURLToPath(new URL('./fixtures/nuxt-layer', import.meta.url)), dir, {
      recursive: true,
    })
    const settings = { ...OSDLC, rootLintConfig: null, nuxtLayers: ['nuxt-layer'] }
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      assert.equal(checkTsPackages(root, [], { ...settings, tsDir: 'packages' }), 0)
      // Its guide pages are read from disk, and one without a title fails it.
      const page = join(dir, 'docs', 'guide', 'start.md')
      mkdirSync(join(dir, 'docs', 'guide'), { recursive: true })
      writeFileSync(page, '# Start\n')
      const noTitle = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      assert.equal(checkTsPackages(root, [], { ...settings, tsDir: 'packages' }), 1)
      assert.match(String(noTitle.mock.calls[0]?.[0]), /docs\/guide\/start\.md has no title/)
      writeFileSync(page, '---\ntitle: Start\n---\n')
      assert.equal(checkTsPackages(root, [], { ...settings, tsDir: 'packages' }), 0)
      noTitle.mockRestore()
      // The same folder as a library fails: no dist, no src, no smoke.mjs.
      const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      assert.equal(checkTsPackages(root, [], { ...settings, tsDir: 'packages', nuxtLayers: [] }), 1)
      assert.match(String(err.mock.calls[0]?.[0]), /not in the shared shape|FAILED/)
      // A package that is not checked and does not pack is named, and fails nothing.
      err.mockClear()
      mkdirSync(join(root, 'packages', 'broken'))
      writeFileSync(join(root, 'packages', 'broken', 'package.json'), '{')
      assert.equal(
        checkTsPackages(root, ['packages/nuxt-layer'], { ...settings, tsDir: 'packages' }),
        0,
      )
      assert.equal(err.mock.calls.length, 1)
      assert.match(
        String(err.mock.calls[0]?.[0]),
        /^not packed, .* from npm: packages[\\/]broken: /,
      )
    } finally {
      vi.restoreAllMocks()
      void log
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
