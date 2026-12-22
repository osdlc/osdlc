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
 * `DsKbd` `value` tokens for a chord, one per chip, in mod→shift→alt→key
 * order — `'mod+shift+k'` → `['meta', 'shift', 'k']`. `'meta'` is the token
 * Nuxt UI resolves platform-aware (⌘ / Ctrl), which is exactly what `mod`
 * means. Empty for a command with no keybinding.
 *
 * @experimental
 */
export function mdChordKeys(keybinding: string | undefined): string[] {
  if (!keybinding) return []
  const parsed = parseChord(keybinding)
  const keys: string[] = []
  if (parsed.mod) keys.push('meta')
  if (parsed.shift) keys.push('shift')
  if (parsed.alt) keys.push('alt')
  if (parsed.key) keys.push(parsed.key)
  return keys
}

/**
 * Single-string hint (`'⌘⇧K'` / `'Ctrl+Shift+K'`) for `trailingHint`-style
 * slots; `null` for a command with no keybinding.
 *
 * @experimental
 */
export function mdChordHint(keybinding: string | undefined, os: DsOs): string | null {
  return keybinding ? chordHint(keybinding, os) : null
}
