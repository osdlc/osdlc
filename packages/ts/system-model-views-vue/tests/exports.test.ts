/**
 * Checks on the public surface as a whole: `package.json` `exports` lists the entries tested
 * here, every export has a documentation comment and the `@experimental` tag, every export is
 * used in examples/, and the README names every export and lists the experimental ones.
 *
 * The components are exported from `.vue` files, which the TypeScript program here cannot
 * read. Each component's comment is on its `export` line in src/index.ts, and this test reads
 * it from there.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { describe, expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(PACKAGE_DIR, file), 'utf-8')
const MANIFEST = JSON.parse(read('package.json')) as {
  name: string
  exports: Record<string, unknown>
}
const NAME = MANIFEST.name
const README = read('README.md')

const ENTRIES = [
  { specifier: NAME, entry: 'src/index.ts' },
  { specifier: `${NAME}/render/treemap-svg`, entry: 'src/render/treemap-svg.ts' },
  { specifier: `${NAME}/element`, entry: 'src/element/system-model-graph.ts' },
]
// Entries that are files, not modules to import by name.
const FILES = [`${NAME}/element.css`, `${NAME}/style.css`]

test('exports lists exactly the entries tested here and the two stylesheets', () => {
  const declared = Object.keys(MANIFEST.exports).map((key) =>
    key === '.' ? NAME : `${NAME}/${key.slice(2)}`,
  )
  expect(declared.sort()).toEqual([...ENTRIES.map((e) => e.specifier), ...FILES].sort())
})

const hasExperimental = (declarations: readonly ts.Declaration[] | undefined): boolean =>
  (declarations ?? []).some((d) =>
    ts.getJSDocTags(d).some((t) => t.tagName.text === 'experimental'),
  )

interface Info {
  experimental: boolean
  isValue: boolean
  doc: string
}

/** The documentation comment before a statement, without its `*` margin. */
function leadingDoc(source: string, node: ts.Node): string {
  return (ts.getLeadingCommentRanges(source, node.getFullStart()) ?? [])
    .map((r) => source.slice(r.pos, r.end))
    .filter((c) => c.startsWith('/**'))
    .map((c) =>
      c
        .replace(/^\/\*\*|\*\/$/g, '')
        .split('\n')
        .map((line) => line.replace(/^\s*\*\s?/, ''))
        .join('\n')
        .trim(),
    )
    .join('\n')
}

function readComponents(file: string): Map<string, Info> {
  const source = readFileSync(file, 'utf-8')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out = new Map<string, Info>()
  for (const s of sf.statements) {
    if (
      !ts.isExportDeclaration(s) ||
      !s.moduleSpecifier ||
      !ts.isStringLiteral(s.moduleSpecifier) ||
      !s.moduleSpecifier.text.endsWith('.vue') ||
      !s.exportClause ||
      !ts.isNamedExports(s.exportClause)
    )
      continue
    const doc = leadingDoc(source, s)
    for (const el of s.exportClause.elements)
      out.set(el.name.text, { experimental: /^@experimental\b/m.test(doc), isValue: true, doc })
  }
  return out
}

function readExports(file: string): Map<string, Info> {
  const program = ts.createProgram([file], {
    allowImportingTsExtensions: true,
    noEmit: true,
    types: [],
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
  })
  const checker = program.getTypeChecker()
  const components = readComponents(file)
  const out = new Map<string, Info>()
  for (const exported of checker.getExportsOfModule(
    checker.getSymbolAtLocation(program.getSourceFile(file)!)!,
  )) {
    const component = components.get(exported.name)
    if (component) {
      out.set(exported.name, component)
      continue
    }
    const symbol =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    out.set(exported.name, {
      experimental: hasExperimental(symbol.declarations),
      isValue: (symbol.flags & ts.SymbolFlags.Value) !== 0,
      doc: ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim(),
    })
  }
  return out
}

/** Names imported from each specifier by every file in examples/. */
function importedByExamples(): Map<string, Set<string>> {
  const dir = join(PACKAGE_DIR, 'examples')
  const imported = new Map<string, Set<string>>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const sf = ts.createSourceFile(file, read(`examples/${file}`), ts.ScriptTarget.Latest, true)
    for (const node of sf.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const names = imported.get(node.moduleSpecifier.text) ?? new Set<string>()
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings))
        for (const el of bindings.elements) names.add((el.propertyName ?? el.name).text)
      imported.set(node.moduleSpecifier.text, names)
    }
  }
  return imported
}

const IMPORTED = importedByExamples()

test('examples/ imports only this package, its core, the renderer, vue and vitest', () => {
  const allowed = new Set<string>([
    ...ENTRIES.map((e) => e.specifier),
    '@osdlc/system-model-views',
    '@osdlc/graph-canvas-vue',
    'vitest',
    'vue',
  ])
  expect([...IMPORTED.keys()].filter((s) => !allowed.has(s))).toEqual([])
})

/** The names in backticks in the list that follows `marker`, or null when it is absent. */
function listedAfter(marker: string): string[] | null {
  const start = README.indexOf(marker)
  if (start === -1) return null
  const list = README.slice(start).split('\n\n')[1] ?? ''
  return [...list.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map((m) => m[1]!)
}

for (const { specifier, entry } of ENTRIES) {
  describe(specifier, () => {
    const exports = readExports(join(PACKAGE_DIR, entry))

    test('every export has a documentation comment and is experimental', () => {
      expect(exports.size).toBeGreaterThan(0)
      expect([...exports].filter(([, i]) => i.doc === '').map(([n]) => n)).toEqual([])
      expect([...exports].filter(([, i]) => !i.experimental).map(([n]) => n)).toEqual([])
    })

    test('every export is used by examples/', () => {
      const imported = IMPORTED.get(specifier) ?? new Set<string>()
      expect([...exports.keys()].filter((name) => !imported.has(name))).toEqual([])
    })

    test('the README names every export', () => {
      const named = new Set([...README.matchAll(/`([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))
      expect([...exports.keys()].filter((name) => !named.has(name))).toEqual([])
    })

    test('the README experimental list matches the @experimental tags', () => {
      const listed = listedAfter(`The experimental exports of \`${specifier}\`:`)
      expect(listed).not.toBeNull()
      expect([...listed!].sort()).toEqual([...exports.keys()].sort())
    })
  })
}

test('the README tells the host to import both stylesheets', () => {
  expect(README).toContain(`import '${NAME}/style.css'`)
  expect(README).toContain("import '@osdlc/graph-canvas-vue/style.css'")
})
