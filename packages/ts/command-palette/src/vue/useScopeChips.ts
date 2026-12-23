import { computed, nextTick, watch, type Ref } from 'vue'

import { isUnmodified } from '../keys.ts'
import { activeScopeKey, scopeForPrefix, stepScope } from '../scopes.ts'
import type { PaletteScope } from '../types.ts'
import { elementId } from './elementId.ts'

/** The scope chip row: a roving tabindex over toggle buttons, and prefixes typed in the field. */
export function useScopeChips(
  baseId: string,
  scopes: () => readonly PaletteScope[],
  scope: Ref<string | null>,
  label: () => string,
) {
  const active = computed(() => activeScopeKey(scopes(), scope.value) ?? scope.value)
  const chipId = (key: string) => elementId(`${baseId}-scope`, key)

  // The caller filters by `scope`, so it must hold the chip that shows as active.
  watch(
    [active, scope],
    ([key]) => {
      scope.value = key
    },
    { immediate: true },
  )

  function onChipKeydown(event: KeyboardEvent) {
    const next = isUnmodified(event) ? stepScope(scopes(), active.value, event.key) : null
    if (next === null) return
    event.preventDefault()
    scope.value = next
    void nextTick(() => document.getElementById(chipId(next))?.focus())
  }

  return {
    active,
    /** ⌫ in an empty field: back to the first chip. */
    reset() {
      const first = scopes()[0]
      if (first) scope.value = first.key
    },
    onBeforeinput(event: Event) {
      const input = event as InputEvent
      const field = event.target as HTMLInputElement
      const key = scopeForPrefix(scopes(), active.value, input, field.value)
      if (key === null) return
      event.preventDefault()
      scope.value = key
    },
    getScopeGroupProps: () => ({ role: 'group', 'aria-label': label() }),
    getScopeProps(chip: PaletteScope) {
      const isActive = chip.key === active.value
      return {
        id: chipId(chip.key),
        type: 'button' as const,
        tabindex: isActive ? 0 : -1,
        'aria-pressed': isActive,
        // Focus stays in the input, where the keys are handled.
        onMousedown: (event: MouseEvent) => event.preventDefault(),
        onClick: () => {
          scope.value = chip.key
        },
        onKeydown: onChipKeydown,
      }
    },
  }
}
