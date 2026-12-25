/**
 * The model behind the shortcuts panel: which chords work where the person
 * was, and where the rest work. Pure, so it is judged against a snapshot of
 * the context keys rather than the live store — opening the panel moves focus.
 */
import type { ShortcutDecl, WindowCommand } from '../composables/useContributions'
import {
  otherRuntime,
  resolveChords,
  resolveKeybinding,
  type KeybindingEnv,
  type KeybindingRuntime,
} from './keybinding'
import { chordIdentity, pickBinding } from './keybindingPick'
import { commandChords, keybindingEntries, type KeybindingEntry } from './keybindingRegistry'
import { parseWhen, type ContextValue, type WhenExpression } from './when'

/**
 * One row of the shortcuts panel: something a chord does, and its chords.
 *
 * @experimental
 */
export interface SheetRow {
  /** Stable across rebuilds: a command id or `<module>/<row id>`, with the chord on a second row. */
  key: string
  title: string
  chords: readonly string[]
  /** A second line: the clause an "Other" row needs, or what shadows it. */
  note?: string
  /** The chord on the other runtime, when it differs (`⌘W on desktop`). */
  otherRuntime?: { runtime: KeybindingRuntime; chord: string }
}

/**
 * The rows that work in one place, under the name of that place.
 *
 * @experimental
 */
export interface SheetGroup {
  label: string
  rows: SheetRow[]
}

/**
 * The content of the shortcuts panel. {@link buildShortcutSheet} makes it and
 * {@link filterSheet} narrows it.
 *
 * @experimental
 */
export interface ShortcutSheet {
  /** What a press would run right now, grouped by where it works. */
  active: SheetGroup[]
  /** Everything else, grouped by where it works. */
  elsewhere: SheetGroup[]
}

/**
 * Names the panel shows for a clause's context. Each answers `undefined` when it does not know.
 *
 * @experimental
 */
export interface ContextNames {
  module(id: string): string | undefined
  /** The id of the module that owns a context key. */
  keyOwner(key: string): string | undefined
  panel(id: string): string | undefined
}

/**
 * The heading for rows whose clause names no place the panel knows. It comes
 * last.
 *
 * @experimental
 */
export const OTHER = 'Other'
/**
 * The heading for commands with no `when` clause. It comes after the named
 * places.
 *
 * @experimental
 */
export const GLOBAL = 'Global'
/**
 * The heading for commands whose clause reads the frame's `tabSource` keys.
 *
 * @experimental
 */
export const TABS = 'Tabs'

/** The frame's own tab-source keys (`tabSource`, `tabSource.close`, …), which no module owns. */
const TAB_SOURCE_KEY = /^tabSource(\.|$)/

