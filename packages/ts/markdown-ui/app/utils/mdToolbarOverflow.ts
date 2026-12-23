/**
 * Pure halves of `MdToolbar`'s overflow behavior: how many measured groups
 * fit the bar, and how the groups that did not fit project into the trailing
 * ellipsis menu. `useMdToolbarOverflow` owns the DOM (ResizeObserver,
 * measuring); everything decidable from numbers and data lives here, under
 * test.
 */

import type { CommandState, EditorCommand } from '@osdlc/markdown-editor'
// Type-only: erased at runtime, so utils importers never load the SFC.
import type { DsMenuGroup, DsMenuItem } from '@osdlc/ui/app/components/DsMenu.vue'
import type { MdToolbarGroup } from './mdToolbarLayout'

/**
 * How many leading groups fit into `available` px. When all of them fit
 * plainly, that's the answer; otherwise room for the ellipsis trigger
 * (`reserved` px) is set aside first and the longest fitting prefix wins —
 * possibly zero groups, leaving only the ellipsis.
 *
 * `triggerAlways` says the ellipsis renders even when nothing collapses (the
 * layout has `more-actions` ids), so the all-fit check must budget for it
 * too: `full + gap + reserved`. Without it, a bar ~`reserved` px wider than
 * its groups kept every group and the trigger overflowed the box.
 *
 * @experimental
 */
export function mdVisibleGroupCount(
  widths: readonly number[],
  available: number,
  gap: number,
  reserved: number,
  triggerAlways = false,
): number {
  if (widths.length === 0) return 0
  const full = widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1)
  const needed = triggerAlways ? full + gap + reserved : full
  if (needed <= available) return widths.length

  let used = reserved // the ellipsis trigger; its gap is counted per group below
  let count = 0
  for (const width of widths) {
    const next = used + gap + width
    if (next > available) break
    used = next
    count++
  }
  return count
}

/**
 * One command as a menu row — shared by the ellipsis and heading menus.
 *
 * @experimental
 */
export function mdCommandMenuItem(
  command: EditorCommand,
  states: Record<string, CommandState>,
  hint: (keybinding: string | undefined) => string | null,
): DsMenuItem {
  const chord = hint(command.keybinding)
  return {
    key: command.id,
    label: command.label,
    disabled: states[command.id]?.enabled === false,
    ...(chord === null ? {} : { trailingHint: chord }),
  }
}

/**
 * The ellipsis menu's content: each collapsed toolbar group becomes one menu
 * group of command rows (composite items flatten — heading levels row per
 * id, the insert menu its `insert`-group commands, `insert.attachment`
 * included — shown disabled when the provider cannot save, where the toolbar's
 * insert menu hides it), and the layout's
 * `more-actions` ids form the last group. Ids missing from `commands` are
 * skipped — same absent-tolerance as the bar itself.
 *
 * @experimental
 */
export function mdOverflowMenuGroups(
  collapsed: readonly MdToolbarGroup[],
  moreIds: readonly string[],
  commands: readonly EditorCommand[],
  states: Record<string, CommandState>,
  hint: (keybinding: string | undefined) => string | null,
): DsMenuGroup[] {
  const byId = new Map(commands.map((command) => [command.id, command]))
  const inserts = commands.filter((command) => command.group === 'insert')

  const row = (id: string): DsMenuItem[] => {
    const command = byId.get(id)
    return command ? [mdCommandMenuItem(command, states, hint)] : []
  }

  const groups: DsMenuGroup[] = []
  for (const group of collapsed) {
    const items: DsMenuItem[] = []
    for (const item of group.items) {
      switch (item.kind) {
        case 'command':
          items.push(...row(item.id))
          break
        case 'heading-menu':
        case 'more-actions':
          for (const id of item.ids) items.push(...row(id))
          break
        case 'insert-menu':
          for (const command of inserts) items.push(mdCommandMenuItem(command, states, hint))
          break
      }
    }
    if (items.length > 0) groups.push({ items })
  }

  const more = moreIds.flatMap(row)
  if (more.length > 0) groups.push({ items: more })
  return groups
}
