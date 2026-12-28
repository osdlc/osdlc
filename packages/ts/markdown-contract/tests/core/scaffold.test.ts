import { describe, expect, test } from 'vitest'
import { z, type ZodType } from 'zod'

import { contract, gap, optional, section, sections } from '../../src/core/grammar.js'
import { list, table } from '../../src/core/leaves.js'
import { loadContract } from '../../src/declarative/compile.js'

// The conformance suite's `scaffold` section covers what YAML can say. These are the parts only
// code can: Zod schemas outside the YAML subset, and custom rules.

const ctx = { path: 'new.md' }

/** The frontmatter line a one-key contract gives, and the ids of the findings left over. */
function field(schema: ZodType): [string | undefined, string[]] {
  const c = contract({ frontmatter: z.object({ k: schema }) })
  const source = c.scaffold()
  return [/^k: ?(.*)$/m.exec(source)?.[1], c.validate(source, ctx).findings.map((f) => f.id)]
}

describe('frontmatter values from Zod schemas', () => {
  type Row = [name: string, schema: ZodType, value: string | undefined]
  const passing: Row[] = [
    ['exclusive bounds', z.number().gt(3), '4'],
    ['exclusive upper bound', z.number().lt(0), '-1'],
    ['a range with no whole number', z.number().gt(0.2).lt(0.4), '0.30000000000000004'],
    ['a coerced date', z.coerce.date(), '"1970-01-01"'],
    ['a format added as a check', z.string().email(), '"name@example.com"'],
    ['an exact array length', z.array(z.boolean()).length(1), ''],
    ['a union whose first option fails', z.union([z.string().regex(/^\d$/), z.boolean()]), 'false'],
    ['a transform', z.string().transform((s) => s.length), '""'],
    ['a literal of null', z.literal(null), 'null'],
    ['a record', z.record(z.string(), z.number()), '{}'],
    ['a tuple', z.tuple([z.number(), z.string()]), ''],
    ['readonly', z.boolean().readonly(), 'false'],
    ['an intersection', z.object({ a: z.string() }).and(z.object({ b: z.number() })), ''],
    ['nullish is left out', z.string().nullish(), undefined],
    ['catch is left out', z.string().catch('x'), undefined],
    ['unknown', z.unknown(), 'null'],
  ]
  test.each(passing)('%s', (_name, schema, value) => {
    expect(field(schema)).toEqual([value, []])
  })

  test('what cannot be worked out is left for the author', () => {
    const refined = z.string().refine((s) => s.startsWith('x'))
    expect(field(refined)).toEqual(['TODO', ['frontmatter/refine']])
    expect(field(z.custom<string>((v) => v === 'x'))[1]).toHaveLength(1)
  })

  test('a schema that contains itself ends', () => {
    interface Tree {
      children: Tree[]
    }
    const tree: ZodType<Tree> = z.lazy(() => z.object({ children: z.array(tree) }))
    expect(field(tree)).toEqual(['', []])
    const endless: ZodType = z.lazy(() => z.object({ next: endless }))
    expect(contract({ frontmatter: z.object({ k: endless }) }).scaffold()).toContain('next:')
  })
})

test('numbers that are not finite', () => {
  // Not in the suite: the Rust crate reads these as null, so there only a contract built in code
  // can hold them.
  const c = loadContract(
    'mcVersion: 2\nkind: contract\nfrontmatter:\n  type: object\n  required: [a, b, c, d]\n' +
      '  properties:\n    a: { const: .inf }\n    b: { const: -.inf }\n    c: { const: .nan }\n    d: { type: array, minItems: .nan, items: { type: string } }\n',
  )
  expect(c.scaffold()).toBe('---\na: .inf\nb: -.inf\nc: .nan\nd: []\n---\n')
  const minimums = loadContract(
    'mcVersion: 2\nkind: contract\nbody:\n  sections:\n    - section: List\n      content:\n' +
      '        list: { minItems: .nan }\n    - section: Table\n      content:\n' +
      '        table: { columns: [A], minRows: .nan }\n',
  )
  expect(minimums.scaffold()).toBe('## List\n\n- TODO\n\n## Table\n\n| A |\n| --- |\n')
})

describe('the body', () => {
  test('a cell or item schema that converts gets text it can read', () => {
    const c = contract({
      body: sections({}, [
        section('Costs', {
          content: table({
            columns: ['Cost', 'Year'],
            minRows: 1,
            cells: { Cost: z.coerce.number().min(2), Year: z.coerce.number() },
          }),
        }),
        section('Years', { content: list({ everyItem: z.coerce.number().int().min(2000) }) }),
      ]),
    })
    const source = c.scaffold()
    expect(source).toContain('| 2 |  |')
    expect(source).toContain('- 2000')
    expect(c.validate(source, ctx).findings).toEqual([])
  })

  test('an absurd minimum is capped', () => {
    const c = contract({
      body: sections({}, [section('A', { content: list({ minItems: Infinity }) })]),
    })
    expect(c.scaffold().match(/^- TODO$/gm)).toHaveLength(1000)
  })

  test('SectionOpts.optional and an optional gap are left out', () => {
    const specs = [section('A', { optional: true }), optional(gap({ min: 1 })), section('B')]
    expect(contract({ body: sections({}, specs) }).scaffold()).toBe('## B\n')
  })
})
