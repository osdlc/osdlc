// The corpus-schema profile of a pack: what each type folder holds, how refs become x-ref,
// and that every emitted type accepts what the pack's validator accepts.
// oxlint-disable unicorn/no-thenable -- JSON Schema's if/then keywords, not promises.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runApp } from '@osdlc/cli-tool/testing'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { app } from '../src/app.ts'
import {
  buildCorpus,
  createValidator,
  emitCorpusProfile,
  type CorpusProfileOptions,
  type Ir,
  type JsonSchema,
} from '../src/index.ts'
import { outOfDate } from '../src/build.ts'
import { CASES } from './cases.ts'
import { ajv, fixtureIr, loadTree, PATHS, tree } from './helpers.ts'

/** ajv with corpus-schema's keywords registered, as a corpus-schema validator reads a type. */
function corpusAjv() {
  const a = ajv()
  for (const keyword of ['x-ref', 'x-ref-form', 'x-id-pattern', 'x-extends', 'x-record-file'])
    a.addKeyword({ keyword })
  return a
}

const PACKS = {
  'base/pack.yaml': `pack: base
version: 0.1.0
kinds:
  note:
    description: A note.
    strict: true
    props:
      id: { type: string, pattern: '^N-[0-9]{4}$', required: true, description: The id. }
      state: { enum: [open, closed], default: open }
      parent: { ref: note, nullable: true, default: null }
      see: { list: { ref: [note, package] } }
      mentions: { list: { ref: '*' } }
      owner: { ref: package }
      by_name: { map: { ref: note } }
    rules:
      - requiredWhen: { prop: parent, where: { state: closed } }
    document: { type: note, folder: notes, recordFile: README.md, links: wikilink }
  package:
    props:
      id: { type: string, pattern: '^pkg-[a-z]+$', required: true }
`,
  'acme/pack.yaml': `pack: acme
version: 0.2.0
requires: { base: ^0.1.0 }
aliases:
  NoteRef: { ref: note }
kinds:
  task:
    props:
      id: { type: string, pattern: '^T-[0-9]{4}$', required: true }
      about: { type: NoteRef }
      notes: { list: { type: NoteRef } }
      blocks: { list: { ref: [task, note] } }
    document: { type: task, folder: tasks }
  plain:
    props:
      title: { type: string }
    document: { type: plain }
`,
}

function profileOf(id: 'base' | 'acme', options?: CorpusProfileOptions) {
  const r = loadTree(PACKS, id)
  expect(r.errors).toEqual([])
  return emitCorpusProfile(r.ir!, id, options)
}

const schemaOf = (files: Record<string, string>, folder: string) =>
  JSON.parse(files[`${folder}/${folder}.schema.json`]!) as JsonSchema & {
    properties: Record<string, JsonSchema & { items?: JsonSchema }>
  }

