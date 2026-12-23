import { onBeforeUnmount, onMounted, toValue, type MaybeRefOrGetter } from 'vue'

import { matchBinding, type Keybinding } from '../binding.ts'
import type { ChordPlatform } from '../chord.ts'
import type { ContextLookup } from '../when.ts'

/** A binding and what it does. */
export interface RunnableKeybinding extends Keybinding {
  run: (event: KeyboardEvent) => void
}

/** Options of {@link useKeybindings}. */
export interface UseKeybindingsOptions {
  /** Default `true`. While `false`, keys pass through. */
  enabled?: MaybeRefOrGetter<boolean | undefined>
  /** Default `any`: both ⌘ and Ctrl count as `mod`. */
  platform?: MaybeRefOrGetter<ChordPlatform | undefined>
  /** The values that `when` conditions read, asked for at each press. */
  lookup?: ContextLookup | undefined
}

/**
 * Runs the matching binding on a key press anywhere in the document, while the component is
 * mounted. The press then goes no further as a browser shortcut. When several components bind the
 * same chord, the one mounted first takes it.
 */
export function useKeybindings(
  bindings: MaybeRefOrGetter<readonly RunnableKeybinding[]>,
  options: UseKeybindingsOptions = {},
): void {
  function onKeydown(event: KeyboardEvent) {
    if (!(toValue(options.enabled) ?? true)) return
    const binding = matchBinding(event, toValue(bindings), {
      platform: toValue(options.platform),
      lookup: options.lookup,
    })
    if (!binding) return
    event.preventDefault()
    binding.run(event)
  }

  onMounted(() => document.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
}
