<script setup lang="ts">
// @experimental
/**
 * The content of a panel region (bottom, left or right): a tab row over the contributed
 * panels. Presentational on purpose — it takes the panels and the selection as
 * props and reports clicks as events — so it needs no Nuxt runtime and a
 * Storybook story can mount it as it is (`stories/ShellPanelRegion.stories.ts`).
 * The layout wires it to `usePanelRegion`. The tab row is the pane's only header
 * (the pane is `header: false`), so it carries the collapse and maximize buttons.
 *
 * Every panel stays mounted and only the active one is shown, so a panel keeps
 * its state while another tab is up. Each body carries `data-panel-id`, which
 * `plugins/context-keys.client.ts` turns into the `panelFocus.<id>` context key
 * while focus is inside it. Each body is provider code, so it sits in a
 * `ShellSlotBoundary`: a panel that throws costs its own body, not the region.
 *
 * Styled through the `--pane-*` contract the surrounding group already themes
 * with, so it follows light and dark with the pane it sits in.
 */
import { computed } from 'vue'
import type { PanelContribution } from '../composables/useContributions'
import type { PanelLocation } from '../composables/usePanelLocations'
import { panelRegionGeometry, panelTabId as tabId } from '../composables/usePanelRegion'
import ShellSlotBoundary from './ShellSlotBoundary.vue'

const props = defineProps<{
  panels: readonly PanelContribution[]
  activeId?: string
  maximized?: boolean
  /** Which region this is; sets the label and the direction the buttons point. Defaults to `bottom`. */
  location?: PanelLocation
}>()

const emit = defineEmits<{
  select: [id: string]
  maximize: []
  /** Right-click on a tab, for the tab's context menu. */
  tabmenu: [id: string, event: MouseEvent]
  collapse: []
}>()

const where = computed<PanelLocation>(() => props.location ?? 'bottom')
const regionLabel = computed(() => panelRegionGeometry(where.value).label)

function bodyId(id: string): string {
  return `panel-body-${id}`
}

/** Left/Right (Home/End) move between tabs, selecting as they go. */
function onTabKey(event: KeyboardEvent, index: number): void {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
  const count = props.panels.length
  const target =
    event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : step ? index + step : undefined
  if (target === undefined || count === 0) return
  event.preventDefault()
  const next = props.panels[(target + count) % count]!
  emit('select', next.id)
  document.getElementById(tabId(next.id))?.focus()
}
</script>

<template>
  <section
    class="panel-region"
    :class="`panel-region--${where}`"
    :aria-label="regionLabel"
    :data-panel-region="where"
  >
    <header class="panel-region__bar">
      <div class="panel-region__tabs" role="tablist" aria-label="Panels">
        <button
          v-for="(panel, index) in panels"
          :id="tabId(panel.id)"
          :key="panel.id"
          type="button"
          role="tab"
          class="panel-region__tab touch-menu"
          :class="{ 'panel-region__tab--active': panel.id === activeId }"
          :aria-selected="panel.id === activeId"
          :aria-controls="bodyId(panel.id)"
          :tabindex="panel.id === activeId ? 0 : -1"
          @click="emit('select', panel.id)"
          @contextmenu.prevent="emit('tabmenu', panel.id, $event)"
          @keydown="onTabKey($event, index)"
        >
          <slot name="icon" :panel="panel" />
          <span>{{ panel.title }}</span>
        </button>
      </div>
      <div class="panel-region__actions">
        <button
          type="button"
          class="panel-region__action"
          aria-label="Collapse panel"
          title="Collapse panel"
          @click="emit('collapse')"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
        <button
          type="button"
          class="panel-region__action"
          :aria-label="maximized ? 'Restore panel size' : 'Maximize panel'"
          :title="maximized ? 'Restore panel size' : 'Maximize panel'"
          @click="emit('maximize')"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              v-if="!maximized"
              d="M4 10l4-4 4 4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <path
              v-else
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <div class="panel-region__bodies">
      <div
        v-for="panel in panels"
        v-show="panel.id === activeId"
        :id="bodyId(panel.id)"
        :key="panel.id"
        class="panel-region__body"
        role="tabpanel"
        :aria-labelledby="tabId(panel.id)"
        :data-panel-id="panel.id"
      >
        <!-- `reset-key` is the component itself: a contribution re-registered
             under the same id with a new component gets a fresh verdict. -->
        <ShellSlotBoundary
          :label="panel.title"
          :reset-key="panel.component"
          source="shell-panel-region"
        >
          <component :is="panel.component as object" />
        </ShellSlotBoundary>
      </div>
    </div>
  </section>
</template>

<style scoped>
.panel-region {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--pane-surface, #fff);
  color: var(--pane-fg, #111827);
}

.panel-region__bar {
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  flex-shrink: 0;
  min-height: 30px;
  padding: 0 4px;
  border-bottom: 1px solid var(--pane-border, #e5e7eb);
}

.panel-region__tabs {
  display: flex;
  min-width: 0;
  overflow-x: auto;
}

.panel-region__tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--pane-header-fg, #6b7280);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.panel-region__tab:hover {
  color: var(--pane-fg, #111827);
}

.panel-region__tab--active {
  border-bottom-color: var(--pane-accent, #3b82f6);
  color: var(--pane-fg, #111827);
}

.panel-region__actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.panel-region__action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--pane-header-fg, #6b7280);
  cursor: pointer;
}

@media (pointer: coarse) {
  .panel-region__bar {
    min-height: 44px;
  }
  .panel-region__action {
    width: 44px;
    height: 44px;
  }
}

.panel-region__action:hover {
  background: var(--pane-menu-hover-bg, rgba(0, 0, 0, 0.06));
  color: var(--pane-fg, #111827);
}

.panel-region__tab:focus-visible,
.panel-region__action:focus-visible {
  outline: 2px solid var(--pane-accent, #3b82f6);
  outline-offset: -2px;
}

/* The glyphs are drawn for the bottom region (collapse points down, maximize up);
   a side region turns them toward the edge they fold into and the stage they grow over. */
.panel-region--left .panel-region__action svg {
  transform: rotate(90deg);
}

.panel-region--right .panel-region__action svg {
  transform: rotate(-90deg);
}

.panel-region__bodies {
  position: relative;
  flex: 1;
  min-height: 0;
}

.panel-region__body {
  position: absolute;
  inset: 0;
  overflow: auto;
}
</style>
