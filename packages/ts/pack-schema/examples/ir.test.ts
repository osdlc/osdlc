// The `./ir` entry reads a pack's names and refs without the compiler or any Node code, so a
// browser bundle can use it.
import { expect, test } from 'vitest'
import { loadPack, mustCompile } from '@osdlc/pack-schema'
import {
  enumValues,
  findKind,
  fits,
  localName,
  refSpec,
  type AliasDef,
  type EnumDef,
  type Ir,
  type KindDef,
  type Links,
  type RecordDef,
  type RelationDef,
} from '@osdlc/pack-schema/ir'
import { writeNotesPack } from './notes.ts'

test('look up kinds, enums, refs and relations in a compiled model', () => {
  const ir: Ir = mustCompile(loadPack(writeNotesPack()).packs)

  const kind: KindDef | undefined = findKind(ir, 'note')
  expect(localName(kind!.name)).toBe('note')
  const record: RecordDef = kind!
  const links: Links = kind!.document.links
  expect([Object.keys(record.props).length, links]).toEqual([5, 'wikilink'])

  const states: EnumDef = ir.enums['notes.NoteState']!
  expect(states.values).toHaveLength(2)
  expect(enumValues(ir, 'notes.NoteState')).toEqual(['open', 'closed'])

  const relation: RelationDef = ir.relations['notes.cites']!
  expect(fits(relation.from, 'notes.note')).toBe(true)
  expect(refSpec(ir, record.props.about!)?.ref).toEqual(['notes.note'])

  const aliases: AliasDef[] = Object.values(ir.types).filter((t): t is AliasDef => 'spec' in t)
  expect(aliases).toEqual([])
})
