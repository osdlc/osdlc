import { describe, expect, it } from 'vitest'
import { createValidator } from '../src/index.ts'
import { CASES } from './cases.ts'
import { fixtureIr } from './helpers.ts'

const validate = createValidator(fixtureIr())

describe('createValidator', () => {
  it.each(CASES)('$kind: $name', ({ kind, value, rule }) => {
    const r = validate(kind, value)
    expect(r.issues.map((i) => i.rule)).toEqual(rule ? [rule] : [])
    expect(r.ok).toBe(rule === undefined)
  })

  it('reports a matchesWhen failure where the spec failed', () => {
    const r = validate('note', {
      id: 'N-0001',
      title: 'A note',
      created: '2026-11-07',
      state: 'closed',
      closed_on: '2026-11-08',
      replaced_by: 'x',
    })
    expect(r.issues).toEqual([
      expect.objectContaining({ path: '/replaced_by', rule: 'matchesWhen' }),
    ])
  })

  it('fills defaults, keeping declared order', () => {
    const r = validate('note', { id: 'N-0001', title: 'A note', created: '2026-11-07' })
    expect(r.value).toEqual({
      title: 'A note',
      created: '2026-11-07',
      tags: [],
      id: 'N-0001',
      state: 'open',
      about: [],
    })
    expect(Object.keys(r.value as object)).toEqual([
      'title',
      'created',
      'tags',
      'id',
      'state',
      'about',
    ])
    const p = validate('principle', {
      type: 'principle',
      id: 'P-0002',
      title: 'T',
      created: '2026-01-01',
    })
    expect(p.value).toMatchObject({
      state: 'open/draft',
      tags: ['principle/project'],
      need_human_review: false,
    })
  })

  it('does not change the value it is given, and defaults are copies', () => {
    const value = { id: 'N-0001', title: 'A note', created: '2026-11-07' }
    const a = validate('note', value).value as { tags: string[] }
    a.tags.push('x')
    expect(value).toEqual({ id: 'N-0001', title: 'A note', created: '2026-11-07' })
    expect((validate('note', value).value as { tags: string[] }).tags).toEqual([])
  })

  it('treats Object.prototype names as undeclared', () => {
    const r = validate('package', {
      id: 'pkg:core',
      kind: 'package',
      dir: '.',
      constructor: 'x',
      toString: 1,
    })
    expect(r.issues.map((i) => i.path)).toEqual(['/constructor', '/toString'])
  })

  it('keeps unknown props of a non-strict kind', () => {
    const r = validate('team', { id: 'team-core', title: 'Core', created: '2026-01-01', floor: 3 })
    expect(r.value).toMatchObject({ floor: 3 })
  })

  it('points at the failing value', () => {
    const r = validate('principle', {
      type: 'principle',
      id: 'P-0001',
      title: 'T',
      created: '2026-01-01',
      verified: [{ by: 'human:a', at: 'now' }],
      tags: ['principle/a/b', 'principle/product'],
    })
    expect(r.issues).toEqual([
      { path: '/verified/0/at', message: 'must be a date-time', rule: 'format' },
    ])
    const s = validate('standard', {
      type: 'standard',
      id: 'S-0001',
      title: 'T',
      created: '2026-01-01',
      applies_to: {},
      state: 'closed/deprecated',
    })
    expect(s.issues).toEqual([
      { path: '/applies_to/paths', message: 'is required', rule: 'required' },
      {
        path: '/deprecation_note',
        message: 'is required when state is closed/deprecated',
        rule: 'requiredWhen',
      },
    ])
  })

  it('uses a rule message when it has one', () => {
    const r = validate('principle', {
      type: 'principle',
      id: 'P-0001',
      title: 'T',
      created: '2026-01-01',
      tags: [],
    })
    expect(r.issues[0]!.message).toBe(
      'tags must include exactly one principle/<category> tag (product | technical | project | llm-ai)',
    )
  })

  it('reports an unknown kind, and finds a kind by qualified name', () => {
    expect(validate('widget', {}).issues).toEqual([
      { path: '', message: "unknown kind 'widget'", rule: 'kind' },
    ])
    expect(validate('base.note', { id: 'N-0001', title: 'A', created: '2026-11-07' }).ok).toBe(true)
  })
})
