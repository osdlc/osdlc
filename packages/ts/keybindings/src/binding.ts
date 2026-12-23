import { isAppChord, matchChord, parseChord, type ChordEvent, type ChordPlatform } from './chord.ts'
import { isComposingKey, isTextField, targetOf, type TargetedEvent } from './keys.ts'
import { parseWhen, type ContextLookup } from './when.ts'

/** A chord, and when it applies. */
export interface Keybinding {
  /** `mod+k`, `mod+shift+p`, `/`. */
  chord: string
  /**
   * The condition under which it applies, in the language of `parseWhen`. The key `inputFocus` is
   * always known: it holds while a text field has focus.
   */
  when?: string | undefined
  /**
   * Whether it works while a text field has focus. Default: when its `when` names `inputFocus`,
   * or else when the chord is a command there too (`isAppChord`), so `/` stays text.
   */
  inTextField?: boolean | undefined
  /**
   * A selector for areas that keep this chord for themselves, such as `.cm-editor` for a Markdown
   * editor with its own ⌘K. Read by {@link matchBinding}.
   */
  notInside?: string | undefined
}

/** What {@link pickBinding} judges the candidates against. */
export interface PressContext {
  /** The press started in a text field. */
  editable: boolean
  /**
   * The text field already took the press (`defaultPrevented`). Only a binding that asks for text
   * fields, by `inTextField` or by `inputFocus` in its `when`, can still have it.
   */
  handled?: boolean | undefined
  /** The values that `when` conditions read. Default: every key but `inputFocus` is unset. */
  lookup?: ContextLookup | undefined
}

function worksInTextField(binding: Keybinding, handled: boolean): boolean {
  if (binding.inTextField !== undefined) return binding.inTextField
  if (binding.when !== undefined && parseWhen(binding.when).keys.has('inputFocus')) return true
  return !handled && isAppChord(binding.chord)
}

/**
 * The one binding that a press runs, among `candidates` that all have the pressed chord. A binding
 * whose `when` holds beats one without a `when`, and among equals the last one wins. It takes no
 * event, so a list of shortcuts can use it to show which one is active.
 */
export function pickBinding<B extends Keybinding>(
  candidates: readonly B[],
  press: PressContext,
): B | null {
  const { editable, handled = false } = press
  const lookup: ContextLookup = (key) => (key === 'inputFocus' ? editable : press.lookup?.(key))
  const eligible = candidates.filter((b) => !editable || worksInTextField(b, handled))
  return (
    eligible.findLast((b) => b.when !== undefined && parseWhen(b.when).evaluate(lookup)) ??
    eligible.findLast((b) => b.when === undefined) ??
    null
  )
}

/** The parts of a keyboard event that {@link matchBinding} reads. */
export interface KeyPress extends ChordEvent, TargetedEvent {
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
  defaultPrevented?: boolean
}

/** Options of {@link matchBinding}. */
export interface MatchOptions {
  /** Default `any`: both ⌘ and Ctrl count as `mod`. */
  platform?: ChordPlatform | undefined
  /** The values that `when` conditions read. */
  lookup?: ContextLookup | undefined
}

const reported = new Set<string>()

/** Can the chord and the condition be parsed? Reports each mistake to the console once. */
function isValid(binding: Keybinding): boolean {
  try {
    parseChord(binding.chord)
    if (binding.when !== undefined) parseWhen(binding.when)
    return true
  } catch (error) {
    const message = `Skipped a keybinding. ${(error as Error).message}`
    // oxlint-disable-next-line no-console -- a key press has no caller to return the mistake to
    if (!reported.has(message)) console.error(message)
    reported.add(message)
    return false
  }
}

/**
 * The binding a key press runs, or `null`. Nothing matches while an input method is composing, on
 * key repeat, or once another handler has called `preventDefault()`. To choose otherwise, use
 * `matchChord` and {@link pickBinding}. A binding whose chord or condition is invalid is skipped and
 * reported to the console, so that one mistake does not stop the others.
 */
export function matchBinding<B extends Keybinding>(
  event: KeyPress,
  bindings: readonly B[],
  options: MatchOptions = {},
): B | null {
  if (isComposingKey(event) || event.repeat || event.defaultPrevented) return null
  const target = targetOf(event)
  const candidates = bindings.filter(
    (b) =>
      isValid(b) &&
      matchChord(event, b.chord, options.platform) &&
      !(b.notInside && target?.closest?.(b.notInside)),
  )
  return pickBinding(candidates, { editable: isTextField(target), lookup: options.lookup })
}
