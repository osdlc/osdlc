/**
 * The README's TypeScript is the examples' TypeScript: each ```ts block is in
 * an example here, which runs it, so the README cannot drift from code that
 * works. And every value the main entry exports is used by an example, or the
 * README names it as reference only.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test } from 'vitest'

import * as main from '@osdlc/workstation-cleaner'

const here = fileURLToPath(new URL('.', import.meta.url))
const readme = readFileSync(join(here, '..', 'README.md'), 'utf8')

/** Every `.ts` file under examples/ but this one, by path. */
const examples = new Map(
  readdirSync(here, { recursive: true, encoding: 'utf8' })
    .filter(
      (f) =>
        f.endsWith('.ts') && !f.includes('node_modules') && !f.endsWith('readme-blocks.test.ts'),
    )
    .map((f) => [f, readFileSync(join(here, f), 'utf8')]),
)

/**
 * `text`'s lines with their indent dropped, and without blank lines or the
 * `// prettier-ignore` that keeps a long README line as it is in an example.
 */
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && l !== '// prettier-ignore')

const isImport = (line: string): boolean => line.startsWith('import ')

const blocks = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!)

test('the README has TypeScript blocks to check', () => {
  expect(blocks.length).toBeGreaterThan(5)
})

test.each(blocks.map((block) => [lines(block)[0]!, block]))(
  'an example holds the README block starting %s',
  (_, block) => {
    const code = lines(block).filter((l) => !isImport(l))
    const imports = lines(block).filter(isImport)
    // The block's code in one run of lines, anywhere in a file, at any indent,
    // and each of its import lines anywhere in the same file.
    const holder = [...examples].find(([, text]) => {
      const all = lines(text)
      const joined = `\n${all.join('\n')}\n`
      return joined.includes(code.join('\n')) && imports.every((i) => all.includes(i))
    })
    expect(holder, `no example holds:\n${block}`).toBeDefined()
  },
)

test('every value export is used by an example, or the README calls it reference only', () => {
  const section = /^### Reference only\n([\s\S]*?)\n#/m.exec(readme)?.[1]
  expect(section).toBeDefined()
  const reference = new Set([...section!.matchAll(/`([A-Za-z_]\w*)`/g)].map((m) => m[1]!))
  const used = (name: string): boolean =>
    [...examples.values()].some((text) => new RegExp(`\\b${name}\\b`).test(text))
  const names = Object.keys(main).sort()
  expect(names.filter((name) => !used(name) && !reference.has(name))).toEqual([])
  // A name the examples use is not also listed, and every listed name is an export.
  expect([...reference].filter((name) => used(name) || !names.includes(name))).toEqual([])
})
