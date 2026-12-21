/**
 * The API tiers: every export of the three entry points has a doc comment,
 * carries `@experimental` exactly when the README's Stability section does not
 * list it as stable, and the README lists nothing that is not exported.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { expect, test } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const entries = ['src/index.ts', 'src/vue/index.ts', 'src/limits.ts']

function stableNames(): Set<string> {
  const readme = readFileSync(`${root}README.md`, 'utf8')
  const section = /## Stability\n([\s\S]*?)\n## /.exec(readme)?.[1] ?? ''
  const stable =
    /\*\*Stable\*\*[\s\S]*?:\n\n([\s\S]*?)\n\n\*\*Experimental/.exec(section)?.[1] ?? ''
  return new Set([...stable.matchAll(/`([A-Za-z0-9_]+)`/g)].map((m) => m[1] as string))
}

interface ExportInfo {
  name: string
  documented: boolean
  experimental: boolean
}

function exportsOf(): ExportInfo[] {
  const program = ts.createProgram(
    entries.map((e) => root + e),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
    },
  )
  const checker = program.getTypeChecker()
  const found = new Map<string, ExportInfo>()
  for (const entry of entries) {
    const file = program.getSourceFile(root + entry)
    const moduleSymbol = file && checker.getSymbolAtLocation(file)
    if (!moduleSymbol) throw new Error(`no module symbol for ${entry}`)
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
      const first = target.declarations?.[0]
      if (!first || first.getSourceFile().fileName.includes('node_modules')) continue
      const decl: ts.Node = ts.isVariableDeclaration(first) ? first.parent.parent : first
      const tags = ts.getJSDocTags(decl).map((tag) => tag.tagName.text)
      found.set(exported.name, {
        name: exported.name,
        documented: ts.getJSDocCommentsAndTags(decl).length > 0,
        experimental: tags.includes('experimental'),
      })
    }
  }
  return [...found.values()]
}

const infos = exportsOf()
const stable = stableNames()

test('the README lists the stable items', () => {
  expect(stable.size).toBeGreaterThanOrEqual(28)
})

test('every stable item is exported', () => {
  const exported = new Set(infos.map((i) => i.name))
  expect([...stable].filter((name) => !exported.has(name))).toEqual([])
})

test('every export has a doc comment', () => {
  expect(infos.filter((i) => !i.documented).map((i) => i.name)).toEqual([])
})

test('an export is tagged @experimental exactly when the README does not list it as stable', () => {
  const wrong = infos.filter((i) => i.experimental === stable.has(i.name)).map((i) => i.name)
  expect(wrong).toEqual([])
})
