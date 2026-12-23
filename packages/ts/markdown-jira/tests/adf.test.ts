import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import Ajv from 'ajv-draft-04'
import { describe, expect, test } from 'vitest'

import { toAdf, type AdfDoc, type AdfNode } from '../src/index.ts'
import { GOLDEN, KINDS, kindExample } from './helpers.ts'

// Atlassian's published ADF JSON schema (draft-04), the stable `full` variant.
const schemaPath = createRequire(import.meta.url).resolve(
  '@atlaskit/adf-schema/dist/json-schema/v1/full.json',
)
const validate = new Ajv({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(schemaPath, 'utf8')),
)

/** Converts and checks the result against the ADF schema. */
function adf(md: string, opts?: Parameters<typeof toAdf>[1]): AdfDoc {
  const doc = toAdf(md, opts)
  if (!validate(doc))
    throw new Error(
      `invalid ADF for ${JSON.stringify(md)}: ${JSON.stringify(validate.errors?.slice(0, 3))}`,
    )
  return doc
}

const walk = (n: AdfNode, out: AdfNode[] = []): AdfNode[] => {
  out.push(n)
  for (const c of n.content ?? []) walk(c, out)
  return out
}
const texts = (doc: AdfDoc): string[] =>
  doc.content.flatMap((c) => walk(c)).flatMap((n) => (n.text === undefined ? [] : [n.text]))

describe('kind examples', () => {
  for (const kind of KINDS) {
    test(kind, () => {
      const golden = JSON.parse(readFileSync(GOLDEN(`${kind}.adf.json`), 'utf8'))
      expect(adf(kindExample(kind))).toEqual(golden)
    })
  }
})

describe('edge cases', () => {
  const doc = adf(readFileSync(new URL('./input/edge.md', import.meta.url), 'utf8'))
  const nodes = doc.content.flatMap((c) => walk(c))

  test('the nested list under a checkbox survives, after its item', () => {
    const tasks = doc.content.filter((c) => c.type === 'taskList')
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.content!.map((i) => i.attrs!.state)).toEqual(['DONE', 'TODO'])
    const at = doc.content.indexOf(tasks[0]!)
    expect(doc.content[at + 1]!.type).toBe('bulletList')
    expect(texts(doc)).toEqual(expect.arrayContaining(['nested bullet', 'deep ordered']))
  })
  test('no HTML comment text appears', () => {
    const all = texts(doc).join('|')
    expect(all).not.toContain('<!--')
    expect(all).not.toContain('lease_id')
  })
  test('no task item holds a block', () => {
    for (const item of nodes.filter((n) => n.type === 'taskItem'))
      expect((item.content ?? []).every((c) => c.type === 'text')).toBe(true)
  })
})

describe('task lists with nested blocks', () => {
  test('the list continues after the nested block', () => {
    const doc = adf('- [ ] a\n  - n\n- [x] b\n')
    expect(doc.content.map((c) => c.type)).toEqual(['taskList', 'bulletList', 'taskList'])
    expect(doc.content[2]!.content![0]!.attrs!.state).toBe('DONE')
  })
  test('a nested checkbox list nests inside the task list', () => {
    const doc = adf('- [ ] a\n  - [x] b\n')
    expect(doc.content.map((c) => c.type)).toEqual(['taskList'])
    expect(doc.content[0]!.content!.map((c) => c.type)).toEqual(['taskItem', 'taskList'])
  })
  test('a task list inside a plain list item is fixed too', () => {
    adf('- x\n  - [ ] a\n    - n\n  - [ ] c\n')
  })
})

