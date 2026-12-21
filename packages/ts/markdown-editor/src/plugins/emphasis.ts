/**
 * Inline emphasis: bold, italic, strikethrough, and `==highlight==` marks,
 * delimiters hidden in live mode. Also owns the four format toggle commands.
 */

import type { EditorCommand } from '../commands/catalogue.ts'
import { toggleBold, toggleHighlight, toggleItalic, toggleStrikethrough } from '../commands.ts'
import { defineEditorPlugin, type InlineHandler } from '../plugin.ts'
import { enclosing } from '../tree.ts'

function emphasisHandler(className: string, markName: string): InlineHandler {
  return (ref, cx) => {
    cx.mark(ref.from, ref.to, className)
    if (!cx.active) {
      for (const m of ref.node.getChildren(markName)) {
        // Nested Emphasis inside StrongEmphasis shares mark node names;
        // only hide marks belonging directly to this node.
        if (m.parent?.from === ref.from && m.parent?.to === ref.to) cx.hide(m.from, m.to)
      }
    }
  }
}

function activeIn(name: string): NonNullable<EditorCommand['isActive']> {
  return (state) =>
    enclosing(state, state.selection.main.from, state.selection.main.to, name) !== null
}

const formatBold: EditorCommand = {
  id: 'format.bold',
  label: 'Bold',
  icon: 'i-lucide-bold',
  keybinding: 'mod+b',
  group: 'format',
  scope: 'inline',
  run: toggleBold,
  isActive: activeIn('StrongEmphasis'),
  slash: { keywords: ['strong', 'b'], detail: '**bold**' },
}

const formatItalic: EditorCommand = {
  id: 'format.italic',
  label: 'Italic',
  icon: 'i-lucide-italic',
  keybinding: 'mod+i',
  group: 'format',
  scope: 'inline',
  run: toggleItalic,
  isActive: activeIn('Emphasis'),
  slash: { keywords: ['em', 'i'], detail: '*italic*' },
}

const formatStrikethrough: EditorCommand = {
  id: 'format.strikethrough',
  label: 'Strikethrough',
  icon: 'i-lucide-strikethrough',
  group: 'format',
  scope: 'inline',
  run: toggleStrikethrough,
  isActive: activeIn('Strikethrough'),
  slash: { keywords: ['strike', 'del'], detail: '~~strikethrough~~' },
}

const formatHighlight: EditorCommand = {
  id: 'format.highlight',
  label: 'Highlight',
  icon: 'i-lucide-highlighter',
  group: 'format',
  scope: 'inline',
  run: toggleHighlight,
  isActive: activeIn('Highlight'),
  slash: { keywords: ['mark'], detail: '==highlight==' },
}

export const emphasisPlugin = defineEditorPlugin({
  id: 'core.emphasis',
  inline: {
    StrongEmphasis: emphasisHandler('cm-strong', 'EmphasisMark'),
    Emphasis: emphasisHandler('cm-em', 'EmphasisMark'),
    Strikethrough: emphasisHandler('cm-strikethrough', 'StrikethroughMark'),
    Highlight: emphasisHandler('cm-highlight', 'HighlightMark'),
  },
  commands: [formatBold, formatItalic, formatStrikethrough, formatHighlight],
})
