import type { KeybindingOs } from './keybinding'
import { parseWhen, type ContextValue } from './when'

/**
 * The slice of a resolved command (`WindowCommand`) the pick reads.
 *
 * @experimental
 */
export interface BoundCommand {
  keybinding?: string
  when?: string
}

/**
 * What a key press is judged against.
 *
 * @experimental
 */
export interface PressContext {
  /** The press started in a text control. */
  editable: boolean
  /** The control already called `preventDefault`. */
  handled: boolean
  /** Context keys; `inputFocus` should agree with `editable`. */
  lookup: (key: string) => ContextValue | undefined
}

/**
 * The one command a press runs among `candidates`, every one of them bound to
 * the pressed chord, in registration order. The rules the dispatcher and the
 * shortcuts panel share:
 *
 * - In a text control a command is eligible when its `when` names
 *   `inputFocus`, or when its chord is an app chord (`isAppChord`) the control
 *   did not handle.
 * - A command whose `when` holds beats one with no `when`; among equals the
 *   later registration wins.
 *
 * @experimental
 */
export function pickBinding<C extends BoundCommand>(
  candidates: readonly C[],
  press: PressContext,
): C | undefined {
  // Newest first, so the first command with a holding `when` is the winner;
  // an ungated match is kept only as the fallback.
  let fallback: C | undefined
  for (let i = candidates.length - 1; i >= 0; i--) {
    const command = candidates[i]!
    if (!command.keybinding) continue
    const reachesText = !press.handled && isAppChord(command.keybinding)
    if (command.when === undefined) {
      if (!press.editable || reachesText) fallback ??= command
      continue
    }
    const clause = parseWhen(command.when)
    if (press.editable && !reachesText && !clause.keys.has('inputFocus')) continue
    if (clause.evaluate(press.lookup)) return command
  }
  return fallback
}

/** What Shift types on a US keyboard, each symbol at the index of its key in {@link UNSHIFTED}. */
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?'
const UNSHIFTED = "`1234567890-=[]\\;',./"

/**
 * One spelling per chord, so `shift+mod+k` and `mod+shift+k` compare equal, and
 * so do `mod+?`, `mod+shift+?` and `mod+shift+/`, which one press matches on a
 * US keyboard. With `os`, chords that are the same keys there compare equal
 * too: `ctrl` is `mod` off macOS.
 *
 * @experimental
 */
export function chordIdentity(chord: string, os: KeybindingOs = 'mac'): string {
  const p = parseChord(chord)
  const mod = p.mod || (os !== 'mac' && p.ctrl === true)
  const ctrl = p.ctrl === true && os === 'mac'
  const symbol = p.key.length === 1 ? SHIFTED.indexOf(p.key) : -1
  const shift = p.shift || symbol >= 0
  const key = symbol >= 0 ? UNSHIFTED[symbol] : p.key
  return `${mod ? 'mod+' : ''}${ctrl ? 'ctrl+' : ''}${shift ? 'shift+' : ''}${p.alt ? 'alt+' : ''}${key}`
}
