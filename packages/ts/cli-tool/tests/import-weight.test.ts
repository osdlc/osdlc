/**
 * The root import stays light: nothing it reaches may load config-layers'
 * index module (and through it yaml and zod). A CLI pays that load time on
 * every run.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import ts from 'typescript'
import { expect, test } from 'vitest'

const SRC = join(import.meta.dirname, '..', 'src')
/** The specifiers of `file`'s import and export statements. A dynamic `import()` is not one. */
function staticSpecifiers(file: string): string[] {
  const parsed = ts.createSourceFile(file, readFileSync(file, 'utf-8'), ts.ScriptTarget.ESNext)
  return parsed.statements.flatMap((s) =>
    (ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) &&
    s.moduleSpecifier !== undefined &&
    ts.isStringLiteral(s.moduleSpecifier)
      ? [s.moduleSpecifier.text]
      : [],
  )
}

/**
 * Every package specifier (not relative) in the `src/` files reachable from
 * `entries` through import and export statements: what loading them loads.
 */
function packageSpecifiers(...entries: string[]): Set<string> {
  const out = new Set<string>()
  const queue = entries.map((e) => join(SRC, e))
  const seen = new Set(queue)
  for (const file of queue) {
    for (const name of staticSpecifiers(file)) {
      if (name.startsWith('.')) {
        const next = join(dirname(file), name)
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      } else if (!name.startsWith('node:')) out.add(name)
    }
  }
  return out
}

test('the dev verbs do load zod, which is why cli.ts imports them dynamically', () => {
  expect([...packageSpecifiers('devlink/dev-app.ts')]).toContain('zod')
  expect(staticSpecifiers(join(SRC, 'devlink/cli.ts'))).not.toContain('./dev-app.ts')
})

for (const entry of [
  'index.ts',
  'devlink/index.ts',
  'define-cli.ts',
  'io.ts',
  'prompt.ts',
  'exit.ts',
]) {
  test(`${entry} imports only the light config-layers subpaths, never yaml or zod`, () => {
    const heavy = [...packageSpecifiers(entry)].filter(
      (s) =>
        s === 'yaml' ||
        s === 'zod' ||
        (s.startsWith('@osdlc/config-layers') &&
          !['@osdlc/config-layers/dirs', '@osdlc/config-layers/did-you-mean'].includes(s)),
    )
    expect(heavy).toEqual([])
  })
}

test('only the mcp entry loads the MCP SDK', () => {
  const others = packageSpecifiers(
    'index.ts',
    'command/index.ts',
    'config-command.ts',
    'trust-command.ts',
    'guide.ts',
    'testing.ts',
    'http/index.ts',
  )
  expect([...others].filter((s) => s.startsWith('@modelcontextprotocol/'))).toEqual([])
  const mcp = packageSpecifiers('mcp/index.ts')
  expect([...mcp].some((s) => s.startsWith('@modelcontextprotocol/'))).toBe(true)
}, 30_000)

test('the root entry loads only these packages', () => {
  // @osdlc/ux is the color and terminal-text rule; its root import costs a few
  // milliseconds. @osdlc/etag-write, for the update check's cache, imports
  // only node: modules. Anything new here needs the same check.
  expect([...packageSpecifiers('index.ts')].sort()).toEqual([
    '@osdlc/config-layers/did-you-mean',
    '@osdlc/config-layers/dirs',
    '@osdlc/etag-write',
    '@osdlc/result',
    '@osdlc/ux',
    'commander',
  ])
})
