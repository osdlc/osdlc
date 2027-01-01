<script setup lang="ts">
/**
 * The strip a collapsed pane leaves behind.
 *
 * One component renders every registered style — what differs is data on the
 * {@link PaneIndicatorDefinition} (width, whether an icon/label/grip shows,
 * whether hovering peeks), so an app-registered style needs no component of its
 * own. A pane that wants arbitrary collapsed content uses the pane's
 * `collapsed` slot instead and this component never renders.
 *
 * It is deliberately absolutely positioned over its pane rather than laid out
 * in flow: the pane itself animates from full size (width, or height in a
 * column) down to the indicator size, and cross-fading a positioned overlay
 * avoids a second element competing for that size mid-slide.
 */
import type { PaneIndicatorDefinition } from './paneIndicators.ts'

const props = defineProps<{
  /** The resolved style for this pane. */
  definition: PaneIndicatorDefinition
  /** Presentational pane label (used by styles that show one). */
  label: string
  /** Glyph for styles that show an icon. */
  icon: string
  /** Layout axis of the pane's group; a column pane collapses to a horizontal bar. */
  axis?: 'row' | 'column'
  /** Which edge the pane is docked on. */
  side: 'start' | 'end'
  /** Whether the pane is collapsed. While false the button is disabled and aria-hidden. */
  collapsed: boolean
  /** Whether this indicator's peek overlay is open. */
  peeking: boolean
}>()

const emit = defineEmits<{
  (e: 'expand'): void
  (e: 'menu', event: MouseEvent): void
  (e: 'peek-enter'): void
  (e: 'peek-leave'): void
}>()

function onPointerEnter() {
  if (props.definition.peek && props.collapsed) emit('peek-enter')
}
function onPointerLeave() {
  if (props.definition.peek) emit('peek-leave')
}
</script>

<template>
  <button
    type="button"
    class="pane-indicator"
    :class="[
      `pane-indicator--${definition.id}`,
      definition.className,
      {
        'pane-indicator--peek': definition.peek,
        'pane-indicator--on': peeking,
        'pane-indicator--end': side === 'end',
        'pane-indicator--column': axis === 'column',
      },
    ]"
    :data-pane-indicator="definition.id"
    :disabled="!collapsed"
    :aria-hidden="collapsed ? undefined : 'true'"
    :aria-label="`Expand ${label}`"
    :aria-expanded="peeking"
    :title="label"
    @click="emit('expand')"
    @contextmenu.prevent.stop="emit('menu', $event)"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
  >
    <span v-if="definition.icon" class="pane-indicator__icon" aria-hidden="true">{{ icon }}</span>
    <span v-if="definition.showLabel" class="pane-indicator__label">{{ label }}</span>
    <span v-if="definition.grip" class="pane-indicator__grip" aria-hidden="true" />
  </button>
</template>

<style scoped>
/* inset:0 inside the (position:relative) pane — the pane owns the width
   animation; the indicator only cross-fades in behind/ahead of it. */
.pane-indicator {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 10px 0 0;
  border: 0;
  margin: 0;
  overflow: hidden;
  background: var(--pane-indicator-bg, #ececef);
  /* --pane-rail-fg is the pre-indicator name for this ink; a consumer already
     bridging it keeps working without knowing indicators exist. */
  color: var(--pane-indicator-fg, var(--pane-rail-fg, #8e8e96));
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity var(--pane-motion-label, 0.18s ease) 0.14s,
    background-color var(--pane-motion-fast, 0.15s ease);
}
.pane--collapsed > .pane-indicator {
  opacity: 1;
  pointer-events: auto;
}
.pane-indicator:hover {
  background: var(--pane-indicator-bg-hover, #e0e0e5);
  color: var(--pane-indicator-fg-hover, inherit);
}
.pane-indicator:focus-visible {
  outline: 2px solid
    var(--pane-indicator-focus-ring, var(--pane-focus-ring, rgba(59, 130, 246, 0.5)));
  outline-offset: -2px;
}

.pane-indicator__icon {
  flex: 0 0 auto;
  display: flex;
  font-size: 0.7rem;
  line-height: 1;
}
.pane-indicator__label {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  font-size: 8px;
  letter-spacing: 1.4px;
  font-weight: 750;
  text-transform: uppercase;
  white-space: nowrap;
  color: var(--pane-indicator-label-fg, var(--pane-rail-fg, #9a9aa2));
}
.pane-indicator__grip {
  width: 3px;
  flex: 1;
  margin: 4px 0 10px;
  border-radius: 2px;
  background: repeating-linear-gradient(
    180deg,
    var(--pane-indicator-grip, #c9c9d0) 0 3px,
    transparent 3px 7px
  );
  opacity: 0;
  transition: opacity var(--pane-motion-fast, 0.15s ease);
}
.pane-indicator:hover .pane-indicator__grip {
  opacity: 0.7;
}

/* Column axis: the strip is a horizontal bar, so content runs left to right. */
.pane-indicator--column {
  flex-direction: row;
  padding: 0 0 0 10px;
}
.pane-indicator--column .pane-indicator__label {
  writing-mode: horizontal-tb;
}
.pane-indicator--column .pane-indicator__grip {
  width: auto;
  height: 3px;
  margin: 0 10px 0 4px;
  background: repeating-linear-gradient(
    90deg,
    var(--pane-indicator-grip, #c9c9d0) 0 3px,
    transparent 3px 7px
  );
}
.pane-indicator--column.pane-indicator--peek {
  padding: 0;
}
.pane-indicator--column.pane-indicator--peek::after {
  background: linear-gradient(
    90deg,
    transparent 8%,
    color-mix(in srgb, var(--pane-accent, #3b82f6) 30%, transparent) 50%,
    transparent 92%
  );
}

/* Peek: no chrome at all, just an accent-washed hot edge. */
.pane-indicator--peek {
  padding: 0;
}
.pane-indicator--peek::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    180deg,
    transparent 8%,
    color-mix(in srgb, var(--pane-accent, #3b82f6) 30%, transparent) 50%,
    transparent 92%
  );
  opacity: 0.55;
  transition: opacity var(--pane-motion-fast, 0.15s ease);
}
.pane-indicator--peek:hover::after,
.pane-indicator--peek.pane-indicator--on::after {
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .pane-indicator,
  .pane-indicator__grip,
  .pane-indicator--peek::after {
    transition: none !important;
  }
}
</style>
