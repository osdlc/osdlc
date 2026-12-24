/**
 * The theming contract: every colour in the source comes from a `--ds-*` variable or from
 * `currentColor`, every variable has a fallback, and the theming guide lists them all.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(PACKAGE_DIR, file), 'utf-8')

/** A source without its comments, which may name a colour. */
const code = (file: string) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

const SOURCES = ['src/theme.ts', 'src/diff.ts', 'src/vue/CodeSurface.vue']

/** Every `--ds-*` name the sources read. `syntax('--ds-x')` reads the `-ink` twin. */
function variablesRead(): Set<string> {
  const names = new Set<string>()
  for (const source of SOURCES.map(code)) {
    for (const [, name] of source.matchAll(/var\(\s*(--ds-[\w-]+)/g)) names.add(name!)
    for (const [, name] of source.matchAll(/syntax\('(--ds-[\w-]+)'\)/g)) names.add(`${name}-ink`)
  }
  return names
}

describe.each(SOURCES)('%s', (file) => {
  test('has no literal colour', () => {
    expect(
      code(file).match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi),
    ).toBeNull()
  })

  test('gives every variable a fallback', () => {
    expect(code(file).match(/var\(\s*--ds-[\w-]+\s*\)/g)).toBeNull()
  })
})

test('the theming guide lists exactly the variables the source reads', () => {
  const listed = [...read('docs/guide/theming.md').matchAll(/`(--ds-[\w-]+)`/g)].map((m) => m[1]!)
  expect([...new Set(listed)].sort()).toEqual([...variablesRead()].sort())
})
