/**
 * Chord-spelling bridge: commands carry keybindings in the portable
 * spelling (`'mod+shift+k'`); CodeMirror wants `'Mod-Shift-k'`. The editor
 * derives its keymap from the command catalogue with
 * {@link keymapFromCommands}, so omitting a plugin removes its chords along
 * with its commands.
 */

import { defaultKeymap } from '@codemirror/commands'
import type { KeyBinding } from '@codemirror/view'
import type { EditorCommand } from './commands/catalogue.ts'

const MODIFIERS: Record<string, string> = {
  mod: 'Mod',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
}

/** Named keys whose DOM `KeyboardEvent.key` spelling has an internal capital. */
const NAMED_KEYS: Record<string, string> = {
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
}

/**
 * `'mod+shift+k'` → `'Mod-Shift-k'`. Modifiers are matched case-insensitively.
 * Single letters are lowercased; named keys get their DOM `KeyboardEvent.key`
 * spelling (`enter` → `Enter`) — CodeMirror matches the base name verbatim
 * against the event's key name, so the case must be exact. The plus key is
 * written as itself (`'mod++'` → `'Mod-+'`).
 */
export function toCodeMirrorKey(chord: string): string {
  // A chord on the plus key itself ends in one: `'mod++'`.
  const plus = chord.endsWith('+')
  const parts = (plus ? chord.slice(0, -1) : chord).split('+')
  const raw = plus ? '+' : (parts.pop() ?? '')
  if (plus && parts.at(-1) === '') parts.pop()
  const mods = parts.map((part) => MODIFIERS[part.toLowerCase()] ?? part)
  const key =
    raw.length === 1
      ? raw.toLowerCase()
      : (NAMED_KEYS[raw.toLowerCase()] ?? raw[0]!.toUpperCase() + raw.slice(1).toLowerCase())
  return [...mods, key].join('-')
}

/**
 * One KeyBinding per command that declares a `keybinding`.
 *
 * @experimental
 */
export function keymapFromCommands(cmds: readonly EditorCommand[]): KeyBinding[] {
  const bindings: KeyBinding[] = []
  for (const cmd of cmds) {
    if (!cmd.keybinding) continue
    bindings.push({
      key: toCodeMirrorKey(cmd.keybinding),
      run: cmd.run,
      ...(cmd.preventDefault ? { preventDefault: true } : {}),
    })
  }
  return bindings
}

/**
 * CodeMirror's `defaultKeymap` without `Mod-/` (toggle comment): markdown has
 * no line comment to toggle, and the app shell binds ⌘/ to its shortcuts panel.
 */
export const editorDefaultKeymap: readonly KeyBinding[] = defaultKeymap.filter(
  (binding) => binding.key !== 'Mod-/',
)
