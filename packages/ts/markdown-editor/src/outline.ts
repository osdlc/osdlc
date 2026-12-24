/**
 * Document outline from the syntax tree: one entry per ATX heading.
 */

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import type { OutlineEntry } from './types.ts'

/** A heading and where it starts, which an {@link OutlineEntry} leaves out. */
export interface Heading {
  from: number
  depth: number
  text: string
}

/** The ATX headings of `tree`, a parse of `state`'s document. */
export function headingsIn(state: EditorState, tree: Tree): Heading[] {
  const headings: Heading[] = []
  tree.iterate({
    enter(ref) {
      const match = /^ATXHeading(\d)$/.exec(ref.name)
      if (!match) return
      // The text sits between the opening HeaderMark and, when there is one,
      // the closing `#` sequence, which the tree gives as a second HeaderMark.
      const [open, close] = ref.node.getChildren('HeaderMark')
      const from = open ? open.to : ref.from
      const to = close ? close.from : ref.to
      const text = state.sliceDoc(from, Math.max(from, to)).trim()
      headings.push({ from: ref.from, depth: Number(match[1]), text })
      return false
    },
  })
  return headings
}

/** `headings` as outline entries, with their line numbers in `state`. */
export function outlineEntries(state: EditorState, headings: readonly Heading[]): OutlineEntry[] {
  return headings.map(({ from, depth, text }) => ({
    depth,
    text,
    line: state.doc.lineAt(from).number,
  }))
}

/**
 * Walk the Lezer tree for `ATXHeading1`-`ATXHeading6` nodes. It reads the tree
 * as parsed so far: CodeMirror parses about 100 000 characters past the
 * viewport, so in a longer note the headings after that are missing.
 *
 * @experimental
 */
export function extractOutline(state: EditorState): OutlineEntry[] {
  return outlineEntries(state, headingsIn(state, syntaxTree(state)))
}
