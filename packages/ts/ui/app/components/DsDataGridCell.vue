<script setup lang="ts">
// @experimental
// `DsDataGridCell` — one read-only cell of `DsDataGrid`, drawn by column type.
// The grid owns focus, editing and layout; this only draws a value. Exported
// on its own so a host's `#cell` slot can fall back to it for the columns it
// does not customise.
// Consumes: `--ds-*` tokens.
import { computed } from 'vue'
import {
  dsGridFits,
  dsGridIsEmpty,
  dsGridText,
  type DsGridColumn,
  type DsGridLink,
  type DsGridValue,
} from '../utils/dataGrid'

// `grouping` defaults to undefined, not Vue's boolean false, so a cell used
// alone keeps dsGridText's own rule: group from 10,000.
const props = withDefaults(
  defineProps<{ column: DsGridColumn; value: DsGridValue; grouping?: boolean }>(),
  { grouping: undefined },
)
const emit = defineEmits<{ openLink: [link: DsGridLink] }>()

const empty = computed(() => dsGridIsEmpty(props.value))
const text = computed(() => dsGridText(props.value, props.column.type, props.grouping))
const list = computed(() => (Array.isArray(props.value) ? props.value : []))
const link = computed<DsGridLink | null>(() =>
  props.value && typeof props.value === 'object' && !Array.isArray(props.value)
    ? props.value
    : null,
)
/** A typed column holding text that is not of its type, e.g. "n/a" in a number column. */
const mistyped = computed(() => {
  const v = props.value
  if (empty.value) return false
  switch (props.column.type) {
    case 'number':
      return typeof v !== 'number'
    case 'checkbox':
      return typeof v !== 'boolean'
    case 'date':
      return typeof v === 'string' && !dsGridFits(v, 'date')
    case 'link':
      return typeof v === 'string'
    case 'list':
      return !Array.isArray(v)
    default:
      return false
  }
})
</script>

<template>
  <span v-if="empty" class="dgc dgc--empty" aria-label="empty" />
  <span v-else-if="mistyped" class="dgc dgc--mistyped" :title="`Not a ${column.type}: ${text}`">
    {{ text }}
  </span>
  <span v-else-if="column.type === 'checkbox'" class="dgc dgc--checkbox">
    <UIcon
      :name="value ? 'i-lucide-square-check' : 'i-lucide-square'"
      class="size-4"
      :class="value ? 'text-(--ds-accent)' : 'text-(--ds-text-muted)'"
    />
    <span class="sr-only">{{ value ? 'yes' : 'no' }}</span>
  </span>
  <span v-else-if="column.type === 'list'" class="dgc dgc--list" :title="text">
    <span v-for="(item, i) in list" :key="i" class="dgc__chip">{{ item }}</span>
  </span>
  <button
    v-else-if="link"
    type="button"
    class="dgc dgc--link"
    :title="link.target ?? link.label"
    tabindex="-1"
    @click.stop="emit('openLink', link)"
  >
    {{ link.label }}
  </button>
  <span v-else class="dgc" :class="`dgc--${column.type}`" :title="text">{{ text }}</span>
</template>

<style scoped>
.dgc {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: var(--ds-grid-white-space, nowrap);
}
.dgc--number,
.dgc--date {
  font-variant-numeric: tabular-nums;
}
.dgc {
  text-align: var(--ds-grid-align, start);
}
.dgc--mistyped {
  color: var(--ds-status-warning-ink);
  font-style: italic;
}
.dgc--checkbox {
  display: flex;
  justify-content: center;
}
.dgc--list {
  display: flex;
  gap: 4px;
}
.dgc__chip {
  flex: none;
  padding: 0 6px;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-bg-chip);
  color: var(--ds-text-secondary);
  font-size: 11px;
  line-height: 18px;
}
.dgc--link {
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ds-accent-text);
  text-align: start;
  text-decoration: underline;
  text-decoration-color: color-mix(in oklab, currentColor 35%, transparent);
  text-underline-offset: 2px;
  cursor: pointer;
}
</style>
