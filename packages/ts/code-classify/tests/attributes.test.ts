import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunnerAsync } from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { fileRole, readLinguistAttributes } from '../src/index.ts'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'code-classify-attr-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('readLinguistAttributes', () => {
  test('reads set, unset and valued attributes as git applies them', async () => {
    await spawnRunnerAsync('git').run(['init', '-q'], { cwd: root })
    writeFileSync(
      join(root, '.gitattributes'),
      [
        'dist/*.js linguist-generated=true',
        'third/** linguist-vendored',
        'bun.lock -linguist-generated',
        'guide/** linguist-documentation=false',
      ].join('\n'),
    )
    const attrs = await readLinguistAttributes(root, [
      'dist/app.js',
      'third/lib/a.ts',
      'bun.lock',
      'guide/x.md',
      'src/a.ts',
    ])
    expect(Object.fromEntries(attrs)).toEqual({
      'dist/app.js': { generated: true },
      'third/lib/a.ts': { vendored: true },
      'bun.lock': { generated: false },
      'guide/x.md': { documentation: false },
    })
    expect(fileRole('bun.lock', { attributes: attrs.get('bun.lock') }).role).not.toBe('generated')
    expect(fileRole('dist/app.js', { attributes: attrs.get('dist/app.js') }).reason).toBe(
      'gitattributes',
    )
  })

  test('outside a git checkout the result is empty', async () => {
    expect((await readLinguistAttributes(root, ['a.ts'])).size).toBe(0)
  })
})
