/**
 * Checks on the public surface: every export has a documentation comment, every value export is
 * used in examples/, `package.json` `exports` lists the entry point tested here, and the README's
 * experimental list matches the `@experimental` tags.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const PACKAGE_NAME = (
  JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf-8')) as { name: string }
).name
const ENTRY = join(PACKAGE_DIR, 'src/index.ts')

test('the entry point is the only one in package.json exports', () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf-8')) as {
    exports: Record<string, unknown>
  }
  expect(Object.keys(pkg.exports)).toEqual(['.'])
})

const program = ts.createProgram([ENTRY], {
  allowImportingTsExtensions: true,
  noEmit: true,
  types: [],
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
})
const checker = program.getTypeChecker()
const exported = checker.getExportsOfModule(
  checker.getSymbolAtLocation(program.getSourceFile(ENTRY)!)!,
)

// index.ts re-exports from the modules that declare each item.
const declared = (symbol: ts.Symbol) =>
  (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol

const infos = exported.map(declared).map((symbol) => ({
  name: symbol.name,
  experimental: (symbol.declarations ?? []).some((d) =>
    ts.getJSDocTags(d).some((t) => t.tagName.text === 'experimental'),
  ),
  isValue: (symbol.flags & ts.SymbolFlags.Value) !== 0,
  doc: ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim(),
}))

test('the entry point exports the API and nothing else', () => {
  expect(infos.map((i) => i.name).sort()).toEqual([
    'BlockQuote',
    'BlockRules',
    'ClassifyOptions',
    'Container',
    'LINE_KINDS',
    'Line',
    'LineInfo',
    'LineKind',
    'LinesOptions',
    'ListItem',
    'classifyLines',
    'lines',
  ])
})

test('every export has a documentation comment', () => {
  expect(infos.filter((i) => i.doc === '').map((i) => i.name)).toEqual([])
})

test('every value export is used by examples/', () => {
  const dir = join(PACKAGE_DIR, 'examples')
  const source = readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join(dir, f), 'utf-8'))
    .join('\n')
  const imported = new Set(
    [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']*)'/g)]
      .filter((m) => m[2] === PACKAGE_NAME)
      .flatMap((m) => m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, ''))),
  )
  expect(infos.filter((i) => i.isValue && !imported.has(i.name)).map((i) => i.name)).toEqual([])
})

test('the README experimental list matches the @experimental tags', () => {
  const readme = readFileSync(join(PACKAGE_DIR, 'README.md'), 'utf-8')
  const start = readme.indexOf(`The experimental exports of \`${PACKAGE_NAME}\`:`)
  expect(start).not.toBe(-1)
  const list = readme.slice(start).split('\n\n')[1] ?? ''
  const listed = [...list.matchAll(/`([A-Za-z_$][\w$.]*)`/g)].map((m) => m[1]!)
  const tagged = infos.filter((i) => i.experimental).map((i) => i.name)
  expect(listed.sort()).toEqual(tagged.sort())
})
