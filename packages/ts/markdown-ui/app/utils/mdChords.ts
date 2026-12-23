/**
 * Chord display for markdown chrome, over `@osdlc/ui`'s chords.ts —
 * parsing and platform conventions live THERE; this file only adapts an
 * `EditorCommand.keybinding` (which is optional) to the two ways the toolbar
 * shows a chord. Imports are explicit rather than auto-imported so the file
 * runs outside Nuxt, under plain vitest.
 */

import { chordHint, parseChord } from '@osdlc/ui/app/utils/chords'
import type { DsOs } from '@osdlc/ui/src/index.ts'

/**
 * `DsKbd` `value` tokens for a chord, one per chip, in the order `chordHint`
 * shows them: ⌥⇧⌘ on mac and Ctrl, Alt, Shift elsewhere. `'mod+shift+k'` is
 * `['shift', 'meta', 'k']` on mac. `'meta'` is the token
 * Nuxt UI resolves platform-aware (⌘ / Ctrl), which is exactly what `mod`
 * means. Empty for a command with no keybinding.
 *
 * @experimental
 */
export function mdChordKeys(keybinding: string | undefined, os: DsOs): string[] {
  if (!keybinding) return []
  const parsed = parseChord(keybinding)
  const mod = parsed.mod && 'meta'
  const altShift = [parsed.alt && 'alt', parsed.shift && 'shift']
  const modifiers = os === 'mac' ? [...altShift, mod] : [mod, ...altShift]
  return [...modifiers, parsed.key].filter((key): key is string => Boolean(key))
}

/**
 * Single-string hint (`'⇧⌘K'` / `'Ctrl+Shift+K'`) for `trailingHint`-style
 * slots; `null` for a command with no keybinding.
 *
 * @experimental
 */
export function mdChordHint(keybinding: string | undefined, os: DsOs): string | null {
  return keybinding ? chordHint(keybinding, os) : null
}
