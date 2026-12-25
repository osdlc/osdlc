/**
 * The default toolbar layout: ordered groups of items, where an item is a
 * plain command button or one of the three composite affordances the toolbar
 * renders itself (heading dropdown, insert menu, more-actions menu).
 *
 * The layout is DECLARATIVE: it names ids from the engine's built-in
 * catalogue, and `mdFilterToolbarLayout` prunes it against the live catalogue
 * on render, so a host that omits a plugin renders no gaps and no dead
 * buttons. Contextual commands (`table.*`, `link.remove`) are deliberately
 * absent — the table menu, bubble menu, and link popover carry them.
 */

import type { EditorCommand } from '@osdlc/markdown-editor'

/**
 * One entry in a toolbar group: a command button, or one of the three menus the
 * toolbar draws itself. `kind` says which.
 *
 * @experimental
 */
export type MdToolbarItem =
  /** One `DsIconButton` running the command with this id. */
  | { kind: 'command'; id: string }
  /** Dropdown listing the heading-level commands of `ids`. */
  | { kind: 'heading-menu'; ids: readonly string[] }
  /** The `MdInsertMenu` dropdown (its content self-derives from the catalogue). */
  | { kind: 'insert-menu' }
  /** Trailing overflow menu; `ids` are commands that always live in it. */
  | { kind: 'more-actions'; ids: readonly string[] }

/**
 * Toolbar items that stay together, set apart from the next group and moved
 * into the overflow menu as one. Add groups to `MdSurface` with a plugin's
 * `toolbar`, or pass a whole layout to `MdToolbar`.
 *
 * @experimental
 */
export interface MdToolbarGroup {
  /** Stable key for group rendering and overflow collapsing. */
  id: string
  items: readonly MdToolbarItem[]
}

const cmd = (id: string): MdToolbarItem => ({ kind: 'command', id })

/**
 * The layout `MdToolbar` shows when it gets no `layout`. In `MdSurface`, a
 * plugin's `toolbar` groups come after these. To change what the bar shows,
 * pass `MdToolbar` a copy with groups removed, added or in another order. Every
 * group needs an id of its own: a later one with the same id is dropped.
 *
 * @experimental
 */
export const MD_TOOLBAR_DEFAULT_LAYOUT: readonly MdToolbarGroup[] = [
  {
    id: 'format',
    items: [
      cmd('format.bold'),
      cmd('format.italic'),
      cmd('format.strikethrough'),
      cmd('format.highlight'),
      cmd('format.code'),
    ],
  },
  {
    id: 'heading',
    items: [
      {
        kind: 'heading-menu',
        ids: [
          'heading.1',
          'heading.2',
          'heading.3',
          'heading.4',
          'heading.5',
          'heading.6',
          'heading.clear',
        ],
      },
    ],
  },
  { id: 'list', items: [cmd('list.bullet'), cmd('list.ordered'), cmd('list.task')] },
  {
    id: 'block',
    items: [cmd('block.quote'), cmd('block.callout'), cmd('block.code'), cmd('block.details')],
  },
  // `insert.*` (hr, attachment, table) self-derive into the insert menu.
  { id: 'insert', items: [{ kind: 'insert-menu' }] },
  { id: 'link', items: [cmd('link.insert')] },
  { id: 'more', items: [{ kind: 'more-actions', ids: ['editor.save'] }] },
]

/**
 * The options of {@link mdFilterToolbarLayout}. `MdToolbar` sets them itself, so
 * you need them only when you call that function for a toolbar of your own.
 *
 * @experimental
 */
export interface MdFilterToolbarLayoutOptions {
  /**
   * Keep the insert menu even when the catalogue has no `insert` commands;
   * it then shows its empty state. `MdToolbar` sets this when the provider
   * offers `saveAttachment`.
   */
  keepInsertMenu?: boolean
}

/**
 * Prune `layout` against the live catalogue: command items whose id is not in
 * `commands` are dropped, composite items keep only their present ids (and are
 * dropped when that leaves them empty), and groups left with no items vanish.
 * The insert menu stays only while the catalogue carries `insert`-group
 * commands, unless `keepInsertMenu` (see the option's doc).
 *
 * Duplicate group ids keep the FIRST occurrence only — a plugin-appended
 * group colliding with an earlier id (see `MarkdownPlugin.toolbar`) would
 * otherwise duplicate v-for keys and corrupt the toolbar's width cache.
 *
 * @experimental
 */
export function mdFilterToolbarLayout(
  layout: readonly MdToolbarGroup[],
  commands: readonly Pick<EditorCommand, 'id' | 'group'>[],
  options: MdFilterToolbarLayoutOptions = {},
): MdToolbarGroup[] {
  const live = new Set(commands.map((command) => command.id))
  const hasInsert = commands.some((command) => command.group === 'insert')

  const seen = new Set<string>()
  const groups: MdToolbarGroup[] = []
  for (const group of layout) {
    if (seen.has(group.id)) continue
    seen.add(group.id)
    const items: MdToolbarItem[] = []
    for (const item of group.items) {
      switch (item.kind) {
        case 'command':
          if (live.has(item.id)) items.push(item)
          break
        case 'insert-menu':
          if (hasInsert || options.keepInsertMenu) items.push(item)
          break
        case 'heading-menu':
        case 'more-actions': {
          const ids = item.ids.filter((id) => live.has(id))
          if (ids.length > 0) items.push({ ...item, ids })
          break
        }
      }
    }
    if (items.length > 0) groups.push({ id: group.id, items })
  }
  return groups
}