describe('emitCorpusProfile', () => {
  it('writes a root file, a README and one type folder per kind with a document binding', () => {
    const files = profileOf('base')
    expect(Object.keys(files)).toEqual([
      'README.md',
      'base.corpus-schema.md',
      'notes/notes.schema.json',
    ])
    expect(files['base.corpus-schema.md']).toMatch(/^---\ncorpus-schema: 0\nlevel: 2\n---\n/)
    expect(files['README.md']).toContain('and body sections. The pack holds those.')
  })

  it('names a folder by document.folder, else by document.type', () => {
    expect(Object.keys(profileOf('acme'))).toEqual([
      'README.md',
      'acme.corpus-schema.md',
      'plain/plain.schema.json',
      'tasks/tasks.schema.json',
    ])
  })

  it('extends the profile of each pack the pack requires, under its id', () => {
    const root = profileOf('acme')['acme.corpus-schema.md']!
    const data = parse(root.split('---\n')[1]!) as Record<string, unknown>
    expect(data).toEqual({
      'corpus-schema': 0,
      level: 2,
      extends: { base: '@osdlc/corpus-profile-base' },
    })
    const named = profileOf('acme', { parent: (id) => `./${id}` })['acme.corpus-schema.md']!
    expect(named).toContain('base: ./base')
  })

  it('gives the id pattern as x-id-pattern, which corpus-schema 0.3 cuts the id by', () => {
    const s = schemaOf(profileOf('base'), 'notes')
    expect(s['x-id-pattern']).toBe('^N-[0-9]{4}$')
    const ids = new RegExp(s['x-id-pattern'] as string, 'u')
    expect(['N-0001', 'N-0001-a-slug', 'N-1'].map((n) => ids.test(n))).toEqual([true, false, false])
    expect(schemaOf(profileOf('acme'), 'plain')['x-id-pattern']).toBeUndefined()
  })

  it('gives document.recordFile as x-record-file', () => {
    const files = profileOf('base')
    expect(schemaOf(files, 'notes')['x-record-file']).toBe('README.md')
    expect(files['README.md']).toContain('| `README.md` |')
    expect(schemaOf(profileOf('acme'), 'tasks')).not.toHaveProperty('x-record-file')
    expect(profileOf('acme')['README.md']).not.toContain('x-record-file')
  })

  it('rejects a recordFile that is not a plain .md, .yaml or .json file name', () => {
    for (const bad of ['a/README.md', 'README.txt', '.md']) {
      const r = loadTree(
        {
          'a/pack.yaml': `pack: a\nversion: 0.1.0\nkinds:\n  x: { props: {}, document: { recordFile: '${bad}' } }\n`,
        },
        'a',
      )
      expect(r.errors).toEqual([
        expect.objectContaining({
          path: 'kinds.x.document.recordFile',
          message: 'not a file name ending .md, .yaml or .json',
        }),
      ])
    }
  })

  it('drops defaults and descriptions, closes a strict kind and keeps rules as if/then', () => {
    const s = schemaOf(profileOf('base'), 'notes')
    expect(JSON.stringify(s)).not.toMatch(/"default"|"description"/)
    expect(s.additionalProperties).toBe(false)
    expect(s.allOf).toEqual([
      {
        if: { properties: { state: { const: 'closed' } }, required: ['state'] },
        then: { required: ['parent'] },
      },
    ])
    expect(schemaOf(profileOf('acme'), 'tasks').additionalProperties).toBeUndefined()
  })

  it('writes a ref as x-ref to its type, with x-ref-form, beside its pattern', () => {
    const p = schemaOf(profileOf('base'), 'notes').properties
    expect(p.parent).toEqual({
      anyOf: [{ type: 'string', pattern: expect.stringMatching(/^\^\\\[\\\[/) }, { type: 'null' }],
      'x-ref': 'notes',
      'x-ref-form': 'wikilink',
    })
  })

  it('leaves x-ref off a ref no type holds: a kind with no binding, any kind, a map value', () => {
    const p = schemaOf(profileOf('base'), 'notes').properties
    expect(p.see!.items).not.toHaveProperty('x-ref') // package has no document binding
    expect(p.owner).not.toHaveProperty('x-ref')
    expect(p.mentions!.items).not.toHaveProperty('x-ref')
    expect(JSON.stringify(p.by_name)).not.toContain('x-ref')
  })

  it('names a required pack’s type with its prefix, lists several, and reads through aliases', () => {
    const p = schemaOf(profileOf('acme'), 'tasks').properties
    expect(p.about).toMatchObject({ $ref: '#/$defs/acme.NoteRef', 'x-ref': 'base/notes' })
    expect(p.notes!.items).toMatchObject({ 'x-ref': 'base/notes', 'x-ref-form': 'id' })
    expect(p.blocks!.items).toMatchObject({ 'x-ref': ['tasks', 'base/notes'] })
  })

  it('inline: holds the required packs’ types, extends nothing and names every type locally', () => {
    const files = profileOf('acme', { inline: true })
    expect(Object.keys(files)).toEqual([
      'README.md',
      'acme.corpus-schema.md',
      'notes/notes.schema.json',
      'plain/plain.schema.json',
      'tasks/tasks.schema.json',
    ])
    expect(files['acme.corpus-schema.md']).not.toContain('extends')
    expect(schemaOf(files, 'tasks').properties.blocks!.items).toMatchObject({
      'x-ref': ['tasks', 'notes'],
    })
  })

  it('refuses two kinds that keep their documents in one folder', () => {
    const r = loadTree(
      {
        'a/pack.yaml':
          'pack: a\nversion: 0.1.0\nkinds:\n  x: { props: {}, document: { type: x, folder: f } }\n  y: { props: {}, document: { type: y, folder: f } }\n',
      },
      'a',
    )
    expect(() => emitCorpusProfile(r.ir!, 'a')).toThrow(
      'a.x and a.y both keep their documents in f/',
    )
  })

  it('rejects a folder that is not a plain name', () => {
    const r = loadTree(
      {
        'a/pack.yaml':
          "pack: a\nversion: 0.1.0\nkinds:\n  x: { props: {}, document: { folder: 'a/b' } }\n",
      },
      'a',
    )
    expect(r.errors).toEqual([
      expect.objectContaining({
        path: 'kinds.x.document.folder',
        message: 'not a valid folder name',
      }),
    ])
  })
})

/** The fixture packs with a folder for every kind, so each case's kind is a type. */
function everyKindBound(): Ir {
  const ir = structuredClone(fixtureIr())
  for (const k of Object.values(ir.kinds))
    k.document = { ...k.document, folder: k.name.split('.')[1]! }
  return ir
}

describe('the profile against the validator', () => {
  const ir = everyKindBound()
  const validate = createValidator(ir)
  const files = {
    ...emitCorpusProfile(ir, 'acme', { inline: true }),
    ...emitCorpusProfile(ir, 'intent'),
  }
  const a = corpusAjv()
  const check = (kind: string) => {
    const folder = kind.split('.').at(-1)!
    return (
      a.getSchema(folder) ?? (a.addSchema(schemaOf(files, folder), folder), a.getSchema(folder)!)
    )
  }

  it.each(CASES)('agrees with the validator — $kind: $name', ({ kind, value, rule }) => {
    const c = check(kind)
    expect(c(value), JSON.stringify(c.errors)).toBe(rule === undefined)
    expect(validate(kind, value).ok).toBe(rule === undefined)
  })

  it.each(
    CASES.filter(
      (c) => c.rule === undefined && typeof (c.value as { id?: unknown }).id === 'string',
    ),
  )('names a valid id’s file — $kind: $name', ({ kind, value }) => {
    const pattern = schemaOf(files, kind.split('.').at(-1)!)['x-id-pattern'] as string
    expect(new RegExp(pattern, 'u').test((value as { id: string }).id)).toBe(true)
  })
})

describe('buildCorpus and pack-schema corpus', () => {
  it('writes the profile, reports drift, missing and stale files on check, and removes stale ones', () => {
    const out = join(tree({}), 'profile')
    expect(buildCorpus(PATHS.intent, out).files.every((f) => f.status === 'written')).toBe(true)
    expect(outOfDate(buildCorpus(PATHS.intent, out, { check: true }))).toBe(false)
    writeFileSync(join(out, 'README.md'), 'edited\n')
    writeFileSync(join(out, 'principle', 'extra.schema.json'), '{}\n')
    const check = buildCorpus(PATHS.intent, out, { check: true })
    expect(check.files.filter((f) => f.status !== 'unchanged')).toEqual([
      { path: 'README.md', status: 'drift' },
      { path: 'principle/extra.schema.json', status: 'stale' },
    ])
    buildCorpus(PATHS.intent, out)
    expect(existsSync(join(out, 'principle', 'extra.schema.json'))).toBe(false)
    expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain('# The intent profile')
  })

  it('removes only files with the shape of one the build writes, and leaves the rest', () => {
    const out = join(tree({}), 'profile')
    buildCorpus(PATHS.intent, out)
    const mine = [
      ['principle', 'notes.md'],
      ['principle', 'keep.json'],
      ['principle', 'P-1.md'],
      ['own-notes.txt'],
      ['other', 'a.md'],
    ]
    mkdirSync(join(out, 'other'))
    for (const p of mine) writeFileSync(join(out, ...p), 'mine\n')
    const r = buildCorpus(PATHS.intent, out)
    expect(r.files.filter((f) => f.status === 'removed')).toEqual([])
    for (const p of mine) expect(readFileSync(join(out, ...p), 'utf8')).toBe('mine\n')
    const stale = buildCorpus(PATHS.intent, out, { check: true })
    expect(stale.files.filter((f) => f.status !== 'unchanged')).toEqual([])
  })

  it('removes a type folder the profile no longer holds', () => {
    const out = join(tree({}), 'profile')
    buildCorpus(PATHS.intent, out)
    mkdirSync(join(out, 'gone'))
    writeFileSync(join(out, 'gone', 'gone.schema.json'), '{}\n')
    expect(buildCorpus(PATHS.intent, out).files).toContainEqual({
      path: 'gone/gone.schema.json',
      status: 'removed',
    })
    expect(existsSync(join(out, 'gone'))).toBe(false)
  })

  it('refuses a folder that holds the pack, or files and no <name>.corpus-schema.* root file', () => {
    const root = tree({})
    const dir = join(root, 'intent')
    cpSync(PATHS.intent, dir, { recursive: true })
    for (const out of [dir, root]) {
      const r = buildCorpus(dir, out)
      expect(r.errors.map((e) => e.message)).toEqual([
        'the profile folder holds the pack, and a build would write into it',
      ])
      expect(r.files).toEqual([])
    }
    const other = join(root, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'notes.md'), 'mine\n')
    expect(buildCorpus(dir, other).errors.map((e) => e.message)).toEqual([
      'the profile folder holds files and no <name>.corpus-schema.* root file, so it is not a profile',
    ])
    expect(readFileSync(join(other, 'notes.md'), 'utf8')).toBe('mine\n')
    expect(existsSync(join(dir, 'pack.yaml'))).toBe(true)
  })

  it('exits 1 on drift under --check, and inlines the required packs', async () => {
    const root = tree({})
    const dir = join(root, 'acme')
    cpSync(PATHS.acme, dir, { recursive: true })
    const args = ['corpus', dir, '--pack', `base=${PATHS.base}`, '--out', join(root, 'p')]
    expect((await runApp(app, [...args, '--check'])).exit).toBe(1)
    expect((await runApp(app, args)).exit).toBe(0)
    expect((await runApp(app, [...args, '--check'])).out).toContain('up to date')
    const inline = await runApp(app, [...args, '--inline', '--links', 'id'])
    expect(inline.exit).toBe(0)
    expect(readFileSync(join(root, 'p', 'acme.corpus-schema.md'), 'utf8')).not.toContain('extends')
    expect(readFileSync(join(root, 'p', 'README.md'), 'utf8')).toContain('the acme and base packs')
  })
})
