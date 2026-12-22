/**
 * When a write fails and its temp file cannot be removed either, the caller
 * gets the error that failed the write, not the one from the cleanup. The
 * rename and the removal are made to fail, since no test can make a real
 * directory refuse them at the right moment.
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { atomicWrite, atomicWriteAsync } from '../src/index.ts'

const failure = (syscall: string) =>
  Object.assign(new Error(`EACCES: ${syscall}`), { code: 'EACCES', syscall })

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  renameSync: () => {
    throw failure('rename')
  },
  rmSync: () => {
    throw failure('unlink')
  },
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rename: async () => {
    throw failure('rename')
  },
  rm: async () => {
    throw failure('unlink')
  },
}))

const { rmSync } = await vi.importActual<typeof import('node:fs')>('node:fs')

let target: string
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'etag-write-cleanup-'))
  target = join(root, 'x.md')
  fs.writeFileSync(target, 'old')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('atomicWrite throws the error that failed the write', () => {
  expect(() => atomicWrite(target, 'new')).toThrow(expect.objectContaining({ syscall: 'rename' }))
  expect(fs.readFileSync(target, 'utf8')).toBe('old')
})

test('atomicWriteAsync rejects with the error that failed the write', async () => {
  await expect(atomicWriteAsync(target, 'new')).rejects.toMatchObject({ syscall: 'rename' })
  expect(fs.readFileSync(target, 'utf8')).toBe('old')
})
