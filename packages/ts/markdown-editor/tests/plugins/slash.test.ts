/**
 * Slash-menu tests: trigger rules, grouping, keyword filtering, slash:false
 * exclusion, and the delete-then-run apply path against a real EditorView
 * under happy-dom (registered before any DOM-touching import, same pattern
 * as clicks.test.ts).
 */

// Static: assertion-signature narrowing needs a statically typed import,
// and node:assert touches no DOM, so hoisting above the registration is safe.
import assert from 'node:assert/strict'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { CompletionContext } = await import('@codemirror/autocomplete')
const { EditorView } = await import('@codemirror/view')
const { slashCommand, slashCompletionSource } = await import('../../src/plugins/slash.ts')
const { makeState } = await import('../helpers.ts')

type Completion = import('@codemirror/autocomplete').Completion
type CompletionSection = import('@codemirror/autocomplete').CompletionSection
type MarkdownEditorOptions = import('../../src/index.ts').MarkdownEditorOptions

function complete(doc: string, pos: number, overrides?: Partial<MarkdownEditorOptions>) {
  const state = makeState(doc, {
    selection: pos,
    ...(overrides !== undefined ? { overrides } : {}),
  })
  return slashCompletionSource(new CompletionContext(state, pos, false))
}

function sectionName(option: Completion): string | undefined {
  return typeof option.section === 'string'
    ? option.section
    : (option.section as CompletionSection | undefined)?.name
}

describe('slash trigger', () => {
  test('/ at line start yields grouped options', () => {
    const result = complete('/', 1)
    assert.ok(result, '`/` at line start must produce a completion result')
    expect(result.from).toBe(0)
    expect(result.filter).toBe(false)
    expect(result.options.length).toBeGreaterThan(10)
    const names = new Set(result.options.map(sectionName))
    for (const name of ['heading', 'list', 'block', 'insert']) expect(names).toContain(name)
  })

  test('/ after an indentation-only prefix triggers', () => {
    const result = complete('  /', 3)
    assert.ok(result, 'indented `/` must produce a completion result')
    expect(result.from).toBe(2)
  })

  test('no trigger mid-word', () => {
    expect(complete('ab/', 3)).toBeNull()
  })

  test('no trigger when the line prefix has non-whitespace', () => {
    expect(complete('x /', 3)).toBeNull()
  })

  test('no trigger inside a fenced code block', () => {
    expect(complete('```\n/h\n```', 6)).toBeNull()
  })
})

describe('slash options', () => {
  test('heading.1 appears in the heading section, with its command reachable', () => {
    const result = complete('/', 1)
    const option = result?.options.find((o) => o.label === 'Heading 1')
    assert.ok(option, 'Heading 1 must be listed')
    expect(sectionName(option)).toBe('heading')
    expect(option.detail).toBe('# heading')
    const command = slashCommand(option)
    expect(command?.id).toBe('heading.1')
    expect(command?.icon).toBe('i-lucide-heading-1')
  })

  test('typing a slash keyword filters to the command', () => {
    const result = complete('/h1', 3)
    expect(result?.options.map((o) => o.label)).toEqual(['Heading 1'])
  })

  test('sibling-plugin commands appear generically via their keywords', () => {
    const result = complete('/table', 6)
    const option = result?.options.find((o) => o.label === 'Insert table')
    assert.ok(option, 'Insert table must match its `table` keyword')
    expect(sectionName(option)).toBe('insert')
    // The row/column table commands are enabled only inside a table, so the
    // enabled filter keeps them out of the menu here — generically, by state.
    expect(result?.options.some((o) => slashCommand(o)?.id === 'table.row.insert-below')).toBe(
      false,
    )
  })

  test('label text matches too', () => {
    const labels = complete('/quote', 6)?.options.map((o) => o.label) ?? []
    expect(labels).toContain('Quote')
  })

  test('a query matching nothing yields null', () => {
    expect(complete('/zzzznothing', 12)).toBeNull()
  })

  test('commands with slash: false are excluded', () => {
    const labels = complete('/', 1)?.options.map((o) => o.label) ?? []
    expect(labels).not.toContain('Toggle source mode')
    expect(labels).not.toContain('Save')
  })
})

describe('slash apply', () => {
  test('deletes the /query text and runs the command', () => {
    const state = makeState('/h1', { selection: 3 })
    const result = slashCompletionSource(new CompletionContext(state, 3, false))
    assert.ok(result, '`/h1` must produce a completion result')
    const option = result.options.find((o) => o.label === 'Heading 1')
    assert.ok(option, 'Heading 1 must be listed for `/h1`')
    assert.ok(typeof option.apply === 'function', 'slash options must apply via a function')

    const view = new EditorView({ state, parent: document.body })
    try {
      option.apply(view, option, result.from, 3)
      expect(view.state.doc.toString()).toBe('# ')
    } finally {
      view.destroy()
    }
  })
})
