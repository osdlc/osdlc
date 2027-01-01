<script setup lang="ts">
// @experimental
// `DsContextMenu` — floating right-click surface: fixed-positioned at a
// given `(x, y)`, rendered from typed `DsMenuGroup[]`, closes on outside
// click, `Escape`, or selection.
//
// Positioning + rendering only — the caller wires the `contextmenu`
// listener and supplies `(x, y)` and the item sets.
//
// Do NOT use for element-anchored dropdowns — compose `DsMenu` directly
// inside a `UPopover`/`UDropdownMenu` for that. `DsContextMenu` is
// cursor-positioned, not anchored.
//
// The viewport clamp, the flip above the cursor, the measured height and
// the height cap all live in `useAnchoredPosition` — see its header.
//
// Consumes: useAnchoredPosition, DsMenu (and, through it,
// surfaceClasses('overlay')).
import { onBeforeUnmount, onMounted, ref } from 'vue'
// Explicit value + type import — see DsMenu.vue's note on Storybook portability.
import DsMenu, { type DsMenuGroup } from './DsMenu.vue'
import { useAnchoredPosition } from '../composables/useAnchoredPosition'

const props = defineProps<{
  modelValue: boolean
  /** Viewport x/y in px — typically the triggering `contextmenu` event's coords. */
  x: number
  y: number
  groups: DsMenuGroup[]
  selectedKey?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  select: [key: string]
}>()

const rootEl = ref<HTMLElement | null>(null)

const { position, maxHeight } = useAnchoredPosition({
  el: rootEl,
  anchor: () => ({ x: props.x, y: props.y }),
  open: () => props.modelValue,
  // The rows' content, not the array reference: a caller may fill a group's
  // `items` in place (a context-menu composable swaps its "Loading…" row
  // for the resolved rows), and the grown menu has to be measured again.
  // Every field is serialized, since a hint, an intent or a label can each
  // change the menu's size. `DsMenuGroup` holds only strings and booleans.
  deps: () => JSON.stringify(props.groups),
})

function close() {
  emit('update:modelValue', false)
}

function onSelect(key: string) {
  emit('select', key)
  close()
}

function onPointerDown(event: MouseEvent) {
  if (!props.modelValue) return
  if (rootEl.value && event.target instanceof Node && rootEl.value.contains(event.target)) {
    return
  }
  close()
}

function onKeydown(event: KeyboardEvent) {
  if (!props.modelValue || event.key !== 'Escape') return
  // One press closes one thing: what lies under the menu leaves the key alone.
  event.preventDefault()
  close()
}

onMounted(() => {
  // A finger may send no `mousedown`: not on plain text in Safari, and not after a long press.
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('mousedown', onPointerDown, true)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('mousedown', onPointerDown, true)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <!-- Positioning only. The card, and the scrolling, are DsMenu's. This is
         the box the composable measures: a `fixed` box shrink-wraps its
         content, and DsMenu's `max-height` is what that content is clamped to. -->
    <div
      v-if="modelValue"
      ref="rootEl"
      class="fixed z-50"
      role="menu"
      :style="{
        left: `${position.left}px`,
        top: `${position.top}px`,
      }"
    >
      <DsMenu
        :groups="groups"
        :selected-key="selectedKey"
        :max-height="maxHeight"
        menu
        @select="onSelect"
      />
    </div>
  </Teleport>
</template>
