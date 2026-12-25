import { computed, nextTick, watch, type Ref } from 'vue'

import { isUnmodified } from '../keys.ts'
import { activeScopeKey, scopeForPrefix, stepScope } from '../scopes.ts'
import type { PaletteScope } from '../types.ts'
import { elementId, findById } from './elementId.ts'
import { keepFocus } from './keepFocus.ts'

/** The scope chip row: a roving tabindex over toggle buttons, and prefixes typed in the field. */
export function useScopeChips(
  baseId: string,
  scopes: () => readonly PaletteScope[],
  scope: Ref<string | null>,
  label: () => string,
  close: () => void,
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
    if (event.key === 'Escape') return close()
    const chip = event.currentTarget as Element
    const next = isUnmodified(event) ? stepScope(scopes(), active.value, event.key) : null
    if (next === null) return
    event.preventDefault()
    scope.value = next
    void nextTick(() => findById(chipId(next), chip)?.focus())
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
        onMousedown: keepFocus,
        onClick: () => {
          scope.value = chip.key
        },
        onKeydown: onChipKeydown,
      }
    },
  }
}
