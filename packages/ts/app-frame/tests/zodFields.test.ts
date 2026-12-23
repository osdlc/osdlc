import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { z as z4 } from 'zod/v4'
import { zodToFields, type FieldSpec } from '../app/utils/zodFields'

function byKey(fields: FieldSpec[]): Record<string, FieldSpec> {
  return Object.fromEntries(fields.map((f) => [f.key, f]))
}

describe('zodToFields (zod v3)', () => {
  const schema = z.object({
    title: z.string().describe('The note title'),
    count: z.number(),
    enabled: z.boolean(),
    mode: z.enum(['pull', 'push', 'both']),
    tags: z.array(z.string()),
    weights: z.array(z.number()),
    nested: z.object({ x: z.string() }),
    note: z.string().optional(),
    retries: z.number().default(3),
  })

  const fields = byKey(zodToFields(schema))

  test('maps primitive kinds', () => {
    expect(fields.title).toMatchObject({ kind: 'string', optional: false, label: 'Title' })
    expect(fields.count).toMatchObject({ kind: 'number', optional: false })
    expect(fields.enabled).toMatchObject({ kind: 'boolean', optional: false })
  })

  test('maps enums with options', () => {
    expect(fields.mode).toMatchObject({ kind: 'enum', options: ['pull', 'push', 'both'] })
  })

  test('maps arrays: string arrays to string-list, anything else to json', () => {
    expect(fields.tags!.kind).toBe('string-list')
    expect(fields.weights!.kind).toBe('json')
  })

  test('unrecognized shapes degrade to json', () => {
    expect(fields.nested!.kind).toBe('json')
    const [only] = zodToFields(z.object({ maybe: z.string().nullable() }))
    expect(only!.kind).toBe('json')
  })

  test('unwraps optional', () => {
    expect(fields.note).toMatchObject({ kind: 'string', optional: true })
  })

  test('unwraps default (value captured, counts as optional)', () => {
    expect(fields.retries).toMatchObject({ kind: 'number', optional: true, default: 3 })
  })

  test('unwraps refine, so a validated string is still a text field', () => {
    // Shaped like the notes experience's vault-folder setting
    // ; the
    // `ZodEffects` unwrap is explained in `zodToFields`.
    const [only] = zodToFields(
      z.object({
        folder: z
          .string()
          .refine((v) => !v.includes('..'))
          .default('Daily')
          .describe('Where notes go'),
      }),
    )
    expect(only).toMatchObject({
      kind: 'string',
      optional: true,
      default: 'Daily',
      description: 'Where notes go',
    })
  })

  test('captures description', () => {
    expect(fields.title!.description).toBe('The note title')
  })

  test('finds description under wrappers', () => {
    const [only] = zodToFields(z.object({ a: z.string().describe('inner').optional() }))
    expect(only).toMatchObject({ optional: true, description: 'inner' })
  })

  test('derives labels from camelCase and snake_case keys', () => {
    const got = byKey(zodToFields(z.object({ apiKey: z.string(), ocr_lang: z.string() })))
    expect(got.apiKey!.label).toBe('Api key')
    expect(got.ocr_lang!.label).toBe('Ocr lang')
  })

  test('a string keyed like a credential is a password field', () => {
    const got = byKey(
      zodToFields(
        z.object({
          fdc_api_key: z.string(),
          apiKey: z.string().optional(),
          password: z.string(),
          client_secret: z.string(),
          access_token: z.string(),
          name: z.string(),
        }),
      ),
    )
    expect(got.fdc_api_key!.kind).toBe('password')
    expect(got.apiKey).toMatchObject({ kind: 'password', optional: true })
    expect(got.password!.kind).toBe('password')
    expect(got.client_secret!.kind).toBe('password')
    expect(got.access_token!.kind).toBe('password')
    expect(got.name!.kind).toBe('string')
  })

  test('accepts a plain shape record too', () => {
    const got = byKey(zodToFields(schema.shape))
    expect(got.title!.kind).toBe('string')
    expect(got.tags!.kind).toBe('string-list')
  })
})

describe('zodToFields (zod v4 def layout)', () => {
  const fields = byKey(
    zodToFields(
      z4.object({
        title: z4.string(),
        count: z4.number().default(7),
        mode: z4.enum(['a', 'b']),
        tags: z4.array(z4.string()),
        blob: z4.record(z4.string(), z4.unknown()),
        note: z4.string().optional(),
      }),
    ),
  )

  test('maps the v4 type tags', () => {
    expect(fields.title!.kind).toBe('string')
    expect(fields.count).toMatchObject({ kind: 'number', optional: true, default: 7 })
    expect(fields.mode).toMatchObject({ kind: 'enum', options: ['a', 'b'] })
    expect(fields.tags!.kind).toBe('string-list')
    expect(fields.blob!.kind).toBe('json')
    expect(fields.note).toMatchObject({ kind: 'string', optional: true })
  })
})
