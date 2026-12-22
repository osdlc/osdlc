import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { emitZod } from '../src/emit/zod.ts'
import { createValidator, describeWhere } from '../src/index.ts'
import { CASES } from './cases.ts'
import { fixtureIr, loadTree } from './helpers.ts'

const ir = fixtureIr()
const validate = createValidator(ir)
const head = (id: string, more = '') => `pack: ${id}\nversion: 0.1.0\n${more}`
const one = (yaml: string) => loadTree({ 'a/pack.yaml': head('a', yaml) }, 'a').ir!

const note = { id: 'N-0001', title: 'A note', created: '2026-11-07' }
const issues = (s: z.ZodType, v: unknown) =>
  (s.safeParse(v).error?.issues ?? []).map((i) => [i.path.join('.'), i.message])

describe('emitZod', () => {
  it.each(CASES)('agrees with the validator — $kind: $name', ({ kind, value, rule }) => {
    const r = emitZod(ir, kind).safeParse(value)
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(rule === undefined)
  })

  it('fills defaults, in declared order, as the validator does', () => {
    const r = emitZod(ir, 'note').parse(note)
    expect(r).toEqual(validate('note', note).value)
  })

  it('applies default, else optional, then description', () => {
    const shape = emitZod(ir, 'note').shape
    expect(shape.tags).toBeInstanceOf(z.ZodDefault)
    expect(shape.closed_on).toBeInstanceOf(z.ZodOptional)
    expect(shape.title!.description).toBe('The headline.')
    expect(shape.id).toBeInstanceOf(z.ZodString)
  })

  it('writes nullable as a union with null', () => {
    const parent = (emitZod(ir, 'package').shape.parent as z.ZodDefault).unwrap()
    expect(parent).toBeInstanceOf(z.ZodUnion)
    expect((parent as z.ZodUnion).options[1]).toBeInstanceOf(z.ZodNull)
  })

  it("reads date-time as zod's datetime with an offset, and its pattern too", () => {
    const pack = one(
      "kinds:\n  k: { props: { at: { type: string, format: date-time, pattern: 'T10' } } }\n",
    )
    const k = emitZod(pack, 'k')
    expect(k.safeParse({ at: '2026-11-07T10:00:00+01:00' }).success).toBe(true)
    expect(k.safeParse({ at: '2026-11-07T11:00:00+01:00' }).success).toBe(false)
    expect(k.safeParse({ at: '2026-11-07T10:00:00' }).success).toBe(false)
    // zodNative: datetime in place of the pattern.
    expect(
      emitZod(pack, 'k', { zodNative: true }).safeParse({ at: '2026-11-07T11:00:00Z' }).success,
    ).toBe(true)
  })

  it('checks a format before a length, counted in code points', () => {
    const pack = one(
      'kinds:\n  k: { props: { d: { type: string, format: date, minLength: 20 }, e: { type: string, maxLength: 1 } } }\n',
    )
    const codes = emitZod(pack, 'k')
      .safeParse({ d: 'x' })
      .error!.issues.map((i) => (i as { format?: string }).format ?? i.code)
    expect(codes).toEqual(['date', 'too_small'])
    expect(emitZod(pack, 'k').safeParse({ e: '😀' }).success).toBe(true)
  })

  it('compiles patterns with the u flag, as the validator does', () => {
    const pack = one("kinds:\n  k: { props: { n: { type: string, pattern: '^\\p{Lu}$' } } }\n")
    expect(emitZod(pack, 'k').safeParse({ n: 'É' }).success).toBe(true)
    expect(emitZod(pack, 'k', { zodNative: true }).safeParse({ n: 'É' }).success).toBe(false)
  })

  it('keeps undeclared keys of a non-strict record, unless zodNative', () => {
    const team = { id: 'team-core', title: 'Core', created: '2026-01-01', floor: 3 }
    expect(emitZod(ir, 'team').parse(team)).toMatchObject({ floor: 3 })
    expect(emitZod(ir, 'team', { zodNative: true }).parse(team)).not.toHaveProperty('floor')
  })

  it('keeps the constraints of a prop whose schema zod has no method for', () => {
    const pack = one(
      "aliases:\n  N: { type: string, nullable: true }\nkinds:\n  k: { props: { n: { type: N, minLength: 2 }, e: { enum: [a, bb], pattern: '^b' } } }\n",
    )
    const k = emitZod(pack, 'k')
    expect(k.safeParse({ n: null }).success).toBe(true)
    expect(k.safeParse({ n: 'x' }).success).toBe(false)
    expect(k.safeParse({ e: 'a' }).success).toBe(false)
    expect(k.safeParse({ e: 'bb' }).success).toBe(true)
  })

  it('builds a named record once, and one that contains itself lazily', () => {
    const r = loadTree(
      {
        'a/pack.yaml': head(
          'a',
          'records:\n  Node: { props: { children: { list: { type: Node } } } }\nkinds:\n  k: { props: { a: { type: Node }, b: { type: Node } } }\n',
        ),
      },
      'a',
    )
    const k = emitZod(r.ir!, 'k')
    expect((k.shape.a as z.ZodOptional).unwrap()).toBe((k.shape.b as z.ZodOptional).unwrap())
    expect(k.safeParse({ a: { children: [{ children: [] }] } }).success).toBe(true)
    expect(k.safeParse({ a: { children: [{ children: 3 }] } }).success).toBe(false)
  })

  it('checks rules when a prop fails, as the validator does, unless zodNative', () => {
    // A type error aborts the object's parse, which zod's refinements then skip.
    const bad = { ...note, title: 3, state: 'closed' }
    expect(issues(emitZod(ir, 'note'), bad).map(([p]) => p)).toEqual(['title', 'closed_on'])
    expect(issues(emitZod(ir, 'note', { zodNative: true }), bad).map(([p]) => p)).toEqual(['title'])
  })

  it('makes a strict kind ignore only an unloaded pack’s keys, or reject all with foreign: reject', () => {
    const pkg = { id: 'pkg:core', kind: 'package', dir: '.' }
    expect(emitZod(ir, 'package').safeParse({ ...pkg, 'other.x': 1 }).success).toBe(true)
    expect(issues(emitZod(ir, 'package'), { ...pkg, colour: 1 })).toEqual([
      ['', 'Unrecognized key: "colour"'],
    ])
    const exact = emitZod(ir, 'package', { foreign: 'reject' })
    expect(exact.safeParse({ ...pkg, 'other.x': 1 }).success).toBe(false)
    expect(z.toJSONSchema(exact).additionalProperties).toBe(false)
  })

  it('emits a record by qualified name, with the links asked for', () => {
    const doc = emitZod(ir, 'base.Document', { links: 'wikilink' })
    expect(
      doc.safeParse({ title: 'T', created: '2026-11-07', 'acme.owner': '[[team-a]]' }).success,
    ).toBe(true)
    expect(() => emitZod(ir, 'base.IsoDate')).toThrow("unknown kind or record 'base.IsoDate'")
  })

  describe('options', () => {
    it("words rules, and a unique list, in the consumer's terms; the pack's message wins", () => {
      const schema = emitZod(ir, 'note', {
        messages: {
          requiredWhen: (f) => `'${f.body.prop}' is a required property`,
          allowedWhen: (f) =>
            `'${f.body.prop}' is allowed only when ${describeWhere(f.body.where)}`,
          forbiddenWhen: (f, v) => `${String(v.state)} must not carry a \`${f.body.prop}:\``,
          matchesWhen: (f, v, h) =>
            `'${String(v[f.body.prop])}' does not match '${h.pattern(f.body.spec)}'`,
          contains: () => 'not used: the pack gives a message',
          unique: (prop) => `${prop} entries must be unique`,
        },
      })
      expect(issues(schema, { ...note, tags: ['a', 'a'] })).toEqual([
        ['tags', 'tags entries must be unique'],
      ])
      expect(issues(schema, { ...note, state: 'closed' })).toEqual([
        ['closed_on', "'closed_on' is a required property"],
      ])
      expect(issues(schema, { ...note, reason: 'r', replaced_by: '[[N-0002]]' })).toEqual([
        ['reason', "'reason' is allowed only when state is closed"],
        ['replaced_by', 'open must not carry a `replaced_by:`'],
      ])
      expect(
        issues(schema, { ...note, state: 'closed', closed_on: '2026-11-08', replaced_by: 'x' }),
      ).toEqual([
        [
          'replaced_by',
          "'x' does not match '^\\[\\[N-[0-9A-Z]{4}(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$'",
        ],
      ])
      expect(issues(schema, { ...note, tags: ['area/a', 'area/b'] })).toEqual([
        ['tags', 'at most one area/ tag'],
      ])
    })

    it('takes the validator’s wording by default', () => {
      expect(issues(emitZod(ir, 'note'), { ...note, state: 'closed' })).toEqual([
        ['closed_on', 'is required when state is closed'],
      ])
    })

    it('spells ref patterns with capture groups when asked', () => {
      const schema = emitZod(ir, 'note', {
        capture: true,
        messages: { matchesWhen: (f, _, h) => h.pattern(f.body.spec)! },
      })
      const about = issues(schema, { ...note, about: ['[[x]]'] })[0]![1]
      expect(about).toContain('(pkg:[a-z][a-z0-9-]*|N-[0-9A-Z]{4})(-[a-z0-9]+')
    })

    it('puts a prop overlay under the pack’s default and description; { schema } replaces it whole', () => {
      const tags = emitZod(ir, 'note', {
        props: { tags: (base) => base.refine((t) => (t as string[]).length < 3, 'too many') },
      }).shape.tags!
      expect(tags.parse(undefined)).toEqual([])
      expect(tags.safeParse(['a', 'b', 'c']).error!.issues[0]!.message).toBe('too many')
      const whole = emitZod(ir, 'note', { props: { tags: { schema: () => z.string() } } }).shape
      expect(whole.tags!.safeParse(undefined).success).toBe(false)
    })

    it('replaces a named type wherever it is used', () => {
      const created = emitZod(ir, 'note', { types: { 'base.IsoDate': z.literal('today') } }).shape
        .created!
      expect(created.safeParse('today').success).toBe(true)
      expect(created.safeParse('2026-11-07').success).toBe(false)
    })

    it('replaces a rule by <rule>:<prop>, and refuses names that match no rule or prop', () => {
      const schema = emitZod(ir, 'note', {
        rules: {
          'contains:tags': (v, ctx) => {
            if ((v.tags as string[]).length > 1)
              ctx.addIssue({ code: 'custom', message: 'one tag', path: ['tags'] })
          },
        },
      })
      expect(issues(schema, { ...note, tags: ['a', 'b'] })).toEqual([['tags', 'one tag']])
      expect(() => emitZod(ir, 'note', { rules: { 'contains:title': () => {} } })).toThrow(
        "base.note must have exactly one rule 'contains:title' to replace",
      )
      expect(() => emitZod(ir, 'note', { props: { colour: (b) => b } })).toThrow(
        "base.note has no prop 'colour'",
      )
    })
  })
})
