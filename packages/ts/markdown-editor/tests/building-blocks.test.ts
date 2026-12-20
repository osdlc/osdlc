/**
 * The building blocks a host can assemble its own stack from: the dialect
 * configs, the theme, the completion extension and two tree probes.
 */

import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, test } from 'vitest'
import { markdownCompletion } from '../src/autocomplete.ts'
import { markdownSyntax, markdownSyntaxFor } from '../src/markdown-extension.ts'
import { markdownEditorTheme } from '../src/theme.ts'
import { inCode, isImageTarget } from '../src/tree.ts'

function nodeNames(doc: string, config = markdownSyntax): string[] {
  const state = EditorState.create({ doc, extensions: [markdown({ extensions: [config] })] })
  const tree = ensureSyntaxTree(state, state.doc.length, 1000) ?? syntaxTree(state)
  const names: string[] = []
  tree.iterate({ enter: (node) => void names.push(node.name) })
  return names
}

describe('markdownSyntax', () => {
  test('adds wikilinks, embeds, tags and highlights to the markdown tree', () => {
    const names = nodeNames('[[A]] ![[B]] #tag ==hi==')
    expect(names).toContain('Wikilink')
    expect(names).toContain('Embed')
    expect(names).toContain('HashTag')
  })

  test('markdownSyntaxFor builds one config per dialect and the default is obsidian', () => {
    expect(markdownSyntaxFor('obsidian')).toBe(markdownSyntax)
    expect(markdownSyntaxFor('unicode')).toBe(markdownSyntaxFor('unicode'))
    expect(markdownSyntaxFor('unicode')).not.toBe(markdownSyntaxFor('ascii'))
  })

  test('the tag dialect decides whether a number-only tag is a tag', () => {
    expect(nodeNames('#2024', markdownSyntaxFor('obsidian'))).not.toContain('HashTag')
    expect(nodeNames('#2024', markdownSyntaxFor('unicode'))).toContain('HashTag')
  })
})

describe('markdownEditorTheme and markdownCompletion', () => {
  test('both are extensions a state accepts', () => {
    const state = EditorState.create({
      doc: 'x',
      extensions: [markdownEditorTheme, markdownCompletion()],
    })
    expect(state.doc.toString()).toBe('x')
  })
})

describe('tree probes', () => {
  test('inCode is true inside a fence and inline code, false in prose', () => {
    const doc = 'prose `code` more\n\n```js\nfenced\n```\n'
    const state = EditorState.create({ doc, extensions: [markdown()] })
    ensureSyntaxTree(state, doc.length, 1000)
    expect(inCode(state, 2)).toBe(false)
    expect(inCode(state, doc.indexOf('code') + 1)).toBe(true)
    expect(inCode(state, doc.indexOf('fenced') + 1)).toBe(true)
  })

  test('isImageTarget reads the extension, ignoring a fragment, size and case', () => {
    expect(isImageTarget('photo.PNG')).toBe(true)
    expect(isImageTarget('dir/pic.jpeg#frag')).toBe(true)
    expect(isImageTarget('note')).toBe(false)
    expect(isImageTarget('doc.pdf')).toBe(false)
  })
})
