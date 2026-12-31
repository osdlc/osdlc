<script setup lang="ts">
/**
 * The right-click menu on a collapsed pane's indicator: pick a style for *this*
 * pane, or hand it back to the global default.
 *
 * Deliberately minimal and design-system-free — it exists so the package works
 * standalone. A host with its own menu system sets `indicator-menu="none"` on
 * <PaneGroup> and renders its own from the `indicator-menu` event. Its
 * payload carries the pane, the click and the styles to list.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { PaneIndicatorDefinition, PaneIndicatorId } from './paneIndicators.ts'

const props = defineProps<{
  /** Pane whose indicator was right-clicked. */
  paneId: string
  /** Presentational pane label for the menu heading. */
  label: string
  /** Viewport coordinates of the click. */
  x: number
  y: number
  /** Selectable styles (hidden ones already filtered out). */
  styles: PaneIndicatorDefinition[]
  /** The style currently in effect for this pane. */
  current: PaneIndicatorId
  /** Whether the current value comes from a per-pane override. */
  overridden: boolean
  /** Label of the style the pane would follow with no override. */
  inheritedLabel: string
}>()

const emit = defineEmits<{
  (e: 'select', style: PaneIndicatorId): void
  (e: 'clear'): void
  (e: 'close'): void
}>()

const root = ref<HTMLElement | null>(null)
const position = ref({ left: props.x, top: props.y })

/** Keep the menu inside the viewport once it has a measured box. */
function clamp() {
  const el = root.value
  if (!el) return
  position.value = {
    left: Math.max(4, Math.min(props.x, window.innerWidth - el.offsetWidth - 8)),
    top: Math.max(4, Math.min(props.y, window.innerHeight - el.offsetHeight - 8)),
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  // The press is spent: it does not also close a drawer under the menu.
  e.preventDefault()
  emit('close')
}

onMounted(() => {
  clamp()
  document.addEventListener('keydown', onKeydown)
})
onUnmounted(() => document.removeEventListener('keydown', onKeydown))
watch(() => [props.x, props.y], clamp)

const style = computed(() => ({
  left: `${position.value.left}px`,
  top: `${position.value.top}px`,
}))
</script>

<template>
  <Teleport to="body">
    <div
      class="pane-menu__scrim"
      @pointerdown="emit('close')"
      @contextmenu.prevent="emit('close')"
    />
    <div
      ref="root"
      class="pane-menu"
      role="menu"
      :style="style"
      :data-pane-menu="paneId"
      @click.stop
      @contextmenu.prevent.stop
    >
      <div class="pane-menu__head">{{ label }} — indicator</div>
      <button
        v-for="definition in styles"
        :key="definition.id"
        type="button"
        class="pane-menu__item"
        role="menuitemradio"
        :aria-checked="definition.id === current"
        :data-pane-menu-style="definition.id"
        @click="emit('select', definition.id)"
      >
        <span class="pane-menu__check">{{ definition.id === current ? '✓' : '' }}</span>
        <span>{{ definition.label }}</span>
        <span v-if="definition.description" class="pane-menu__hint">
          — {{ definition.description }}
        </span>
      </button>
      <div class="pane-menu__sep" />
      <button
        type="button"
        class="pane-menu__item"
        role="menuitemradio"
        :aria-checked="!overridden"
        data-pane-menu-style="__inherit"
        @click="emit('clear')"
      >
        <span class="pane-menu__check">{{ overridden ? '' : '✓' }}</span>
        <span>Follow the global setting ({{ inheritedLabel }})</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.pane-menu__scrim {
  position: fixed;
  inset: 0;
  z-index: 9998;
}
.pane-menu {
  position: fixed;
  z-index: 9999;
  min-width: 232px;
  padding: 4px;
  border: 1px solid var(--pane-border, #e5e7eb);
  border-radius: 8px;
  background: var(--pane-menu-bg, var(--pane-surface, #ffffff));
  color: var(--pane-menu-fg, var(--pane-fg, #111827));
  box-shadow: var(--pane-menu-shadow, 0 14px 44px rgba(0, 0, 0, 0.19));
  font-size: 12px;
}
.pane-menu__head {
  padding: 6px 10px 5px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--pane-header-fg, #6b7280);
}
.pane-menu__item {
  display: flex;
  align-items: baseline;
  gap: 2px;
  width: 100%;
  padding: 5px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.pane-menu__item:hover,
.pane-menu__item:focus-visible {
  background: var(--pane-menu-hover-bg, rgba(0, 0, 0, 0.06));
}
.pane-menu__check {
  width: 14px;
  flex: 0 0 14px;
}
.pane-menu__hint {
  color: var(--pane-header-fg, #6b7280);
}
.pane-menu__sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--pane-border, #e5e7eb);
}

@media (pointer: coarse) {
  .pane-menu__item {
    align-items: center;
    min-height: 44px;
  }
}
</style>