// Each input once failed the schema or lost text. Every one must be valid ADF and keep the
// listed words.
const EDGE: [name: string, md: string, words: string[]][] = [
  ['loose task list', '- [ ] first task\n\n- [x] second task\n', ['first task', 'second task']],
  ['code under a task item', '- [ ] run this\n\n  ```sh\n  ls\n  ```\n', ['run this', 'ls']],
  ['hard break in a task item', '- [ ] line one  \n  line two\n', ['line one', 'line two']],
  ['quote under a task item', '- [ ] a\n  > quoted\n', ['a', 'quoted']],
  ['task list in a quote', '> - [ ] a\n>   - b\n', ['a', 'b']],
  ['task list after quote text', '> intro\n>\n> - [x] done\n', ['intro', 'done']],
  ['task list in a list item', '- x\n  - [ ] a\n    - n\n  - [ ] c\n', ['x', 'a', 'n', 'c']],
  ['heading in a task item', '- [ ] ## h\n- [ ] b\n', ['h', 'b']],
  ['heading in a list item', '- a\n\n  ## h\n', ['a', 'h']],
  ['heading in a quote', '> ## h **b**\n>\n> text\n', ['h', 'b', 'text']],
  ['heading then task list', '## h\n- [ ] a\n  1. b\n', ['h', 'a', 'b']],
  ['rule in a list item', '- a\n\n  ---\n\n  b\n', ['a', 'b']],
  ['rule in a quote', '> a\n>\n> ---\n>\n> b\n', ['a', 'b']],
  ['rule in an ordered list', '3. a\n\n   ---\n\n   b\n4. c\n', ['a', 'b', 'c']],
  ['table in a list item', '- item\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n', ['item', 'a', '2']],
  ['table in a quote', '> q\n>\n> | a | b |\n> |---|---|\n> | 1 | 2 |\n', ['q', 'a', '2']],
  ['empty first header cell', '| | b |\n|---|---|\n| 1 | 2 |\n', ['b', '1', '2']],
  ['empty last header and body cell', '| a | |\n|---|---|\n| 1 | |\n', ['a', '1']],
  ['empty list item', '-\n- b\n', ['b']],
  [
    'rule and task list in a quoted list',
    '> - a\n>\n>   ---\n>\n>   - [ ] t\n>     - u\n',
    ['a', 't', 'u'],
  ],
  ['table in a task item', '- [ ] t\n\n  | a |\n  |---|\n  | 1 |\n', ['t', 'a', '1']],
  ['formatted link text', 'see [**bold** link](https://x.com)\n', ['see', 'bold', 'link']],
  ['an <adf> tag with bad JSON', '<adf>\n{oops}\n</adf>\n', ['<adf>', '{oops}', '</adf>']],
  ['an inline HTML comment', 'text <!-- x --> more\n', ['text', 'more']],
]

describe('edge inputs', () => {
  for (const [name, md, words] of EDGE) {
    test(name, () => {
      const all = texts(adf(md)).join(' ')
      for (const w of words) expect(all).toContain(w)
    })
  }
})

describe('containers that may not hold a child', () => {
  test('a block moves out after its container, which is split around it', () => {
    const doc = adf('> a\n>\n> ---\n>\n> b\n')
    expect(doc.content.map((c) => c.type)).toEqual(['blockquote', 'rule', 'blockquote'])
  })
  test('a heading in a list item or quote becomes a bold paragraph in place', () => {
    for (const md of ['- a\n\n  ## h\n', '> a\n>\n> ## h\n']) {
      const doc = adf(md)
      expect(doc.content).toHaveLength(1)
      const para = walk(doc.content[0]!).filter((n) => n.type === 'paragraph')[1]!
      expect(para.content).toEqual([{ type: 'text', text: 'h', marks: [{ type: 'strong' }] }])
    }
  })
  test('a split ordered list resumes at the number of the item it continues', () => {
    const doc = adf('3. a\n\n   ---\n\n   b\n4. c\n')
    expect(doc.content.map((c) => [c.type, c.attrs?.order])).toEqual([
      ['orderedList', 3],
      ['rule', undefined],
      ['orderedList', 3],
    ])
  })
  test('an item whose only child moves out stays, emptied, with its checkbox state', () => {
    const doc = adf('- [x] ## h\n')
    expect(doc.content.map((c) => c.type)).toEqual(['taskList', 'heading'])
    expect(doc.content[0]!.content).toEqual([
      expect.objectContaining({
        type: 'taskItem',
        attrs: expect.objectContaining({ state: 'DONE' }),
        content: [],
      }),
    ])
  })
  test('an empty cell holds an empty paragraph', () => {
    const doc = adf('| | b |\n|---|---|\n| 1 | 2 |\n')
    expect(walk(doc.content[0]!).find((n) => n.type === 'tableHeader')!.content).toEqual([
      { type: 'paragraph', content: [] },
    ])
  })
})

