/**
 * Document outline from the syntax tree: one entry per ATX heading.
 */

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { OutlineEntry } from './types.ts'

/**
 * Walk the Lezer tree for `ATXHeading1`-`ATXHeading6` nodes.
 *
 * @experimental
 */
export function extractOutline(state: EditorState): OutlineEntry[] {
  const entries: OutlineEntry[] = []
  syntaxTree(state).iterate({
    enter(ref) {
      const match = /^ATXHeading(\d)$/.exec(ref.name)
      if (!match) return
      // The text sits between the opening HeaderMark and, when there is one,
      // the closing `#` sequence, which the tree gives as a second HeaderMark.
      const [open, close] = ref.node.getChildren('HeaderMark')
      const from = open ? open.to : ref.from
      const to = close ? close.from : ref.to
      const text = state.sliceDoc(from, Math.max(from, to)).trim()
      entries.push({
        depth: Number(match[1]),
        text,
        line: state.doc.lineAt(ref.from).number,
      })
      return false
    },
  })
  return entries
}
