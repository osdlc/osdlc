// Write a pack's generated files, and check that they are up to date.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
  build,
  buildCorpus,
  type BuildFile,
  type BuildOptions,
  type BuildResult,
  type CorpusBuildOptions,
} from '@osdlc/pack-schema'
import { writeNotesPack } from './notes.ts'

test('build writes generated/, and a check reports what is out of date', () => {
  const dir = writeNotesPack()
  const written: BuildResult = build(dir)
  expect(written.errors).toEqual([])
  const files: BuildFile[] = written.files
  expect(files.map((f) => f.path).sort()).toEqual([
    'generated/index.ts',
    'generated/pack.json',
    'generated/packs.ts',
    'generated/schema/note.schema.json',
    'generated/types.ts',
  ])
  expect(files.every((f) => f.status === 'written')).toBe(true)

  const options: BuildOptions = { check: true }
  expect(build(dir, options).files.every((f) => f.status === 'unchanged')).toBe(true)
})

test('buildCorpus writes the corpus-schema profile of a pack', () => {
  const dir = writeNotesPack()
  const out = join(mkdtempSync(join(tmpdir(), 'pack-schema-profile-')), 'profile')
  const options: CorpusBuildOptions = { inline: true }
  const result = buildCorpus(dir, out, options)
  expect(result.errors).toEqual([])
  expect(existsSync(join(out, 'notes.corpus-schema.md'))).toBe(true)
  expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain('notes')
})
