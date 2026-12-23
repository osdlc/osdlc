/** Every export of the package entry carries an `@experimental` TSDoc tag while it is at 0.x. */

import { join } from 'node:path'

import ts from 'typescript'
import { expect, test } from 'vitest'

const ENTRY = join(import.meta.dirname, '..', 'src', 'index.ts')

test('every export is experimental in 0.x', () => {
  const program = ts.createProgram([ENTRY], {
    allowImportingTsExtensions: true,
    noEmit: true,
    types: [],
  })
  const checker = program.getTypeChecker()
  const module = checker.getSymbolAtLocation(program.getSourceFile(ENTRY)!)!
  const untagged = checker
    .getExportsOfModule(module)
    .filter((exported) => {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
      return !(symbol.declarations ?? []).some((d) =>
        ts.getJSDocTags(d).some((t) => t.tagName.text === 'experimental'),
      )
    })
    .map((exported) => exported.name)
  expect(checker.getExportsOfModule(module).length).toBeGreaterThan(0)
  expect(untagged).toEqual([])
})
