/** Completion-source tests against the stub provider. */

import assert from 'node:assert/strict'
import { describe, expect, test } from 'vitest'
import { type Completion, CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import { renderToHtmlSync, sliceEmbed } from '@osdlc/markdown-render'
import { anchorContext } from '../src/anchors.ts'
import { tagCompletionSource, wikilinkCompletionSource } from '../src/autocomplete.ts'
import type { MarkdownEditorOptions } from '../src/index.ts'
import { makeState, stubProvider } from './helpers.ts'

function context(doc: string, pos: number, overrides?: Partial<MarkdownEditorOptions>) {
  return new CompletionContext(
    makeState(doc, { selection: pos, ...(overrides !== undefined ? { overrides } : {}) }),
    pos,
    false,
  )
}

/**
 * Apply `label`'s completion from `result` to `doc` with the cursor at `pos`,
 * and return the new doc. Wikilink completions apply through a function that
 * reads only `view.state` and calls `view.dispatch`, so a stand-in view
 * covers them without a DOM.
 */
function accept(doc: string, pos: number, result: CompletionResult, label: string): string {
  const option = result.options.find((o) => o.label === label)
  assert.ok(option && typeof option.apply === 'function', `no function completion for ${label}`)
  let state = makeState(doc, { selection: pos })
  const view = {
    get state() {
      return state
    },
    dispatch(spec: Parameters<EditorView['dispatch']>[0]) {
      state = state.update(spec).state
    },
  } as unknown as EditorView
  option.apply(view, option as Completion, result.from, result.to ?? pos)
  return state.doc.toString()
}

describe('wikilink completion', () => {
  test('[[Al yields the note plus its alias entries', async () => {
    const result = await wikilinkCompletionSource(context('see [[Al', 8))
    // Narrows as well as asserts, which `not.toBeNull()` cannot; every line
    // below reads through `result`, so one check serves them all.
    assert.ok(result, '`[[Al` must produce a completion result')
    expect(result.from).toBe(6)
    const labels = result.options.map((option) => option.label)
    expect(labels).toEqual(['Alpha', 'Alpha Prime', 'The First'])
    expect(result.options[0]).toEqual(
      expect.objectContaining({ label: 'Alpha', detail: 'notes/alpha.md' }),
    )
    expect(accept('see [[Al', 8, result, 'Alpha')).toBe('see [[Alpha]]')
    // Completing an alias inserts the piped form.
    expect(accept('see [[Al', 8, result, 'Alpha Prime')).toBe('see [[Alpha|Alpha Prime]]')
    expect(String(result.validFor)).toBe(String(/^[^[\]|#]*$/))
  })

  test('empty query lists every note', async () => {
    const result = await wikilinkCompletionSource(context('[[', 2))
    expect(result?.options.map((option) => option.label)).toContain('Beta')
  })

  test('no trigger without [[', async () => {
    expect(await wikilinkCompletionSource(context('plain text', 5))).toBeNull()
  })

  test('no trigger inside a code fence', async () => {
    expect(await wikilinkCompletionSource(context('```\n[[Al\n```', 8))).toBeNull()
  })

  test('no trigger inside inline code', async () => {
    expect(await wikilinkCompletionSource(context('`x [[Al` y', 7))).toBeNull()
  })
})

describe('wikilink heading completion', () => {
  const DOC = '# One\n\n## Two\n\n'

  test('[[# lists the current note headings', async () => {
    const doc = `${DOC}[[#`
    const result = await wikilinkCompletionSource(context(doc, doc.length))
    assert.ok(result, '`[[#` must produce a completion result')
    expect(result.from).toBe(DOC.length + 2)
    expect(result.options.map((option) => option.label)).toEqual(['One', 'Two'])
    expect(result.options[0]).toEqual(expect.objectContaining({ label: 'One', detail: 'H1' }))
    expect(result.options[1]).toEqual(expect.objectContaining({ label: 'Two', detail: 'H2' }))
    expect(accept(doc, doc.length, result, 'Two')).toBe(`${DOC}[[#Two]]`)
  })

  test('[[#query filters the current note headings', async () => {
    const doc = `${DOC}[[#tw`
    const result = await wikilinkCompletionSource(context(doc, doc.length))
    expect(result?.options.map((option) => option.label)).toEqual(['Two'])
  })

  test('[[Note# calls searchHeadings with the resolved path and query', async () => {
    const calls: [string, string][] = []
    const doc = '[[Alpha#se'
    const result = await wikilinkCompletionSource(
      context(doc, doc.length, {
        provider: {
          ...stubProvider(),
          async searchHeadings(notePath, q) {
            calls.push([notePath, q])
            return [{ heading: 'Section', depth: 2, line: 4 }]
          },
        },
      }),
    )
    expect(calls).toEqual([['notes/alpha.md', 'se']])
    assert.ok(result, '`[[Alpha#` must produce a completion result')
    expect(result.from).toBe(2)
    expect(result.options).toEqual([expect.objectContaining({ label: 'Section', detail: 'H2' })])
    expect(accept(doc, doc.length, result, 'Section')).toBe('[[Alpha#Section]]')
  })

  test('provider without searchHeadings yields null, no throw', async () => {
    expect(await wikilinkCompletionSource(context('[[Alpha#se', 10))).toBeNull()
  })

  test('unresolvable note yields null', async () => {
    const doc = '[[Nope#x'
    const result = await wikilinkCompletionSource(
      context(doc, doc.length, {
        provider: {
          ...stubProvider(),
          async searchHeadings() {
            throw new Error('must not be called for a missing note')
          },
        },
      }),
    )
    expect(result).toBeNull()
  })

  test('no trigger inside a code fence', async () => {
    expect(await wikilinkCompletionSource(context('```\n[[#a\n```', 8))).toBeNull()
  })
})

describe('tag completion', () => {
  test('#pro yields matching tags with counts', async () => {
    const result = await tagCompletionSource(context('tag #pro', 8))
    assert.ok(result, '`#pro` must produce a completion result')
    expect(result.from).toBe(4)
    expect(result.options.map((option) => option.label)).toEqual([
      '#project/alpha',
      '#project/beta',
    ])
    expect(result.options[0]).toEqual(
      expect.objectContaining({ label: '#project/alpha', detail: '3', apply: '#project/alpha' }),
    )
  })

  test('no trigger mid-word', async () => {
    expect(await tagCompletionSource(context('abc#tag', 7))).toBeNull()
  })

  test('no trigger inside a code fence', async () => {
    expect(await tagCompletionSource(context('```\n#pro\n```', 8))).toBeNull()
  })
})

describe('completion edge cases', () => {
  const unicodeTags = (): Partial<MarkdownEditorOptions> => ({
    provider: {
      ...stubProvider(),
      async searchTags(q) {
        return [
          { tag: 'über', count: 1 },
          { tag: 'café', count: 2 },
        ].filter((t) => t.tag.includes(q))
      },
    },
  })

  test('completing a note inside an existing [[...]] reuses its closing brackets', async () => {
    const doc = 'see [[Al]] here'
    const result = await wikilinkCompletionSource(context(doc, 8))
    assert.ok(result)
    expect(accept(doc, 8, result, 'Alpha')).toBe('see [[Alpha]] here')
  })

  test('a result inside an existing [[...]] ends at the cursor, so filtering sees only the query', async () => {
    // Why the result must not reach over the `]]`: see applyWikilink in src/autocomplete.ts.
    const doc = 'see [[Al]] here'
    const result = await wikilinkCompletionSource(context(doc, 8))
    assert.ok(result && result.validFor instanceof RegExp)
    expect(result.to).toBeUndefined()
    expect(result.validFor.test(doc.slice(result.from, 8))).toBe(true)
  })

  test('completing a heading inside an existing [[#...]] reuses its closing brackets', async () => {
    const doc = '# One\n\nsee [[#On]] x'
    const pos = doc.indexOf(']]')
    const result = await wikilinkCompletionSource(context(doc, pos))
    assert.ok(result)
    expect(accept(doc, pos, result, 'One')).toBe('# One\n\nsee [[#One]] x')
  })

  test('a tag with a non-ASCII letter keeps completing', async () => {
    const result = await tagCompletionSource(context('see #café', 9, unicodeTags()))
    assert.ok(result, '`#café` must produce a completion result')
    expect(result.from).toBe(4)
    expect(result.options.map((o) => o.label)).toEqual(['#café'])
    expect(result.validFor instanceof RegExp && result.validFor.test('#café')).toBe(true)
  })

  test('a tag starting with a non-ASCII letter completes', async () => {
    const result = await tagCompletionSource(context('see #ü', 6, unicodeTags()))
    expect(result?.options.map((o) => o.label)).toEqual(['#über'])
  })

  test('no tag completion after a quote, where the parser opens no tag', async () => {
    expect(await tagCompletionSource(context('say "#pro', 9))).toBeNull()
  })

  test('no tag completion for the # of a [[# heading link', async () => {
    expect(await tagCompletionSource(context('# One\n\nsee [[#', 14))).toBeNull()
  })
})

describe('heading completion for headings a link cannot spell', () => {
  test.each([
    ['See [docs](x.md) now', 'See docs now'],
    ['Uses [[Alpha]] and [[Beta|the other]]', 'Uses Alpha and the other'],
    ['A | B [draft]', 'A B draft'],
    ['C# notes', 'C# notes'],
    ['arr[0] \\[draft\\]', 'arr 0 draft'],
    ['back [x\\]', 'back x'],
    ['`a|b` code', 'a b code'],
    ['**[bold](x)** y', 'bold y'],
    ['_[tilted](x)_ snake_case', 'tilted snake_case'],
    ['Note [^1]', 'Note 1'],
    ['[one] ^blk', 'one'],
  ])('%s is linked as %s', async (heading, fragment) => {
    const body = `# ${heading}\n\ntext\n\n`
    const doc = `${body}[[#`
    const result = await wikilinkCompletionSource(context(doc, doc.length))
    assert.ok(result, '`[[#` must produce a completion result')
    const written = accept(doc, doc.length, result, heading)
    expect(written).toBe(`${body}[[#${fragment}]]`)
    // The whole text reads back as one link, here and in the renderer, and it
    // reaches the heading.
    const state = makeState(written, { selection: written.length - 3 })
    expect(anchorContext(state).link).toMatchObject({ target: `#${fragment}` })
    expect(renderToHtmlSync(`[[#${fragment}]]`)).not.toContain('[[')
    expect(sliceEmbed(body, { heading: fragment })).toContain('text')
  })

  test('a heading with no words left is not offered', async () => {
    const doc = '# []\n\n# Real\n\n[[#'
    const result = await wikilinkCompletionSource(context(doc, doc.length))
    expect(result?.options.map((option) => option.label)).toEqual(['Real'])
  })
})
