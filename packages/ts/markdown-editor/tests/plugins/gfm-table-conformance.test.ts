/**
 * `@osdlc/gfm-table`'s `splitRow` against the Lezer tree: over the table
 * corpus and the escape edge cases, every header and body row splits at the
 * row's own `TableDelimiter` children, into the cells `tableModel` reads.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { readdirSync, readFileSync } = await import('node:fs')
const { join } = await import('node:path')
const { syntaxTree } = await import('@codemirror/language')
const { splitRow } = await import('@osdlc/gfm-table')
const { tableModel } = await import('../../src/plugins/table-model.ts')
const { makeState } = await import('../helpers.ts')

const CORPUS = join(import.meta.dirname, '../fixtures/corpus')

const EDGE_CASES = [
  '| a \\| b | c |\n| --- | --- |\n| x\\\\| y | z |\n| x\\\\\\| y | z |',
  'a | b\n--- | ---\n`c|d` | \\e|\n|| x |',
  '> | q | r |\n> | - | - |\n> | s\\\\ | t \\| u |',
  '- | l | m |\n  | :-: | --: |\n  | n | o\\|p |  ',
].join('\n\n')

/** Every row checked: its Lezer pipes, and the cells `splitRow` reads from its text. */
function checkDoc(doc: string): number {
  const state = makeState(doc)
  let rows = 0
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name !== 'Table') return
      const model = tableModel(state, ref.node)
      for (let child = ref.node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'TableHeader' && child.name !== 'TableRow') continue
        const pipes: number[] = []
        for (let leaf = child.firstChild; leaf; leaf = leaf.nextSibling) {
          if (leaf.name === 'TableDelimiter') pipes.push(leaf.from)
        }
        const row = splitRow(state.sliceDoc(child.from, child.to), child.from)
        expect(row.pipes).toEqual(pipes)
        expect(row).toEqual(model.rows.find((r) => r.from === child.from)!)
        rows++
      }
      return false
    },
  })
  return rows
}

describe('splitRow agrees with Lezer', () => {
  const files = readdirSync(CORPUS).filter((name) => /^tables.*\.md$/.test(name))

  test('the corpus has table fixtures', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const name of files) {
    test(name, () => {
      expect(checkDoc(readFileSync(join(CORPUS, name), 'utf8'))).toBeGreaterThan(0)
    })
  }

  test('escape edge cases', () => {
    expect(checkDoc(EDGE_CASES)).toBe(10)
  })
})
