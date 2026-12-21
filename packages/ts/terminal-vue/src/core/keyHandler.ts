/**
 * xterm's `attachCustomKeyEventHandler`, driven by `routeChord`: the one place
 * a terminal keystroke is given to exactly one side, the app or the shell.
 *
 * The window's keydown dispatcher (the host frame's keybinding dispatcher) listens on
 * `window`, and a keydown in xterm's textarea bubbles to it after xterm's own
 * listener ran. Nothing in the frame says which side a chord is for, so this
 * handler settles it without the frame's help:
 *
 *   - app chord, which the dispatcher runs from an editable target (its `when`
 *     names `inputFocus`): return false. xterm ignores the key and the event
 *     bubbles to the dispatcher, which runs the command.
 *   - any other app chord (no `inputFocus` in its `when`, like the palette):
 *     run the command here, stop the event, return
 *     false. The dispatcher never sees it, so it cannot run twice.
 *   - shell chord: stop the event so the dispatcher never sees it, return true.
 *     xterm sends it to the PTY.
 *
 * keyup and keypress get the same return value as keydown, so xterm ignores or
 * sends them in step with it, but they run nothing and stop nothing. That holds
 * for a platform chord too (copy, paste, a macOS line-edit byte): the action runs
 * on keydown only, and its keyup/keypress return false so xterm sends nothing.
 */
import {
  platformChord,
  routeChord,
  type ChordCommand,
  type KeyPolicyConfig,
  type PlatformChordAction,
} from './keyPolicy.ts'

/**
 * What `createKeyHandler` needs from the host.
 *
 * @experimental
 */
export interface KeyHandlerDeps {
  commands(): readonly ChordCommand[]
  config(): KeyPolicyConfig
  matches(event: KeyboardEvent, chord: string): boolean
  holds(when: string): boolean
  /** Run an app command directly (the dispatcher will not). */
  run(commandId: string): void
  mac(): boolean
  hasSelection(): boolean
  /** Perform a platform chord: send bytes, copy the selection or paste. */
  perform(action: PlatformChordAction): void
}

/**
 * The handler for xterm's `attachCustomKeyEventHandler`, driven by `routeChord`.
 *
 * @experimental
 */
export function createKeyHandler(deps: KeyHandlerDeps): (event: KeyboardEvent) => boolean {
  return (event) => {
    if (event.isComposing) return true
    const effects = event.type === 'keydown'
    const route = routeChord(event, {
      commands: deps.commands(),
      config: deps.config(),
      mac: deps.mac(),
      matches: deps.matches,
      holds: deps.holds,
    })

    if (route.side === 'app') {
      if (effects && !route.dispatcher) {
        event.preventDefault()
        event.stopPropagation()
        deps.run(route.command.id)
      }
      return false
    }

    const action = platformChord(event, { mac: deps.mac(), hasSelection: deps.hasSelection() })
    if (action) {
      if (effects) {
        event.preventDefault()
        event.stopPropagation()
        deps.perform(action)
      }
      return false
    }

    if (effects) event.stopPropagation()
    return true
  }
}
