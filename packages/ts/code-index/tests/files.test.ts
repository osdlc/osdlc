import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AsyncGit } from '@osdlc/typed-git/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listFiles } from '../src/files.ts'

let root: string

function write(rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'code-index-files-'))
  write('src/a.ts', 'export const a = 1\n')
  write('src/deep/b.ts', 'export const b = 2\n')
  write('node_modules/dep/index.js', 'module.exports = 1\n')
  write('dist/out.js', 'built\n')
  write('target/debug/x', 'built\n')
  symlinkSync(join(root, 'src'), join(root, 'link'))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('listFiles', () => {
  it('walks outside a checkout, skipping build directories and not following symlinks', async () => {
    expect(await listFiles(root)).toEqual({
      source: 'walk',
      paths: ['link', 'src/a.ts', 'src/deep/b.ts'],
    })
  })

  it('lists tracked files in a checkout, relative to the root asked for', async () => {
    const git = new AsyncGit(root)
    await git.init()
    await git.add(['src', 'node_modules/dep/index.js'])
    // A tracked file under node_modules is listed: git, not the skip list, decides.
    expect(await listFiles(root)).toEqual({
      source: 'git',
      paths: ['node_modules/dep/index.js', 'src/a.ts', 'src/deep/b.ts'],
    })
    expect(await listFiles(join(root, 'src'))).toEqual({
      source: 'git',
      paths: ['a.ts', 'deep/b.ts'],
    })
  })
})
