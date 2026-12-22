<script setup lang="ts">
/**
 * A row marker for the pane's `row-meta` slot: a filled dot for a row's own
 * marker, and a ring plus a count for a folder's roll-up (`count` set).
 * Colours are the `--ds-status-*` tokens (`neutral` is `--ds-text-dim`), with
 * fallbacks so it renders outside a themed shell. The host maps its own marker
 * kinds to a tone.
 */
const props = defineProps<{
  tone: 'success' | 'warning' | 'error' | 'info' | 'neutral'
  /** A folder's roll-up: how many marked rows are under it. */
  count?: number
  /** Spoken and shown on hover, e.g. "modified" or "3 changed". */
  label?: string
}>()
</script>

<template>
  <span
    class="node-tree-marker"
    :class="[
      `node-tree-marker--${props.tone}`,
      { 'node-tree-marker--rollup': count !== undefined },
    ]"
    :data-node-marker="tone"
    :data-node-marker-count="count"
    :title="label"
    :aria-label="label"
    role="img"
  >
    <span class="node-tree-marker__dot" aria-hidden="true" />
    <span v-if="count !== undefined" class="node-tree-marker__count" aria-hidden="true">
      {{ count }}
    </span>
  </span>
</template>

<style scoped>
.node-tree-marker {
  --node-tree-marker-color: var(--ds-text-dim, #9aa2ad);
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
  color: var(--node-tree-marker-color);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.node-tree-marker--success {
  --node-tree-marker-color: var(--ds-status-success, #188a46);
}
.node-tree-marker--warning {
  --node-tree-marker-color: var(--ds-status-warning, #b7791f);
}
.node-tree-marker--error {
  --node-tree-marker-color: var(--ds-status-error, #d14343);
}
.node-tree-marker--info {
  --node-tree-marker-color: var(--ds-status-info, #3b82f6);
}

.node-tree-marker__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--node-tree-marker-color);
}
/* A roll-up is about the rows below, not this one: a ring, not a dot. */
.node-tree-marker--rollup .node-tree-marker__dot {
  box-sizing: border-box;
  border: 1.5px solid var(--node-tree-marker-color);
  background: transparent;
}
</style>
