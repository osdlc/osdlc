/**
 * ATX headings: line size classes in both modes, `#` prefix hidden in live.
 * Owns the heading.1-6 level commands and heading.clear.
 */

import { clearHeading, headingAt, setHeading } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin, type InlineHandler } from '../plugin.ts'

function headingHandler(depth: number): InlineHandler {
  return (ref, cx) => {
    cx.line(ref.from, `cm-heading cm-h${depth}`)
    if (!cx.active) {
      const markNodes = ref.node.getChildren('HeaderMark')
      const first = markNodes[0]
      if (first) {
        const spaceAfter = cx.state.sliceDoc(first.to, first.to + 1) === ' ' ? 1 : 0
        cx.hide(first.from, first.to + spaceAfter)
      }
      const trailing = markNodes[1]
      if (trailing) {
        const spaceBefore = cx.state.sliceDoc(trailing.from - 1, trailing.from) === ' ' ? 1 : 0
        cx.hide(trailing.from - spaceBefore, trailing.to)
      }
    }
  }
}

const headingLevels: EditorCommand[] = [1, 2, 3, 4, 5, 6].map((level) => ({
  id: `heading.${level}`,
  label: `Heading ${level}`,
  icon: `i-lucide-heading-${level}`,
  group: 'heading',
  scope: 'block',
  run: setHeading(level),
  isActive: (state) =>
    headingAt(state, state.doc.lineAt(state.selection.main.head).from)?.level === level,
  slash: { keywords: [`h${level}`, 'heading', 'title'], detail: `${'#'.repeat(level)} heading` },
}))

const headingClear: EditorCommand = {
  id: 'heading.clear',
  label: 'Clear heading',
  icon: 'i-lucide-heading',
  group: 'heading',
  scope: 'block',
  run: clearHeading,
  slash: { keywords: ['normal', 'paragraph'], detail: 'Remove the heading prefix' },
}

export const headingsPlugin = defineEditorPlugin({
  id: 'core.headings',
  inline: {
    ATXHeading1: headingHandler(1),
    ATXHeading2: headingHandler(2),
    ATXHeading3: headingHandler(3),
    ATXHeading4: headingHandler(4),
    ATXHeading5: headingHandler(5),
    ATXHeading6: headingHandler(6),
  },
  commands: [...headingLevels, headingClear],
})
