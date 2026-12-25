/**
 * Each entry point's exports as the TypeScript compiler sees them, with the
 * TSDoc each one carries, for the tests that pin the public surface.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')

/** One export of an entry point. */
export interface ApiItem {
  name: string
  /** Whether it is a value (a function, class or constant) and not only a type. */
  value: boolean
  /** Its TSDoc text, or the export line's when the declaration has none. */
  docs: string
  /** The TSDoc tags it carries, by name, such as `experimental`. */
  tags: string[]
}

let program: ts.Program | undefined

/** The program over every entry point, made once. */
function entryProgram(): ts.Program {
  if (program) return program
  const file = join(pkg, 'tsconfig.json')
  const config = ts.readConfigFile(file, (p) => ts.sys.readFile(p))
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, pkg, undefined, file)
  const entries = ['index', 'plugin', 'testing'].map((e) => join(pkg, 'src', `${e}.ts`))
  program = ts.createProgram(entries, { ...parsed.options, noEmit: true })
  return program
}

/** The JSDoc written on the export statement that names `symbol`, if any. */
function exportLineDocs(symbol: ts.Symbol): string {
  for (const d of symbol.declarations ?? []) {
    const statement = ts.isExportSpecifier(d) ? d.parent.parent : undefined
    if (!statement) continue
    const text = ts
      .getJSDocCommentsAndTags(statement)
      .map((j) => (ts.isJSDoc(j) ? ts.getTextOfJSDocComment(j.comment) : undefined))
      .filter((c): c is string => c !== undefined)
      .join('\n')
    if (text !== '') return text
  }
  return ''
}

/** The exports of `src/<entry>.ts`, by name. */
export function apiOf(entry: 'index' | 'plugin' | 'testing'): ApiItem[] {
  const p = entryProgram()
  const checker = p.getTypeChecker()
  const source = p.getSourceFile(join(pkg, 'src', `${entry}.ts`))!
  const module = checker.getSymbolAtLocation(source)!
  return checker
    .getExportsOfModule(module)
    .map((symbol) => {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
      const docs =
        ts.displayPartsToString(target.getDocumentationComment(checker)) || exportLineDocs(symbol)
      return {
        name: symbol.name,
        value: (target.flags & ts.SymbolFlags.Value) !== 0,
        docs,
        tags: target.getJsDocTags(checker).map((t) => t.name),
      }
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
