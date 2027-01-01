<script setup lang="ts">
// @experimental
/**
 * What a detached frame's window shows: a slim title bar over the one
 * contributed view, with the way back to the main window.
 *
 * Presentational, like `ShellPanelRegion.vue`: the panel arrives as props and the
 * dock click leaves as an event, so a Storybook story mounts it as it is
 * (`stories/DetachedView.stories.ts`) and `pages/view/[contribution].vue` wires
 * it to the window. Styled through the `--pane-*` contract, so it follows
 * light and dark with the rest of the frame.
 */
defineProps<{
  /** The contribution being shown. */
  panel: { id: string; title: string; component: unknown }
  /** False until the carried state has been restored; the view mounts after. */
  ready: boolean
}>()

const emit = defineEmits<{ dock: [] }>()
</script>

<template>
  <section class="detached-view" data-detached-view :data-panel-id="panel.id">
    <header class="detached-view__bar">
      <span class="detached-view__title">{{ panel.title }}</span>
      <button type="button" class="detached-view__dock" data-view-dock @click="emit('dock')">
        Move Back to Main Window
      </button>
    </header>
    <div class="detached-view__body">
      <component :is="panel.component as object" v-if="ready" />
    </div>
  </section>
</template>

<style scoped>
.detached-view {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px)
    env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
  background: var(--pane-surface, #fff);
  color: var(--pane-fg, #111827);
}

.detached-view__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  min-height: 30px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--pane-border, #e5e7eb);
  font-size: 12px;
}

.detached-view__title {
  font-weight: 600;
}

.detached-view__dock {
  border: 0;
  border-radius: 4px;
  padding: 3px 8px;
  background: transparent;
  color: var(--pane-header-fg, #6b7280);
  font: inherit;
  cursor: pointer;
}

.detached-view__dock:hover {
  background: var(--pane-menu-hover-bg, rgba(0, 0, 0, 0.06));
  color: var(--pane-fg, #111827);
}

.detached-view__dock:focus-visible {
  outline: 2px solid var(--pane-accent, #3b82f6);
  outline-offset: -2px;
}

.detached-view__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
</style>
