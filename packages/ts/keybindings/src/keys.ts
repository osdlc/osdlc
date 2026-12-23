/** The modifier flags of a keyboard or mouse event. */
export interface ModifierState {
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/**
 * No modifier held. Arrows must pass this before a list takes them from a text field: ⌘↑, ⌥↑ and
 * ⇧↑ move the caret or extend the selection there.
 */
export function isUnmodified(event: ModifierState): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * Is this keydown still feeding an input method editor? Enter then accepts a candidate and
 * Escape discards one. `keyCode` 229 covers the keydown that opens a composition, which some
 * browsers send before `isComposing` is set.
 */
export function isComposingKey(event: {
  key: string
  isComposing?: boolean
  keyCode?: number
}): boolean {
  return event.isComposing === true || event.keyCode === 229
}

/** The parts of an element that the target checks read. */
export interface TargetLike {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

const TEXT_FIELD =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"]'

/**
 * Is a keystroke on this element text? True for form fields, `contenteditable`, ARIA text roles
 * and anything inside one. A `<select>` counts, since letters choose an option in it.
 * `role="combobox"` alone does not, because a select-like button carries it too.
 */
export function isTextField(target: TargetLike | null | undefined): boolean {
  if (!target) return false
  if (target.isContentEditable) return true
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName?.toUpperCase() ?? '')) return true
  return Boolean(target.closest?.(TEXT_FIELD))
}

/** The parts of an event that {@link targetOf} reads. */
export interface TargetedEvent {
  target?: unknown
  composedPath?: () => readonly unknown[]
}

/**
 * The element an event started on, also inside an open shadow root, where `event.target` stops at
 * the host. Call it while the event is being handled: the path is empty afterwards.
 */
export function targetOf(event: TargetedEvent): TargetLike | null {
  return (event.composedPath?.()[0] ?? event.target ?? null) as TargetLike | null
}
