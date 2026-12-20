/**
 * Adapters from the command catalogue to a host's command palette and
 * shortcut list.
 * {@link EditorCommandContribution} is shaped like a palette entry (`id`, `title`,
 * `run`, optional `keybinding`) without importing a host type, so this package
 * stays free of any host app. `icon` is extra over the palette's
 * fields; structural typing ignores it.
 */

import type { EditorView } from '@codemirror/view'
import { NOTE_FIND_CHORDS } from '../search.ts'
import { type EditorCommand, runCommand } from './catalogue.ts'

/**
 * A palette entry: the shape `registerModule` accepts as a command.
 *
 * @experimental
 */
export interface EditorCommandContribution {
  id: string
  title: string
  /** Lucide icon class, e.g. `'i-lucide-bold'`. */
  icon?: string
  /** Portable chord spelling, e.g. `'mod+b'`. */
  keybinding?: string
  run: () => void | Promise<void>
}

/**
 * One palette contribution per command. Each runs through {@link runCommand}
 * against `getView()` — a no-op while no editor view is mounted.
 *
 * @experimental
 */
export function toCommandContributions(
  cmds: readonly EditorCommand[],
  getView: () => EditorView | null,
): EditorCommandContribution[] {
  return cmds.map((cmd) => ({
    id: cmd.id,
    title: cmd.label,
    ...(cmd.icon ? { icon: cmd.icon } : {}),
    ...(cmd.keybinding ? { keybinding: cmd.keybinding } : {}),
    run: () => {
      const view = getView()
      if (view) runCommand(view, cmd.id)
    },
  }))
}

/**
 * A chord the editor's own keymap handles, for a host's shortcut list. Shaped like a shortcut-list row, without its `context`, which the host names.
 *
 * @experimental
 */
export interface EditorChordRow {
  id: string
  title: string
  keybinding: string | readonly string[]
}

/**
 * One row per catalogue command that carries a chord, plus, when the host
 * installs a find bar (`onFind`), one row for the find chords.
 */
export function toChordRows(
  cmds: readonly EditorCommand[],
  options: { find?: boolean } = {},
): EditorChordRow[] {
  const rows: EditorChordRow[] = cmds.flatMap((cmd) =>
    cmd.keybinding ? [{ id: cmd.id, title: cmd.label, keybinding: cmd.keybinding }] : [],
  )
  if (options.find) rows.push({ id: 'find', title: 'Find in note', keybinding: NOTE_FIND_CHORDS })
  return rows
}
