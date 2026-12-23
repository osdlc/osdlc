/**
 * Checks on the public surface as a whole: every export has a documentation
 * comment, every value export is used in examples/, `package.json` `exports`
 * lists exactly the entry points tested here, and the README's experimental
 * list matches the `@experimental` tags.
 *
 * The component is exported from a `.vue` file, which the TypeScript program
 * here cannot read. Its documentation comment is on its `export` line in
 * src/index.ts, and this test reads it from there.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'
import { describe, expect, test } from 'vitest'

const PACKAGE_DIR = join(import.meta.dirname, '..')
const PACKAGE_NAME = (
  JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf-8')) as { name: string }
).name

const ENTRIES = [
  { specifier: PACKAGE_NAME, entry: 'src/index.ts' },
  { specifier: `${PACKAGE_NAME}/palette`, entry: 'src/palette.ts' },
]
const STYLESHEET = `${PACKAGE_NAME}/style.css`

test('every entry is in package.json exports', () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf-8')) as {
    exports: Record<string, unknown>
  }
  const declared = Object.keys(pkg.exports).map((key) =>
    key === '.' ? PACKAGE_NAME : `${PACKAGE_NAME}/${key.slice(2)}`,
  )
  expect(declared.sort()).toEqual([...ENTRIES.map((e) => e.specifier), STYLESHEET].sort())
})

const COMPILER_OPTIONS: ts.CompilerOptions = {
  allowImportingTsExtensions: true,
  noEmit: true,
  types: [],
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
}

const hasExperimentalTag = (declarations: readonly ts.Declaration[] | undefined): boolean =>
  (declarations ?? []).some((d) =>
    ts.getJSDocTags(d).some((t) => t.tagName.text === 'experimental'),
  )

interface ExportInfo {
  experimental: boolean
  isValue: boolean
  doc: string
}

/** The documentation comment before a statement, without its `*` margin. */
function leadingDoc(source: string, node: ts.Node): string {
  const ranges = ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []
  return ranges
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

/** The components: names exported from a `.vue` file, with the comment on their `export` line. */
function readComponents(entryFile: string): Map<string, ExportInfo> {
  const source = readFileSync(entryFile, 'utf-8')
  const sf = ts.createSourceFile(entryFile, source, ts.ScriptTarget.Latest, true)
  const out = new Map<string, ExportInfo>()
  for (const statement of sf.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.endsWith('.vue') ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue
    }
    const doc = leadingDoc(source, statement)
    for (const element of statement.exportClause.elements) {
      out.set(element.name.text, {
        experimental: /^@experimental\b/m.test(doc),
        isValue: true,
        doc,
      })
    }
  }
  return out
}

function readExports(entryFile: string): Map<string, ExportInfo> {
  const program = ts.createProgram([entryFile], COMPILER_OPTIONS)
  const checker = program.getTypeChecker()
  const module = checker.getSymbolAtLocation(program.getSourceFile(entryFile)!)!
  const components = readComponents(entryFile)
  const out = new Map<string, ExportInfo>()
  for (const exported of checker.getExportsOfModule(module)) {
    const component = components.get(exported.name)
    if (component) {
      out.set(exported.name, component)
      continue
    }
    const symbol =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    out.set(exported.name, {
      experimental: hasExperimentalTag(symbol.declarations),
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
    const sf = ts.createSourceFile(
      file,
      readFileSync(join(dir, file), 'utf-8'),
      ts.ScriptTarget.Latest,
      true,
    )
    for (const node of sf.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const names = imported.get(node.moduleSpecifier.text) ?? new Set<string>()
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) names.add((el.propertyName ?? el.name).text)
      }
      imported.set(node.moduleSpecifier.text, names)
    }
  }
  return imported
}

const IMPORTED = importedByExamples()
const README = readFileSync(join(PACKAGE_DIR, 'README.md'), 'utf-8')

test('the tests resolve the package name to the source, so examples/ need no build', async () => {
  const [entry, source, palette, paletteSource] = await Promise.all([
    import('@osdlc/graph-canvas-vue'),
    import('../src/index.ts'),
    import('@osdlc/graph-canvas-vue/palette'),
    import('../src/palette.ts'),
  ])
  expect(entry.GraphCanvas).toBe(source.GraphCanvas)
  expect(palette.surface).toBe(paletteSource.surface)
})

test('examples/ imports the package name, vue and vitest only', () => {
  const allowed = new Set<string>([...ENTRIES.map((e) => e.specifier), 'vitest', 'vue'])
  expect([...IMPORTED.keys()].filter((s) => !allowed.has(s) && !s.startsWith('node:'))).toEqual([])
})

/** The names in backticks in the list that follows `marker`, or null when the marker is absent. */
function listedAfter(marker: string): string[] | null {
  const start = README.indexOf(marker)
  if (start === -1) return null
  const list = README.slice(start).split('\n\n')[1] ?? ''
  return [...list.matchAll(/`([A-Za-z_$][\w$.]*)`/g)].map((m) => m[1]!)
}

for (const { specifier, entry } of ENTRIES) {
  describe(specifier, () => {
    const exports = readExports(join(PACKAGE_DIR, entry))

    test('the entry point exports something', () => {
      expect(exports.size).toBeGreaterThan(0)
    })

    test('every export has a documentation comment', () => {
      expect([...exports].filter(([, info]) => info.doc === '').map(([name]) => name)).toEqual([])
    })

    test('every value export is used by examples/', () => {
      const imported = IMPORTED.get(specifier) ?? new Set<string>()
      expect(
        [...exports]
          .filter(([name, info]) => info.isValue && !imported.has(name))
          .map(([name]) => name),
      ).toEqual([])
    })

    test('the README experimental list matches the @experimental tags', () => {
      const tagged = [...exports].filter(([, info]) => info.experimental).map(([name]) => name)
      const listed = listedAfter(`The experimental exports of \`${specifier}\`:`)
      if (tagged.length === 0) {
        expect(listed).toBeNull()
        return
      }
      expect(listed).not.toBeNull()
      expect([...listed!].sort()).toEqual([...tagged].sort())
    })
  })
}

describe(STYLESHEET, () => {
  test('the README tells the host to import it', () => {
    expect(README).toContain(`import '${STYLESHEET}'`)
  })
})

describe('the --d-viz-* token contract', () => {
  const source = readFileSync(join(PACKAGE_DIR, 'src/palette.ts'), 'utf-8')
  const used = new Set(source.match(/--d-viz-[a-z0-9-]+/g) ?? [])

  test('the README lists every token the palette reads', () => {
    const listed = new Set(README.match(/--d-viz-[a-z0-9-]+/g) ?? [])
    expect([...used].filter((t) => !listed.has(t))).toEqual([])
  })
})
