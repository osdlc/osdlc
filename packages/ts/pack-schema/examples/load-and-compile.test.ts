// Read a pack, resolve it into one model and look things up in it.
import { expect, test } from 'vitest'
import {
  ANY_KIND,
  BUILTIN_TYPES,
  compile,
  enumValues,
  findKind,
  fits,
  loadPack,
  localName,
  mustCompile,
  nodeResolver,
  refSpec,
  type AliasDef,
  type CompileResult,
  type Constraints,
  type DocumentSpec,
  type EnumDef,
  type EnumValue,
  type Ir,
  type KindDecl,
  type KindDef,
  type Links,
  type LoadOptions,
  type LoadResult,
  type Pack,
  type Prop,
  type RecordDecl,
  type RecordDef,
  type RelationDecl,
  type RelationDef,
  type Resolver,
  type Rule,
  type Scalar,
  type SchemaError,
  type Section,
  type Spec,
  type Where,
} from '@osdlc/pack-schema'
import { writeNotesPack } from './notes.ts'

test('loadPack reads a pack, and compile resolves it into one model', () => {
  const options: LoadOptions = { paths: {} }
  const loaded: LoadResult = loadPack(writeNotesPack(), options)
  expect(loaded.errors).toEqual([])
  const pack: Pack = loaded.pack!

  const result: CompileResult = compile(loaded.packs)
  const errors: SchemaError[] = result.errors
  expect(errors).toEqual([])
  const ir: Ir = result.ir
  expect(Object.keys(ir.kinds)).toEqual(['notes.note'])
  expect(pack.pack).toBe('notes')
  expect(mustCompile(loaded.packs).kinds['notes.note']).toBeDefined()
})

test('errors come back as values, not exceptions', () => {
  const bad: Pack = { ...loadPack(writeNotesPack()).pack!, requires: { missing: '^1.0.0' } }
  const { errors } = compile([bad])
  expect(errors.length).toBeGreaterThan(0)
  expect(() => mustCompile([bad])).toThrow()
})

test('a pack is found by id, then by Node resolution', () => {
  const none: Resolver = () => undefined
  expect(none('base', '^0.1.0', '/somewhere')).toBeUndefined()
  expect(nodeResolver('no-such-pack', '^0.1.0', process.cwd())).toBeUndefined()
})

test('the model holds kinds, records, aliases, enums and relations', () => {
  const ir = mustCompile(loadPack(writeNotesPack()).packs)

  const kind: KindDef = findKind(ir, 'note')!
  expect(kind.name).toBe('notes.note')
  const links: Links = kind.document.links
  expect(links).toBe('wikilink')
  const record: RecordDef = kind
  expect(Object.keys(record.props)).toEqual(['type', 'id', 'state', 'about', 'closed_on'])

  const stateEnum: EnumDef = ir.enums['notes.NoteState']!
  expect(enumValues(ir, 'notes.NoteState')).toEqual(['open', 'closed'])
  expect(stateEnum.values.map((v: EnumValue) => v.value)).toEqual(['open', 'closed'])

  const relation: RelationDef = ir.relations['notes.cites']!
  expect(relation.inverse).toBe('cited_by')
  expect(fits(relation.to, 'notes.note')).toBe(true)
  expect(fits([ANY_KIND], 'notes.anything')).toBe(true)
  expect(localName('notes.note')).toBe('note')

  const about: Prop = kind.props.about!
  const target: Spec | undefined = refSpec(ir, about)
  expect(target?.ref).toEqual(['notes.note'])
  const alias: AliasDef | undefined = Object.values(ir.types).find(
    (t): t is AliasDef => 'spec' in t,
  )
  expect(alias).toBeUndefined()
  expect(BUILTIN_TYPES).toEqual(['string', 'integer', 'number', 'boolean'])
})

test('the pack format types describe what a pack declares', () => {
  const pack = loadPack(writeNotesPack()).pack!
  const decl: KindDecl = pack.kinds.note!
  const record: RecordDecl = decl
  const rule: Rule = record.rules![0]!
  const where: Where = (rule as { requiredWhen: { where: Where } }).requiredWhen.where
  const closed: Scalar | Scalar[] = where.state!
  const constraints: Constraints = { pattern: '^N-[0-9]{4}$' }
  const document: DocumentSpec = decl.document!
  const section: Section = { name: 'Summary' }
  const relation: RelationDecl = pack.relations.cites!
  expect([closed, constraints.pattern, document.folder, section.name, relation.from]).toEqual([
    'closed',
    '^N-[0-9]{4}$',
    'notes',
    'Summary',
    ['notes.note'],
  ])
})
