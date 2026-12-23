// Turn a pack into TypeScript types, JSON Schema and a corpus-schema profile.
import { expect, test } from 'vitest'
import {
  CORPUS_SCHEMA_VERSION,
  emitCorpusProfile,
  emitJsonSchema,
  emitTypes,
  folderOf,
  loadPack,
  mustCompile,
  type CorpusProfile,
  type CorpusProfileOptions,
  type JsonSchema,
  type JsonSchemaOptions,
} from '@osdlc/pack-schema'
import { writeNotesPack } from './notes.ts'

const ir = mustCompile(loadPack(writeNotesPack()).packs)

test('emitTypes writes TypeScript source for the pack', () => {
  const source: string = emitTypes(ir, 'notes')
  expect(source).toContain('export interface Note')
})

test('emitJsonSchema writes JSON Schema 2020-12 for one kind', () => {
  const options: JsonSchemaOptions = { defaults: false }
  const schema: JsonSchema = emitJsonSchema(ir, 'notes.note', options)
  expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
  expect(JSON.stringify(schema)).not.toContain('"default"')
})

test('emitCorpusProfile writes the files of a corpus-schema profile', () => {
  const options: CorpusProfileOptions = { inline: true }
  const profile: CorpusProfile = emitCorpusProfile(ir, 'notes', options)
  expect(Object.keys(profile).sort()).toEqual([
    'README.md',
    '_schema/notes/notes.schema.json',
    'notes.corpus-schema.md',
  ])
  expect(profile['notes.corpus-schema.md']).toContain(`corpus-schema: ${CORPUS_SCHEMA_VERSION}`)
  expect(folderOf(ir.kinds['notes.note']!)).toBe('notes')
})
