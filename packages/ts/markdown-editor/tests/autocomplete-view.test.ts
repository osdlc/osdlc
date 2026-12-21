/**
 * Wikilink completion through a real EditorView under happy-dom: CodeMirror's
 * own filtering and apply, which the source-level tests in
 * autocomplete.test.ts do not run.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test, vi } = await import('vitest')
const { EditorView } = await import('@codemirror/view')
const { acceptCompletion, currentCompletions, startCompletion } =
  await import('@codemirror/autocomplete')
const { makeState } = await import('./helpers.ts')

type View = import('@codemirror/view').EditorView

/** Wait until the open completion list is non-empty; throw if it never is. */
function waitForCompletions(view: View): Promise<string[]> {
  return vi.waitFor(
    () => {
      const labels = currentCompletions(view.state).map((c) => c.label)
      if (labels.length === 0) throw new Error('completion list never opened with options')
      return labels
    },
    { timeout: 2000, interval: 10 },
  )
}

/**
 * Accept the selected completion. CodeMirror ignores accepts for its
 * `interactionDelay` after the list opens, so retry until one lands.
 */
function accept(view: View): Promise<void> {
  return vi.waitFor(
    () => {
      if (!acceptCompletion(view)) throw new Error('completion was never accepted')
    },
    { timeout: 2000, interval: 10 },
  )
}

/** Mount `doc` with the cursor at `pos`, open completion, run `body`, tear down. */
async function withCompletion(
  doc: string,
  pos: number,
  body: (view: View, labels: string[]) => void | Promise<void>,
): Promise<void> {
  const view = new EditorView({ state: makeState(doc, { selection: pos }), parent: document.body })
  try {
    startCompletion(view)
    await body(view, await waitForCompletions(view))
  } finally {
    view.destroy()
  }
}

describe('wikilink completion in a live view', () => {
  test('inside an existing [[...]] it lists notes and reuses the brackets', async () => {
    await withCompletion('see [[Al]] here', 8, async (view, labels) => {
      expect(labels).toContain('Alpha')
      await accept(view)
      expect(view.state.doc.toString()).toBe('see [[Alpha]] here')
    })
  })

  test('inside an empty [[]] it lists every note', async () => {
    await withCompletion('[[]]', 2, (_view, labels) => {
      expect(labels).toContain('Beta')
    })
  })

  test('at an unclosed [[ it adds the closing brackets', async () => {
    await withCompletion('see [[Al', 8, async (view) => {
      await accept(view)
      expect(view.state.doc.toString()).toBe('see [[Alpha]]')
    })
  })
})