describe('inline text', () => {
  test('formatted link text keeps its marks and the link', () => {
    const doc = adf('[**bold** and `code`](https://x.com)\n')
    const link = { type: 'link', attrs: { href: 'https://x.com' } }
    expect(doc.content[0]!.content).toEqual([
      { type: 'text', text: 'bold', marks: [link, { type: 'strong' }] },
      { type: 'text', text: ' and ', marks: [link] },
      { type: 'text', text: 'code', marks: [link, { type: 'code' }] },
    ])
  })
  test('link text with inline HTML keeps its text', () => {
    const doc = adf('[Vec<T> docs](https://x.com)\n')
    expect(doc.content[0]!.content).toEqual([
      {
        type: 'text',
        text: 'Vec<T> docs',
        marks: [{ type: 'link', attrs: { href: 'https://x.com' } }],
      },
    ])
  })
  test('formatted link text with a tag keeps its marks and the tag', () => {
    const doc = adf('[**a** <kbd>K</kbd>](https://x.com)\n')
    const link = { type: 'link', attrs: { href: 'https://x.com' } }
    expect(doc.content[0]!.content).toEqual([
      { type: 'text', text: 'a', marks: [link, { type: 'strong' }] },
      { type: 'text', text: ' <kbd>K</kbd>', marks: [link] },
    ])
  })
  test('formatted link text drops an HTML comment and keeps escapes', () => {
    const text = (md: string): string[] =>
      adf(md).content[0]!.content!.map((n) =>
        n.marks?.some((m) => m.type === 'strong') ? `*${n.text}` : n.text!,
      )
    expect(text('[**a** <!-- c -->](u)\n')).toEqual(['*a', ' '])
    expect(text('[**a** \\` <b> `c`](u)\n')).toEqual(['*a', ' ` <b> ', 'c'])
  })
  test('an escaped <adf> tag leaves no guard character', () => {
    expect(JSON.stringify(adf('\\<adf>x\\</adf>\n'))).not.toContain('\uE000')
  })
  test('an <adf> tag is text, not raw ADF', () => {
    const doc = adf('<adf>{"type":"rule"}</adf>\n')
    expect(doc.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '<adf>{"type":"rule"}</adf>' }] },
    ])
  })
  test('an <adf> tag in code is unchanged', () => {
    expect(texts(adf('```\n<adf>{}</adf>\n```\n'))).toEqual(['<adf>{}</adf>'])
  })
})

describe('localId', () => {
  const ids = (doc: AdfDoc): string[] =>
    JSON.stringify(doc)
      .match(/"localId":"[^"]+"/g)
      ?.map((s) => s.slice(11, -1)) ?? []

  test('the default is repeatable and unique, in document order', () => {
    const md = '- [x] a\n  - n\n- [ ] c\n'
    const found = ids(adf(md))
    expect(found).toEqual(ids(adf(md)))
    expect(found).toHaveLength(4)
    expect(new Set(found).size).toBe(4)
  })
  test('a custom localId', () => {
    const doc = adf('- [ ] a', { localId: (n) => `id-${n}` })
    expect(ids(doc)).toEqual(['id-1', 'id-2'])
  })
})
