/**
 * Inline code spans: the code mark, backticks hidden in live mode. Owns the
 * format.code toggle — the backtick delimiter unwraps through the tree like
 * the other inline toggles.
 */

import type { EditorCommand } from '../commands/catalogue.ts'
import { toggleInlineCode } from '../commands.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { enclosing } from '../tree.ts'

const formatCode: EditorCommand = {
  id: 'format.code',
  label: 'Inline code',
  icon: 'i-lucide-code',
  group: 'format',
  scope: 'inline',
  run: toggleInlineCode,
  isActive: (state) =>
    enclosing(state, state.selection.main.from, state.selection.main.to, 'InlineCode') !== null,
  slash: { keywords: ['code', 'monospace', 'backtick'], detail: '`inline code`' },
}

export const inlineCodePlugin = defineEditorPlugin({
  id: 'core.inline-code',
  inline: {
    InlineCode: (ref, cx) => {
      cx.mark(ref.from, ref.to, 'cm-inline-code')
      if (!cx.active) {
        for (const m of ref.node.getChildren('CodeMark')) cx.hide(m.from, m.to)
      }
      return false
    },
  },
  commands: [formatCode],
})
