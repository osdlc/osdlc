/**
 * The window's keybindings as data: one entry per chord of each command, the
 * one selection rule for a key press, and the check for chords two commands
 * claim. `useKeybindingRegistry()` serves the entries of this window.
 */
import type { WindowCommand } from '../composables/useContributions'
import type { KeybindingOs } from './keybinding'
import { chordIdentity, pickBinding, type BoundCommand, type PressContext } from './keybindingPick'
import { parseWhen, type ContextValue } from './when'

/**
 * One chord of one command.
 *
 * @experimental
 */
export interface KeybindingEntry<C extends BoundCommand = WindowCommand> extends BoundCommand {
  /** This entry's chord. */
  keybinding: string
  command: C
  /** The command's first chord, the one a hint shows. */
  primary: boolean
  /** Who chose it: the command's declaration, or the person. */
  source: 'default' | 'user'
}

/**
 * Every chord of a resolved command, the primary one first.
 *
 * @experimental
 */
export function commandChords(
  command: Pick<WindowCommand, 'keybinding' | 'keybindings'> | undefined,
): readonly string[] {
  return command?.keybindings ?? (command?.keybinding ? [command.keybinding] : [])
}

/**
 * The command that runs under `id`: its latest registration.
 *
 * @experimental
 */
export function findCommand(
  commands: readonly WindowCommand[],
  id: string,
): WindowCommand | undefined {
  return commands.findLast((command) => command.id === id)
}

/**
 * Does the press match a chord of this command? For a surface that answers a
 * command itself; in a text control a chord that types text is left to the field.
 *
 * @experimental
 */
export function pressesCommand(
  event: KeyboardEvent,
  command: WindowCommand | undefined,
  os: KeybindingOs,
): boolean {
  return commandChords(command).some(
    (chord) =>
      (isAppChord(chord) || !isEditableEvent(event)) &&
      matchChord(event, chord, os, { allowEditable: true }),
  )
}

/**
 * The entries of these commands, in registration order.
 *
 * @experimental
 */
export function keybindingEntries(commands: readonly WindowCommand[]): KeybindingEntry[] {
  return commands.flatMap((command) =>
    commandChords(command).map((keybinding, index) => ({
      keybinding,
      ...(command.when !== undefined ? { when: command.when } : {}),
      command,
      primary: index === 0,
      source: command.defaultKeybindings ? ('user' as const) : ('default' as const),
    })),
  )
}

/**
 * Does the entry's chord spell out Shift?
 *
 * @experimental
 */
export const namesShift = (entry: { keybinding: string }) => parseChord(entry.keybinding).shift

/**
 * The one of these entries, which all answer one press, that runs. A chord that
 * names Shift exactly as it is held goes before one that matches only because
 * the layout needs Shift to type its symbol or digit (Shift+7 types `/` on a
 * German keyboard, so it matches both `mod+/` and `mod+shift+7`). Then
 * `pickBinding` decides.
 *
 * @experimental
 */
export function pickSpelled<E extends BoundCommand & { keybinding: string }>(
  candidates: readonly E[],
  shiftHeld: boolean,
  context: PressContext,
): E | undefined {
  const asHeld = candidates.filter((entry) => namesShift(entry) === shiftHeld)
  return pickBinding(asHeld, context) ?? pickBinding(candidates, context)
}

/**
 * The entry a key press runs, or undefined for none. The window dispatcher and
 * the terminal's key routing both call this, so they cannot disagree.
 * {@link pickSpelled} chooses among the entries that match.
 *
 * @experimental
 */
export function pickPress<E extends BoundCommand & { keybinding: string }>(
  entries: readonly E[],
  event: KeyboardEvent,
  os: KeybindingOs,
  context: PressContext,
): E | undefined {
  const candidates = entries.filter((entry) =>
    matchChord(event, entry.keybinding, os, { allowEditable: true }),
  )
  return candidates.length === 0 ? undefined : pickSpelled(candidates, event.shiftKey, context)
}

/** The most context-key assignments {@link canHoldTogether} tries. */
const MAX_ASSIGNMENTS = 2 ** 14

/** Every value of a key that could change what a clause comparing it with `literals` answers. */
function domainOf(literals: ReadonlySet<string>): (ContextValue | undefined)[] {
  let other = 'other'
  while (literals.has(other)) other += '_'
  const values: (ContextValue | undefined)[] = [undefined, other, ...literals]
  // A boolean or number equals its text but may be falsy, as the text is not.
  if (literals.has('false')) values.push(false)
  if (literals.has('0')) values.push(0)
  return values
}

