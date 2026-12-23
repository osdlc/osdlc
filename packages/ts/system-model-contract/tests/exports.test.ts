/**
 * Checks on the public API as a whole: the exports map names the two entries, each export of
 * each entry has TSDoc and the `@experimental` tag, the README names every export and lists the
 * experimental ones, and examples/ uses every export through the package name.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const README = readFileSync(join(PACKAGE_DIR, 'README.md'), 'utf8')
const MANIFEST = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
  name: string
  exports: Record<string, unknown>
}

/** Each module entry that has values: the name a consumer imports, and the source behind it. */
const ENTRIES = {
  [MANIFEST.name]: 'src/index.ts',
  [`${MANIFEST.name}/registry`]: 'src/registry.ts',
}

const program = ts.createProgram(
  Object.values(ENTRIES).map((f) => join(PACKAGE_DIR, f)),
  {
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    types: [],
  },
)
const checker = program.getTypeChecker()

const exportsOf = (file: string): Map<string, ts.Symbol> => {
  const source = program.getSourceFile(join(PACKAGE_DIR, file))!
  const module = checker.getSymbolAtLocation(source)!
  return new Map(
    checker
      .getExportsOfModule(module)
      .map((s) => [s.name, s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s]),
  )
}

const documented = (s: ts.Symbol): boolean =>
  ts.displayPartsToString(s.getDocumentationComment(checker)).trim() !== ''
const experimental = (s: ts.Symbol): boolean =>
  (s.declarations ?? []).some((d) =>
    ts.getJSDocTags(d).some((t) => t.tagName.text === 'experimental'),
  )

test('the package exports two entries', () => {
  expect(Object.keys(MANIFEST.exports)).toEqual(['.', './registry'])
})

for (const [specifier, file] of Object.entries(ENTRIES)) {
  const EXPORTS = exportsOf(file)

  test(`${specifier}: every export has TSDoc and is experimental`, () => {
    expect(EXPORTS.size).toBeGreaterThan(0)
    expect([...EXPORTS].filter(([, s]) => !documented(s)).map(([name]) => name)).toEqual([])
    expect([...EXPORTS].filter(([, s]) => !experimental(s)).map(([name]) => name)).toEqual([])
  })

  test(`${specifier}: the README names every export`, () => {
    const named = new Set([...README.matchAll(/`([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))
    expect([...EXPORTS.keys()].filter((name) => !named.has(name))).toEqual([])
  })

  test(`${specifier}: the README experimental list matches the @experimental tags`, () => {
    const start = README.indexOf(`The experimental exports of \`${specifier}\``)
    expect(start).toBeGreaterThan(-1)
    const list = README.slice(start).split('\n\n')[1] ?? ''
    const listed = [...list.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map((m) => m[1])
    const tagged = [...EXPORTS].filter(([, s]) => experimental(s)).map(([name]) => name)
    expect(listed.sort()).toEqual(tagged.sort())
  })

  test(`${specifier}: every export is used by examples/, which imports the package by name`, () => {
    const dir = join(PACKAGE_DIR, 'examples')
    const imported = new Set<string>()
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const sf = ts.createSourceFile(
        name,
        readFileSync(join(dir, name), 'utf8'),
        ts.ScriptTarget.Latest,
      )
      for (const statement of sf.statements) {
        if (!ts.isImportDeclaration(statement)) continue
        if ((statement.moduleSpecifier as ts.StringLiteral).text !== specifier) continue
        const bindings = statement.importClause?.namedBindings
        if (bindings !== undefined && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            imported.add((element.propertyName ?? element.name).text)
      }
    }
    expect([...EXPORTS.keys()].filter((name) => !imported.has(name))).toEqual([])
  })
}
