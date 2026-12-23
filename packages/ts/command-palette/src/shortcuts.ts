import { isCommandChord, matchChord, type ChordEvent, type ChordPlatform } from './chord.ts'
import { isComposingKey, isTextField, type TargetLike } from './keys.ts'

/** A key combination that opens the palette, and where it applies. */
export interface PaletteShortcut<K extends string = string> {
  /** `mod+k`, `mod+shift+p`, `/`. `mod` is ⌘ or Ctrl. */
  chord: string
  /** The scope chip to open on. Omitted: the palette keeps the one it has. */
  scope?: K | undefined
  /** Pressed while the palette is open, close it instead. */
  toggle?: boolean | undefined
  /**
   * Whether it works while a text field has focus. Default: only a chord with `mod`, `ctrl` or
   * `meta` does, so `/` stays text.
   */
  inTextField?: boolean | undefined
  /**
   * A selector for areas that keep this chord for themselves, such as `.cm-editor` for a
   * Markdown editor with its own ⌘K.
   */
  notInside?: string | undefined
}

/** The parts of a keyboard event that {@link matchShortcut} reads. */
export interface ShortcutEvent extends ChordEvent {
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
  defaultPrevented?: boolean
}

function appliesTo(shortcut: PaletteShortcut, target: TargetLike | null | undefined): boolean {
  if (shortcut.notInside && target?.closest?.(shortcut.notInside)) return false
  return (shortcut.inTextField ?? isCommandChord(shortcut.chord)) || !isTextField(target)
}

/**
 * The first shortcut a key press on `target` triggers, or `null`. Nothing matches during IME
 * composition, on key repeat, or once another handler has taken the key.
 */
export function matchShortcut<K extends string>(
  event: ShortcutEvent,
  target: TargetLike | null | undefined,
  shortcuts: readonly PaletteShortcut<K>[],
  platform: ChordPlatform = 'any',
): PaletteShortcut<K> | null {
  if (isComposingKey(event) || event.repeat || event.defaultPrevented) return null
  return shortcuts.find((s) => matchChord(event, s.chord, platform) && appliesTo(s, target)) ?? null
}

/** Whether a palette is open, and on which scope chip. */
export interface PaletteState<K extends string = string> {
  open: boolean
  scope: K | null
}

/** The palette's state after a shortcut. A toggle that closes leaves the scope alone. */
export function stateAfterShortcut<K extends string>(
  state: PaletteState<K>,
  shortcut: PaletteShortcut<K>,
): PaletteState<K> {
  if (shortcut.toggle && state.open) return { open: false, scope: state.scope }
  return { open: true, scope: shortcut.scope ?? state.scope }
}