/**
 * Can both `when` clauses hold at once? Decided by trying every value of the
 * keys they read; `undefined` when that is too many to try. It knows nothing of
 * keys that depend on each other: `panelFocus.a` and `panelFocus.b` count as
 * able to hold together.
 *
 * @experimental
 */
export function canHoldTogether(a: string, b: string): boolean | undefined {
  const clauses = [parseWhen(a), parseWhen(b)]
  const keys = [...new Set(clauses.flatMap((clause) => [...clause.keys]))]
  const domains = keys.map((key) =>
    domainOf(new Set(clauses.flatMap((clause) => [...(clause.literals.get(key) ?? [])]))),
  )
  const total = domains.reduce((product, domain) => product * domain.length, 1)
  if (total > MAX_ASSIGNMENTS) return undefined
  for (let n = 0; n < total; n++) {
    const values = new Map<string, ContextValue | undefined>()
    let rest = n
    for (const [i, key] of keys.entries()) {
      const domain = domains[i]!
      values.set(key, domain[rest % domain.length])
      rest = Math.floor(rest / domain.length)
    }
    if (clauses.every((clause) => clause.evaluate((key) => values.get(key)))) return true
  }
  return false
}

/**
 * Two commands on one chord.
 *
 * - `conflict`: both can answer, and nothing they declare on purpose decides. The
 *   one that spells out Shift runs (`mod+shift+/` before `mod+?`), else the one
 *   registered later.
 * - `override`: one has a `when` and the other none, so the first wins while its
 *   clause holds. This is how a command takes a chord over on purpose.
 *
 * @experimental
 */
export interface ChordConflict<E = KeybindingEntry> {
  kind: 'conflict' | 'override'
  chord: string
  /** In registration order. For an `override`, `winner` says which one has the `when`. */
  entries: readonly [E, E]
  /** The entry that runs where both could. */
  winner: E
  /** True when the clauses name too many keys to decide, so it is reported to be safe. */
  undecided?: true
}

/**
 * The entries by the press they answer ({@link chordIdentity}), one per command:
 * where a command spells the press twice, the spelling that runs.
 *
 * @experimental
 */
export function entriesByPress(
  entries: readonly KeybindingEntry[],
  os: KeybindingOs,
): Map<string, KeybindingEntry[]> {
  const byPress = new Map<string, KeybindingEntry[]>()
  for (const entry of entries) {
    const id = chordIdentity(entry.keybinding, os)
    const sharing = byPress.get(id) ?? []
    byPress.set(id, sharing)
    const twin = sharing.findIndex((other) => other.command === entry.command)
    if (twin === -1) sharing.push(entry)
    else if (namesShift(entry) && !namesShift(sharing[twin]!)) sharing[twin] = entry
  }
  return byPress
}

/**
 * What a developer reads about a `conflict`.
 *
 * @experimental
 */
export function describeConflict({ chord, entries, winner }: ChordConflict): string {
  const ids = entries.map((entry) => entry.command.id)
  return `${ids.join(' and ')} both claim ${chord}; ${winner.command.id} runs where both can`
}

/**
 * Every pair of commands that share a chord on `os` and can both answer it.
 * Clauses that exclude each other are fine and are not listed. A command
 * registered twice under one id counts once, as its later registration.
 *
 * @experimental
 */
export function findChordConflicts(
  entries: readonly KeybindingEntry[],
  os: KeybindingOs,
): ChordConflict[] {
  const latest = new Map(entries.map((entry) => [entry.command.id, entry.command]))
  const live = entries.filter((entry) => latest.get(entry.command.id) === entry.command)
  const found: ChordConflict[] = []
  for (const [chord, sharing] of entriesByPress(live, os)) {
    for (const [i, first] of sharing.entries()) {
      for (const second of sharing.slice(i + 1)) {
        const pair = { chord, entries: [first, second] as const }
        const spelled =
          namesShift(first) === namesShift(second) ? undefined : namesShift(first) ? first : second
        if ((first.when === undefined) !== (second.when === undefined)) {
          const gated = first.when === undefined ? second : first
          // An ungated chord that names Shift runs first, which hides the gated one (outside a
          // text field, where only a chord with `mod` can run ungated).
          const unreachable = spelled !== undefined && spelled !== gated
          found.push(
            unreachable
              ? { ...pair, kind: 'conflict', winner: spelled }
              : { ...pair, kind: 'override', winner: gated },
          )
          continue
        }
        const together =
          first.when === undefined || second.when === undefined
            ? true
            : canHoldTogether(first.when, second.when)
        if (together === false) continue
        found.push({
          ...pair,
          kind: 'conflict',
          winner: spelled ?? second,
          ...(together === undefined ? { undecided: true as const } : {}),
        })
      }
    }
  }
  return found
}
