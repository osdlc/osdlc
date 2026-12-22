/**
 * Keyboard-event predicates for the search-and-navigate surfaces: a palette or
 * a switcher binds `keydown` on an autofocused text field, and both of these
 * are about NOT taking a keystroke that belongs to the field.
 *
 * Layer utils are auto-imported into every app that extends this layer, so
 * these names are unprefixed. Chord parsing and matching live in the sibling
 * `./chords.ts`.
 *
 * @experimental
 */

/**
 * Is this keydown still feeding the input method editor?
 *
 * The `keyCode === 229` half is not superstition. `compositionstart` can arrive
 * AFTER the keydown that opened the IME (and `compositionend` BEFORE the one
 * that closed it), and on exactly those events `isComposing` is false while
 * `keyCode` is still 229. It cannot collide with anything a caller tests for:
 * Escape is 27, Enter is 13.
 *
 * What it protects: mid-composition, Escape means "discard the pending
 * characters" and Enter means "accept this candidate". Acting on either as a
 * command throws away what the user is halfway through typing.
 */
export function isImeKeydown(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

/**
 * No modifier at all — the test a list-navigation key must pass before it may
 * take an arrow away from the text field it is bound to. On macOS ⌘↑/⌘↓ jump to
 * the start/end of the field and ⌥↑/⌥↓ move by paragraph; on Windows Ctrl+↑/↓
 * does the same, and ⇧↑/⇧↓ extends the selection on both. All of those are the
 * OS's, not the list's.
 */
export function isUnmodifiedKey(event: KeyboardEvent): boolean {
  return !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
}
