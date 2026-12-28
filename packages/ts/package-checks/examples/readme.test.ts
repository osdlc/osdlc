/**
 * The README's examples, run through the package name: the settings, the
 * shape checks as data, the API comparison, and the affected picks.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import {
  apiBreaks,
  OSDLC,
  pick,
  pickCrates,
  readConfig,
  shapeRs,
  shapeTs,
} from '@osdlc/package-checks'

test('settings override osdlc rules', () => {
  const settings = readConfig({
    configPackages: ['tsconfig', 'prettier-config'],
    shared: ['^scripts/'],
  })
  expect(settings.license).toBe('MIT OR Apache-2.0')
  expect(settings.configPackages).toEqual(['tsconfig', 'prettier-config'])
})

test('the shape checks take data', () => {
  expect(shapeTs.authorProblems({ author: 'someone' })).toEqual([
    'author is "someone"; set "author": "sksizer"',
  ])
  expect(shapeTs.authorProblems({ author: 'someone' }, null)).toEqual([])
  expect(shapeRs.changelogProblems('# Changelog\n')).toEqual([])
})

test('a pull request picks the packages it changed and their dependents', () => {
  const manifests = new Map([
    ['packages/ts/lib', { name: '@acme/lib' }],
    ['packages/ts/app', { name: '@acme/app', dependencies: { '@acme/lib': 'workspace:^' } }],
  ])
  const files = ['packages/ts/lib/src/index.ts']
  expect(pick({ event: 'pull_request', files, manifests, settings: OSDLC })).toEqual([
    'packages/ts/app',
    'packages/ts/lib',
  ])
})

test('the breaking changes between two built packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'package-checks-readme-'))
  const lib = (dir: string, dts: string) => {
    mkdirSync(join(root, dir, 'dist'), { recursive: true })
    writeFileSync(
      join(root, dir, 'package.json'),
      JSON.stringify({
        name: '@acme/lib',
        type: 'module',
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
      }),
    )
    writeFileSync(join(root, dir, 'dist', 'index.d.ts'), dts)
    return join(root, dir)
  }
  try {
    const released = lib('released', 'export interface Options { retries?: number }\n')
    const built = lib('built', 'export interface Options { retries: number }\n')
    expect(apiBreaks(released, built)).toEqual(['@acme/lib: Options.retries is now required'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a pull request picks the crates it changed and their dependents', () => {
  const crates = new Map([
    ['packages/rust/lib', { name: 'lib', dependsOn: [], inherits: [] }],
    ['packages/rust/app', { name: 'app', dependsOn: ['packages/rust/lib'], inherits: [] }],
    ['packages/rust/other', { name: 'other', dependsOn: [], inherits: [] }],
  ])
  const files = ['packages/rust/lib/src/lib.rs']
  expect(pickCrates({ event: 'pull_request', files, crates, settings: OSDLC })).toEqual({
    all: false,
    crates: ['app', 'lib'],
  })
})
