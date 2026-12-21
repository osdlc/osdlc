/** Lists: the bullet and ordered toggle commands. */

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { toggleBulletList, toggleOrderedList } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'

/**
 * The kind of the nearest list item enclosing the main selection head, or
 * null. Both sides are tried, as `enclosing` does: at column 0 of an item
 * only the right side lands inside it.
 */
function listKindAt(state: EditorState): 'BulletList' | 'OrderedList' | null {
  const pos = state.selection.main.head
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    for (; node; node = node.parent) {
      if (node.name !== 'ListItem') continue
      const parent = node.parent?.name
      return parent === 'OrderedList' ? 'OrderedList' : 'BulletList'
    }
  }
  return null
}

const listBullet: EditorCommand = {
  id: 'list.bullet',
  label: 'Bullet list',
  icon: 'i-lucide-list',
  group: 'list',
  scope: 'block',
  run: toggleBulletList,
  isActive: (state) => listKindAt(state) === 'BulletList',
  slash: { keywords: ['ul', 'unordered'], detail: '- bullet list' },
}

const listOrdered: EditorCommand = {
  id: 'list.ordered',
  label: 'Numbered list',
  icon: 'i-lucide-list-ordered',
  group: 'list',
  scope: 'block',
  run: toggleOrderedList,
  isActive: (state) => listKindAt(state) === 'OrderedList',
  slash: { keywords: ['ol', 'numbered'], detail: '1. numbered list' },
}

export const listsPlugin = defineEditorPlugin({
  id: 'core.lists',
  commands: [listBullet, listOrdered],
})
