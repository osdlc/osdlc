/** Pure tree tests for the `HashTag` rule, which comes from `@osdlc/markdown-tags`. */

import { expect, test } from 'vitest'
import { syntaxTree } from '@codemirror/language'
import type { TagDialect } from '@osdlc/markdown-tags'
import { makeState } from '../helpers.ts'

function tags(doc: string, tagDialect?: TagDialect): string[] {
  const state = makeState(doc, tagDialect ? { overrides: { tagDialect } } : {})
  const out: string[] = []
  syntaxTree(state).iterate({
    enter(ref) {
      if (ref.name === 'HashTag') out.push(state.sliceDoc(ref.from, ref.to))
    },
  })
  return out
}

test('the default dialect is obsidian', () => {
  expect(tags('#2024 (#draft) #santé')).toEqual(['#draft', '#santé'])
})

test('a non-default dialect changes what is a tag', () => {
  expect(tags('#2024 (#draft) #santé', 'unicode')).toEqual(['#2024', '#santé'])
  expect(tags('#2024 (#draft) #santé', 'ascii')).toEqual(['#draft', '#sant'])
})

test('a # after [, {, quote marks or a non-space starts no tag', () => {
  expect(tags('[#a] {#b} \'#c\' "#d" x#e')).toEqual([])
})

test('code, a fence and a link destination hold no tag', () => {
  expect(tags('`#a` [see](#section)\n\n~~~\n#b\n~~~\n\n#c')).toEqual(['#c'])
})

test('a tag reads whole code points', () => {
  expect(tags('#\u{1D400}b x')).toEqual(['#\u{1D400}b'])
})
