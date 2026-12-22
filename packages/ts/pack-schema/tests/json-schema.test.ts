// oxlint-disable unicorn/no-thenable -- JSON Schema's if/then keywords, not promises.
import type { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'
import { emitJsonSchema, type JsonSchema } from '../src/index.ts'
import { CASES } from './cases.ts'
import { ajv, fixtureIr } from './helpers.ts'

const ir = fixtureIr()
const schemas = new Map<string, ReturnType<Ajv2020['compile']>>()
const validatorFor = (kind: string) => {
  if (!schemas.has(kind)) schemas.set(kind, ajv().compile(emitJsonSchema(ir, kind)))
  return schemas.get(kind)!
}

describe('emitJsonSchema', () => {
  it.each(CASES)('agrees with the validator — $kind: $name', ({ kind, value, rule }) => {
    const check = validatorFor(kind)
    expect(check(value), JSON.stringify(check.errors)).toBe(rule === undefined)
  })

  it('maps rules to if/then and contains', () => {
    const s = emitJsonSchema(ir, 'standard') as JsonSchema & { allOf: unknown[] }
    expect(s.allOf).toEqual([
      {
        if: { properties: { state: { const: 'closed/superseded' } }, required: ['state'] },
        then: { required: ['superseded_by'] },
      },
      {
        if: { properties: { state: { const: 'closed/deprecated' } }, required: ['state'] },
        then: { required: ['deprecation_note'] },
      },
      {
        if: { required: ['severity_floor'] },
        then: { properties: { enforcement: { const: 'block' } }, required: ['enforcement'] },
      },
    ])
    expect(emitJsonSchema(ir, 'principle').allOf).toEqual([
      {
        properties: {
          tags: {
            type: 'array',
            contains: { type: 'string', pattern: '^principle/(product|technical|project|llm-ai)$' },
            minContains: 1,
            maxContains: 1,
          },
        },
      },
    ])
  })

  it('leaves a defaulted prop out of required, and closes a strict kind', () => {
    const s = emitJsonSchema(ir, 'principle')
    expect(s.required).toEqual(['type', 'id', 'title', 'created'])
    expect(s.additionalProperties).toBe(false)
    expect(emitJsonSchema(ir, 'team').additionalProperties).toBeUndefined()
  })

  it('builds a ref pattern from the target kinds’ id patterns', () => {
    const props = emitJsonSchema(ir, 'note').properties as Record<
      string,
      { items: { pattern: string } }
    >
    expect(props.about!.items.pattern).toBe(
      '^\\[\\[(?:pkg:[a-z][a-z0-9-]*|N-[0-9A-Z]{4})(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\\]\\]$',
    )
    const props2 = emitJsonSchema(ir, 'package').properties as Record<string, { pattern: string }>
    expect(props2['acme.team']!.pattern).toBe('^team-[a-z]+$')
  })
})