const ACTIVE_MODULE = /\bactiveModule\s*==\s*(['"])(.*?)\1|(['"])(.*?)\3\s*==\s*activeModule\b/

/**
 * Where a clause holds, as a heading: the module an `activeModule == 'x'` test
 * names, else the panel a `panelFocus.<id>` key names, else the module that
 * owns a key the clause reads (`terminalFocus` is the terminal's), else "Tabs"
 * for the frame's `tabSource` keys.
 *
 * @experimental
 */
export function clauseContext(clause: WhenExpression, names: ContextNames): string | undefined {
  const match = ACTIVE_MODULE.exec(clause.source)
  const moduleId = match?.[2] ?? match?.[4]
  const named = moduleId === undefined ? undefined : names.module(moduleId)
  if (named) return named
  for (const key of clause.keys) {
    if (key.startsWith('panelFocus.')) {
      const panel = names.panel(key.slice('panelFocus.'.length))
      if (panel) return panel
    }
  }
  for (const key of clause.keys) {
    const owner = names.keyOwner(key)
    const title = owner === undefined ? undefined : names.module(owner)
    if (title) return title
  }
  if ([...clause.keys].some((key) => TAB_SOURCE_KEY.test(key))) return TABS
  return undefined
}

/**
 * A clause in words: `!a && b` → `not a and b`.
 *
 * @experimental
 */
export function readableClause(source: string): string {
  return source
    .replace(/&&/g, ' and ')
    .replace(/\|\|/g, ' or ')
    .replace(/!(?!=)\s*/g, 'not ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * What {@link buildShortcutSheet} works from.
 *
 * @experimental
 */
export interface SheetInput {
  /** This window's commands, in registration order, chords resolved for `env`. */
  commands: readonly WindowCommand[]
  shortcuts: readonly (ShortcutDecl & { from: string })[]
  /** The runtime and OS the chords were resolved for. */
  env: KeybindingEnv
  /** The context keys as they were when the panel opened. */
  snapshot: (key: string) => ContextValue | undefined
  names: ContextNames
}

const byTitle = (a: SheetRow, b: SheetRow) => a.title.localeCompare(b.title)

/** Groups in the order both sections show them: named contexts, then Global, then Other. */
function toGroups(groups: Map<string, SheetRow[]>): SheetGroup[] {
  const rank = (label: string) => (label === OTHER ? 2 : label === GLOBAL ? 1 : 0)
  return [...groups.entries()]
    .map(([label, rows]) => ({ label, rows: rows.sort(byTitle) }))
    .sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label))
}

/**
 * Build the shortcuts panel: what each chord would run now, and what the other
 * rows need. Commands that share a chord are judged as the dispatcher judges
 * them, and a row that would work here but for another one says which one takes
 * its chord. The chords of a command share a row where the same is true of
 * them. A command with no chord here is left out, unless the other runtime has
 * one and the person did not choose the command's chords.
 *
 * @experimental
 */
export function buildShortcutSheet(input: SheetInput): ShortcutSheet {
  const other = otherRuntime(input.env.runtime)
  const otherChord = (command: WindowCommand): SheetRow['otherRuntime'] => {
    // The person's own chords hold in both runtimes.
    if (!command.keybindingMap || command.defaultKeybindings) return undefined
    const chord = resolveKeybinding(command.keybindingMap, { ...input.env, runtime: other })
    if (chord === undefined || chord === command.keybinding) return undefined
    return { runtime: other, chord }
  }
  const rowFor = (command: WindowCommand, chord?: string): SheetRow => {
    const row: SheetRow = {
      key: command.id,
      title: command.title,
      chords: chord === undefined ? [] : [chord],
    }
    const elsewhere = otherChord(command)
    if (elsewhere) row.otherRuntime = elsewhere
    return row
  }

  // A command registered twice (the same id) is one command: the later
  // registration is the one that runs, so it is the one listed. `registerCommand`
  // warns on such a repeat; this keeps a stray one from listing a chord twice.
  const latest = new Map<string, WindowCommand>()
  for (const command of input.commands) latest.set(command.id, command)

  const identity = (chord: string) => chordIdentity(chord, input.env.os)
  const byChord = new Map<string, KeybindingEntry[]>()
  for (const entry of keybindingEntries([...latest.values()])) {
    const id = identity(entry.keybinding)
    const list = byChord.get(id)
    if (list) list.push(entry)
    else byChord.set(id, [entry])
  }

  const press = {
    editable: Boolean(input.snapshot('inputFocus')),
    handled: false,
    lookup: input.snapshot,
  }
  const active = new Map<string, SheetRow[]>()
  const elsewhere = new Map<string, SheetRow[]>()
  const place = (into: Map<string, SheetRow[]>, label: string, row: SheetRow) => {
    const rows = into.get(label) ?? []
    into.set(label, rows)
    const same = rows.filter((other) => other.key === row.key)
    const twin = same.find((other) => other.note === row.note)
    // Another chord of a command already listed here joins its row.
    if (twin) twin.chords = [...new Set([...twin.chords, ...row.chords])]
    else rows.push(same.length > 0 ? { ...row, key: `${row.key} ${row.chords.join(' ')}` } : row)
  }
  /** The group a command's `when` puts it under; `undefined` when no heading is known. */
  const labelOf = (when: string | undefined) =>
    when === undefined ? GLOBAL : clauseContext(parseWhen(when), input.names)

  // A display-only row's chords resolved for this runtime; a map may leave none.
  const shortcutChords = (shortcut: ShortcutDecl) => resolveChords(shortcut.keybinding, input.env)
  // A display-only row whose `when` holds (or that has none, as with commands)
  // belongs to a handler that runs before the dispatcher (the editor's own
  // keymap), so it takes its chords first.
  const holding = (shortcut: ShortcutDecl) =>
    shortcut.when === undefined || parseWhen(shortcut.when).evaluate(input.snapshot)
  const takenBy = new Map<string, string>()
  for (const shortcut of input.shortcuts) {
    if (!holding(shortcut)) continue
    for (const chord of shortcutChords(shortcut)) {
      const id = identity(chord)
      if (!takenBy.has(id)) takenBy.set(id, shortcut.title)
    }
  }
  /** File a row that does not run here under where it works. */
  const placeByContext = (command: WindowCommand, row: SheetRow, shadowed: boolean) => {
    if (command.when === undefined) return place(elsewhere, GLOBAL, row)
    const clause = parseWhen(command.when)
    const label = clauseContext(clause, input.names)
    if (label === undefined && !shadowed) row.note = readableClause(clause.source)
    place(elsewhere, label ?? OTHER, row)
  }

  for (const [chord, candidates] of byChord) {
    const taker = takenBy.get(chord)
    const winner = taker === undefined ? pickBinding(candidates, press) : undefined
    for (const entry of candidates) {
      const { command } = entry
      const row = rowFor(command, entry.keybinding)
      const label = labelOf(command.when)
      if (taker !== undefined) {
        // The display-only row handles the chord first, so the command does not run here.
        const shadowed = pickBinding([entry], press) === entry
        if (shadowed) row.note = `Taken here by ${taker}`
        placeByContext(command, row, shadowed)
        continue
      }
      if (entry === winner) {
        place(active, label ?? OTHER, row)
        continue
      }
      // Its own context would hold, but another command takes the chord.
      const shadowed = winner !== undefined && pickBinding([entry], press) === entry
      if (shadowed) row.note = `Taken here by ${winner.command.title}`
      placeByContext(command, row, shadowed)
    }
  }

  // Unbound here but bound on the other runtime: listed for that hint alone.
  for (const command of latest.values()) {
    if (commandChords(command).length > 0) continue
    const row = rowFor(command)
    if (row.otherRuntime) placeByContext(command, row, false)
  }

  for (const shortcut of input.shortcuts) {
    const bound = shortcutChords(shortcut)
    if (bound.length === 0) continue
    place(holding(shortcut) ? active : elsewhere, shortcut.context, {
      key: `${shortcut.from}/${shortcut.id}`,
      title: shortcut.title,
      chords: bound,
    })
  }

  return { active: toGroups(active), elsewhere: toGroups(elsewhere) }
}

/**
 * Rows whose title, chord hint or group matches `query`, case-insensitively. Empty groups drop out.
 *
 * @experimental
 */
export function filterSheet(
  sheet: ShortcutSheet,
  query: string,
  hint: (chord: string) => string,
): ShortcutSheet {
  const q = query.trim().toLowerCase()
  if (!q) return sheet
  const matches = (row: SheetRow, group = '') =>
    [
      row.title,
      group,
      row.note ?? '',
      ...row.chords.map(hint),
      row.otherRuntime ? hint(row.otherRuntime.chord) : '',
    ].some((text) => text.toLowerCase().includes(q))
  const narrow = (groups: SheetGroup[]) =>
    groups
      .map((group) => ({ ...group, rows: group.rows.filter((row) => matches(row, group.label)) }))
      .filter((group) => group.rows.length > 0)
  return { active: narrow(sheet.active), elsewhere: narrow(sheet.elsewhere) }
}

/**
 * The values of every key the commands' and display-only rows' clauses read, plus `inputFocus`. Taken
 * before the panel opens, because opening it moves focus and so changes
 * `inputFocus` and `panelFocus.*`.
 *
 * @experimental
 */
export function snapshotContext(
  commands: readonly { when?: string }[],
  get: (key: string) => ContextValue | undefined,
  shortcuts: readonly ShortcutDecl[] = [],
): Map<string, ContextValue> {
  const keys = new Set(['inputFocus'])
  for (const { when } of [...commands, ...shortcuts]) {
    if (when !== undefined) for (const key of parseWhen(when).keys) keys.add(key)
  }
  const out = new Map<string, ContextValue>()
  for (const key of keys) {
    const value = get(key)
    if (value !== undefined) out.set(key, value)
  }
  return out
}
