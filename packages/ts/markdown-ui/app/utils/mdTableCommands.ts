/**
 * `MdTableMenu`'s roster: the engine's `table.*` catalogue ids in display
 * order, grouped rows / columns / alignment. `mdTableLiveGroups`
 * prunes the roster against the surface's command window — pure data in,
 * pure data out; the strip never sees an `EditorView`.
 */

import type { EditorCommand } from '@osdlc/markdown-editor'

/**
 * One button of the table menu. `id` is the `table.*` command it runs, `label`
 * its tooltip and accessible name, and `icon` its icon class.
 *
 * @experimental
 */
export interface MdTableButton {
  id: string
  label: string
  icon: string
}

/**
 * Every button `MdTableMenu` can show, in order: rows, then columns, then
 * alignment. For a table menu of your own, take the buttons from
 * {@link mdTableLiveGroups}, which leaves out the commands an editor does not
 * have.
 *
 * @experimental
 */
export const MD_TABLE_MENU_GROUPS: readonly (readonly MdTableButton[])[] = [
  [
    {
      id: 'table.row.insert-above',
      label: 'Insert row above',
      icon: 'i-lucide-arrow-up-from-line',
    },
    {
      id: 'table.row.insert-below',
      label: 'Insert row below',
      icon: 'i-lucide-arrow-down-from-line',
    },
    { id: 'table.row.delete', label: 'Delete row', icon: 'i-lucide-trash-2' },
  ],
  [
    {
      id: 'table.col.insert-left',
      label: 'Insert column left',
      icon: 'i-lucide-arrow-left-from-line',
    },
    {
      id: 'table.col.insert-right',
      label: 'Insert column right',
      icon: 'i-lucide-arrow-right-from-line',
    },
    { id: 'table.col.delete', label: 'Delete column', icon: 'i-lucide-trash-2' },
  ],
  [
    { id: 'table.align.left', label: 'Align left', icon: 'i-lucide-align-left' },
    { id: 'table.align.center', label: 'Align center', icon: 'i-lucide-align-center' },
    { id: 'table.align.right', label: 'Align right', icon: 'i-lucide-align-right' },
  ],
]

/**
 * Every id the strip dispatches, flat.
 *
 * @experimental
 */
export const MD_TABLE_COMMAND_IDS: readonly string[] = MD_TABLE_MENU_GROUPS.flat().map(
  (button) => button.id,
)

/**
 * The roster pruned to the ids present in `commands`, empty groups dropped:
 * a host that omits `core.tables` gets no groups (no strip); one whose plugin
 * set registers only some ids gets only those buttons. Enabled/disabled is
 * NOT decided here — the strip binds it from `states`, so a read-only editor
 * shows the buttons disabled rather than hiding them.
 *
 * @experimental
 */
export function mdTableLiveGroups(commands: readonly EditorCommand[]): MdTableButton[][] {
  const live = new Set(commands.map((command) => command.id))
  return MD_TABLE_MENU_GROUPS.map((group) => group.filter((button) => live.has(button.id))).filter(
    (group) => group.length > 0,
  )
}
