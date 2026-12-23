/** Checks that the README's experimental list, the `@experimental` tags and the exports agree. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const ENTRY = join(PACKAGE_DIR, 'src', 'index.ts')
const README = readFileSync(join(PACKAGE_DIR, 'README.md'), 'utf-8')

/** Every export of the entry point, mapped to whether it is tagged `@experimental`. */
function taggedExports(): Map<string, boolean> {
  const program = ts.createProgram([ENTRY], {
    allowImportingTsExtensions: true,
    noEmit: true,
    types: [],
  })
  const checker = program.getTypeChecker()
  const module = checker.getSymbolAtLocation(program.getSourceFile(ENTRY)!)!
  return new Map(
    checker.getExportsOfModule(module).map((exported) => {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
      const tagged = (symbol.declarations ?? []).some((declaration) =>
        ts.getJSDocTags(declaration).some((tag) => tag.tagName.text === 'experimental'),
      )
      return [exported.name, tagged]
    }),
  )
}

test('the README lists the experimental exports, which are all of them', () => {
  const exports = taggedExports()
  expect(exports.size).toBeGreaterThan(0)
  expect([...exports].filter(([, tagged]) => !tagged)).toEqual([])

  const start = README.indexOf('The experimental exports:')
  expect(start).toBeGreaterThan(-1)
  const list = README.slice(start).split('\n\n')[1] ?? ''
  const listed = [...list.matchAll(/`(\w+)`/g)].map((match) => match[1]!)
  expect(listed.sort()).toEqual([...exports.keys()].sort())
})
