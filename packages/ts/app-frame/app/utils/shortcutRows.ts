/**
 * The rows of Settings ▸ Keyboard shortcuts: every command with its chords,
 * where they work and what they conflict with. Pure, so a test needs no window.
 */
import type { WindowCommand } from '../composables/useContributions'
import type { KeybindingOverrides } from '../composables/useKeybindingOverrides'
import type { KeybindingOs } from './keybinding'
import { commandChords, findChordConflicts, keybindingEntries } from './keybindingRegistry'
import { clauseContext, GLOBAL, OTHER, readableClause, type ContextNames } from './shortcutSheet'
import { parseWhen } from './when'

/**
 * One command in the list.
 *
 * @experimental
 */
export interface ShortcutRow {
  id: string
  title: string
  /** The primary chord first; empty when the command has none. */
  chords: readonly string[]
  /** Where the chords work: a module, a panel, "Global" or "Other". */
  context: string
  /** The `when` clause in words, for a command that has one. */
  clause?: string
  /** The person changed the chords. */
  customized: boolean
  /** The other commands registration order alone keeps apart from this one, per chord. */
  conflicts: readonly { chord: string; title: string }[]
}

/**
 * What {@link buildShortcutRows} works from.
 *
 * @experimental
 */
export interface ShortcutRowsInput {
  /** The commands to list, in registration order, with the overrides applied. */
  commands: readonly WindowCommand[]
  os: KeybindingOs
  names: ContextNames
}

/**
 * Every command once, by title.
 *
 * @experimental
 */
export function buildShortcutRows(input: ShortcutRowsInput): ShortcutRow[] {
  const conflicts = findChordConflicts(keybindingEntries(input.commands), input.os).filter(
    (conflict) => conflict.kind === 'conflict',
  )
  // The later registration of an id is the one that runs.
  const latest = new Map(input.commands.map((command) => [command.id, command]))
  return [...latest.values()]
    .map((command) => {
      const clause = command.when === undefined ? undefined : parseWhen(command.when)
      return {
        id: command.id,
        title: command.title,
        chords: commandChords(command),
        context: clause ? (clauseContext(clause, input.names) ?? OTHER) : GLOBAL,
        ...(clause ? { clause: readableClause(clause.source) } : {}),
        customized: command.defaultKeybindings !== undefined,
        conflicts: conflicts.flatMap(({ entries: [first, second] }) => {
          if (first.command === command) {
            return [{ chord: first.keybinding, title: second.command.title }]
          }
          if (second.command === command) {
            return [{ chord: second.keybinding, title: first.command.title }]
          }
          return []
        }),
      }
    })
    .sort((a, b) => a.title.localeCompare(b.title))
}

/**
 * The rows whose title, id, context or chord matches `query`, ignoring case.
 *
 * @experimental
 */
export function filterShortcutRows(
  rows: readonly ShortcutRow[],
  query: string,
  hint: (chord: string) => string,
): readonly ShortcutRow[] {
  const q = query.trim().toLowerCase()
  if (!q) return rows
  return rows.filter((row) =>
    [row.title, row.id, row.context, ...row.chords, ...row.chords.map(hint)].some((text) =>
      text.toLowerCase().includes(q),
    ),
  )
}

/**
 * The ids of overrides that name no listed command: a command that was removed,
 * or one that only exists while its page is open.
 *
 * @experimental
 */
export function unknownOverrides(
  overrides: KeybindingOverrides,
  commands: readonly WindowCommand[],
): string[] {
  const known = new Set(commands.map((command) => command.id))
  return Object.keys(overrides)
    .filter((id) => !known.has(id))
    .sort()
}
