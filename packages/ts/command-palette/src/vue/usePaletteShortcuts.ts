import { onBeforeUnmount, onMounted, toValue, type MaybeRefOrGetter, type Ref } from 'vue'

import type { ChordPlatform } from '../chord.ts'
import type { TargetLike } from '../keys.ts'
import { matchShortcut, stateAfterShortcut, type PaletteShortcut } from '../shortcuts.ts'

/** Options of {@link usePaletteShortcuts}. */
export interface UsePaletteShortcutsOptions<K extends string = string> {
  shortcuts: MaybeRefOrGetter<readonly PaletteShortcut<K>[]>
  open: Ref<boolean>
  scope?: Ref<K | null>
  /** Default `true`. While `false`, keys pass through. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Default `any`: both ⌘ and Ctrl count as `mod`. */
  platform?: MaybeRefOrGetter<ChordPlatform>
}

/** Opens and closes a palette by its shortcuts, on the whole document, while the component is mounted. */
export function usePaletteShortcuts<K extends string>(options: UsePaletteShortcutsOptions<K>) {
  const { open, scope } = options

  function onKeydown(event: KeyboardEvent) {
    if (!(toValue(options.enabled) ?? true)) return
    // The first element of the path is the real target; `event.target` stops at a shadow host.
    const target = event.composedPath()[0] as TargetLike | undefined
    const shortcut = matchShortcut(
      event,
      target,
      toValue(options.shortcuts),
      toValue(options.platform),
    )
    if (!shortcut) return
    event.preventDefault()
    const next = stateAfterShortcut({ open: open.value, scope: scope?.value ?? null }, shortcut)
    if (scope) scope.value = next.scope
    open.value = next.open
  }

  onMounted(() => document.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
}
