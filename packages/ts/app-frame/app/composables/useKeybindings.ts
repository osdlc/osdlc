import { computed, onMounted, onUnmounted, type WritableComputedRef } from 'vue'

import { pickBinding } from '../utils/keybindingPick'
import { useCapture } from './useCapture'
import { useContextKeys } from './useContextKeys'

/**
 * Whether the command palette is on screen — a VIEW of the capture surface's
 * state rather than a ref of its own.
 *
 * ⌘K opens ONE surface with two modes, so "the palette is open" is
 * "the surface is open in command mode". Writing `true` opens command mode;
 * `false` dismisses it — which returns to the capture bar when command mode
 * was reached from there, and closes the surface otherwise.
 *
 * @experimental
 */
export function useCommandPaletteOpen(): WritableComputedRef<boolean> {
  const capture = useCapture()
  return computed({
    get: () => capture.state.open && capture.state.mode === 'commands',
    set: (value: boolean) => {
      if (value) capture.open({ mode: 'commands' })
      else capture.dismissCommands()
    },
  })
}

/**
 * The single global keydown dispatcher. Call once (from `layouts/default.vue`)
 * — internally mounts/unmounts its own `window` `keydown` listener. Iterates
 * `useWindowCommands()` filtering to those whose `keybinding` matches the
 * press, and `pickBinding` picks ONE command to run:
 *
 * - An IME composition (`isComposing`) dispatches nothing.
 * - A command's `when` clause is evaluated against the context keys, with
 *   `inputFocus` taken from THIS event's target, so the answer does not depend
 *   on whether `focusin` has been processed yet.
 * - A chord that names Shift exactly as it is held goes before one that matches
 *   only because the layout needs Shift to type its symbol or digit.
 * - Which command runs, including in a text control, is `pickBinding` in
 *   `utils/keybindingPick.ts`.
 *
 * The source is `useWindowCommands()`, not `useContributions()`.
 * A chord is an affordance like any other: a command that does not exist in
 * this window must not be reachable from its keyboard either, or "off by
 * construction" would mean "off in the menus".
 *
 * @experimental
 */
export function useKeybindings() {
  const commands = useWindowCommands()
  const contextKeys = useContextKeys()

  function onKeydown(e: KeyboardEvent) {
    if (e.isComposing) return
    const os = useDsOs().os.value
    const editable = isEditableEvent(e)
    const lookup = (key: string) => (key === 'inputFocus' ? editable : contextKeys.get(key))
    const candidates = commands.value.filter(
      (command) =>
        command.keybinding !== undefined &&
        matchChord(e, command.keybinding, os, { allowEditable: true }),
    )
    const context = { editable, handled: e.defaultPrevented, lookup }
    // Shift+7 types `/` on a German keyboard, so it matches both `mod+/` and `mod+shift+7`.
    const sameShift = candidates.filter((c) => parseChord(c.keybinding!).shift === e.shiftKey)
    const chosen = pickBinding(sameShift, context) ?? pickBinding(candidates, context)
    if (!chosen) return
    e.preventDefault()
    chosen.run('keybinding')
  }

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onKeydown))
}
