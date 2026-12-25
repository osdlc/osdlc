import { computed, onMounted, onUnmounted, type ComputedRef, type WritableComputedRef } from 'vue'

import { keybindingEntries, pickPress, type KeybindingEntry } from '../utils/keybindingRegistry'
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
 * Every chord of this window's commands, the person's own included. What the
 * dispatcher, the terminal's key routing and the conflict check read.
 *
 * @experimental
 */
export function useKeybindingRegistry(): ComputedRef<readonly KeybindingEntry[]> {
  const commands = useWindowCommands()
  return computed(() => keybindingEntries(commands.value))
}

/**
 * The label of a command's primary chord in this window (`⌘K`), for a control
 * that names it. Undefined when the command has no chord or is not here.
 *
 * @experimental
 */
export function useCommandHint(id: string): ComputedRef<string | undefined> {
  const commands = useWindowCommands()
  const { os } = useDsOs()
  return computed(() => {
    const chord = commands.value.findLast((command) => command.id === id)?.keybinding
    return chord && chordHint(chord, os.value)
  })
}

/**
 * The single global keydown dispatcher. Call once (from `layouts/default.vue`)
 * — internally mounts/unmounts its own `window` `keydown` listener. `pickPress`
 * picks ONE entry of `useKeybindingRegistry()` to run:
 *
 * - An IME composition (`isComposing`) dispatches nothing.
 * - A command's `when` clause is evaluated against the context keys, with
 *   `inputFocus` taken from THIS event's target, so the answer does not depend
 *   on whether `focusin` has been processed yet.
 * - Which command runs, including in a text control, is `pickPress` in
 *   `utils/keybindingRegistry.ts`.
 *
 * The registry reads `useWindowCommands()`, not `useContributions()`.
 * A chord is an affordance like any other: a command that does not exist in
 * this window must not be reachable from its keyboard either, or "off by
 * construction" would mean "off in the menus".
 *
 * @experimental
 */
export function useKeybindings() {
  const entries = useKeybindingRegistry()
  const contextKeys = useContextKeys()

  function onKeydown(e: KeyboardEvent) {
    if (e.isComposing) return
    const os = useDsOs().os.value
    const editable = isEditableEvent(e)
    const lookup = (key: string) => (key === 'inputFocus' ? editable : contextKeys.get(key))
    const context = { editable, handled: e.defaultPrevented, lookup }
    const chosen = pickPress(entries.value, e, os, context)
    if (!chosen) return
    e.preventDefault()
    void chosen.command.run('keybinding')
  }

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onKeydown))
}
