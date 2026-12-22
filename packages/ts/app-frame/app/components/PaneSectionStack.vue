<script setup lang="ts">
// @experimental
// Layout-side of the pane SECTION registry, and the stacking analogue of
// <PaneOutlet>: it renders every section registered for `region`, in order,
// each with its own heading and its own collapse. Each registered function is
// rendered as a functional component (`<component :is>`), so a section
// re-renders on its own whenever the state its registrant closed over changes
// — no store, no prop threading.
//
// # A lone section is the pane
//
// With one section registered there is no stack to read, and the pane's own
// header already names it (`layouts/default.vue` titles the pane from the lone
// section) and its own chevron already folds it. So a lone section renders
// bare and always expanded, and a region that gains a second section is where
// per-section headings and per-section collapse appear. That keeps a host
// which stacks nothing looking exactly as it did before it registered through
// this registry at all.
//
// # Height
//
// Expanded sections share the pane's height evenly and scroll inside
// themselves; a collapsed one is its heading and nothing more. The heading
// stays put while its body scrolls, so a reader who has scrolled deep into one
// tree can still see what the section below is.
import { computed } from 'vue'
import type { PaneRegion } from '../composables/usePaneRegistry'
import {
  isSectionCollapsed,
  sectionsOf,
  toggleSectionCollapsed,
  usePaneSections,
} from '../composables/usePaneSections'

const props = defineProps<{ region: PaneRegion }>()
const { sections, collapse } = usePaneSections()

/** Tracks the reactive registry: re-evaluates as sections register and clear. */
const entries = computed(() => sectionsOf(sections, props.region))

/** Headings and per-section collapse appear only once there is a stack. */
const stacked = computed(() => entries.value.length > 1)

function expanded(id: string): boolean {
  return !stacked.value || !isSectionCollapsed(collapse, props.region, id)
}

function toggle(id: string): void {
  toggleSectionCollapsed(collapse, props.region, id)
}
</script>

<template>
  <div class="pane-sections" :data-pane-sections="props.region">
    <section
      v-for="entry in entries"
      :key="entry.id"
      class="pane-sections__section"
      :class="{ 'pane-sections__section--expanded': expanded(entry.id) }"
      :data-pane-section="entry.id"
    >
      <h2 v-if="stacked" class="pane-sections__heading">
        <button
          type="button"
          class="pane-sections__head"
          :aria-expanded="expanded(entry.id)"
          :aria-controls="`pane-section-body-${props.region}-${entry.id}`"
          :data-pane-section-toggle="entry.id"
          @click="toggle(entry.id)"
        >
          <UIcon
            :name="expanded(entry.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            class="size-3.5 shrink-0"
          />
          <UIcon v-if="entry.icon" :name="entry.icon" class="size-3.5 shrink-0" />
          <span class="pane-sections__label">{{ entry.title }}</span>
        </button>
      </h2>

      <div
        v-if="expanded(entry.id)"
        :id="`pane-section-body-${props.region}-${entry.id}`"
        class="pane-sections__body"
        :data-pane-section-body="entry.id"
      >
        <component :is="entry.render" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.pane-sections {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

.pane-sections__section {
  display: flex;
  min-height: 0;
  /* Collapsed: the heading's own height. Expanded: an even share (below). */
  flex: 0 0 auto;
  flex-direction: column;
  border-bottom: 1px solid var(--ds-border-subtle);
}

.pane-sections__section--expanded {
  flex: 1 1 0;
}

.pane-sections__section:last-child {
  border-bottom: 0;
}

.pane-sections__heading {
  margin: 0;
  flex: 0 0 auto;
  font-size: inherit;
  font-weight: inherit;
}

.pane-sections__head {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--ds-border-subtle);
  background: var(--ds-bg-surface);
  color: var(--ds-text-secondary);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  cursor: pointer;
}

.pane-sections__head:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

.pane-sections__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-sections__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

:focus-visible {
  outline: var(--ds-focus-ring-width) solid var(--ds-focus-ring-color);
  outline-offset: -2px;
}
</style>
