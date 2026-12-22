<script setup lang="ts">
// `DsDataGridViewSwitch` — Table or Source for a table file (CSV, TSV): the
// grid, or the file's raw text. A two-option radiogroup with one tab stop:
// the arrow keys move the pick, Home picks the first view and End the last,
// and keys with Ctrl, Alt or Meta pass through. The views and labels are
// `DGRID_FILE_VIEWS`, which Polish's note-pane switch also lists for a table.
//
// The host draws the view the model names; this only picks. `controls`
// names the element each view shows, for `aria-controls`.
// Consumes: `--ds-*` tokens.
import { DGRID_FILE_VIEWS, type DsGridFileView } from '../utils/dataGrid'

withDefaults(
  defineProps<{
    label?: string
    /** The id of the element each view shows. */
    controls?: Partial<Record<DsGridFileView, string>>
  }>(),
  { label: 'View', controls: undefined },
)

const view = defineModel<DsGridFileView>({ default: 'table' })

function onKeydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.altKey || event.metaKey) return
  const ids = DGRID_FILE_VIEWS.map((v) => v.id)
  const at = ids.indexOf(view.value)
  const last = ids.length - 1
  const to: Record<string, number> = {
    ArrowLeft: at === 0 ? last : at - 1,
    ArrowUp: at === 0 ? last : at - 1,
    ArrowRight: at === last ? 0 : at + 1,
    ArrowDown: at === last ? 0 : at + 1,
    Home: 0,
    End: last,
  }
  const next = to[event.key]
  if (next === undefined) return
  event.preventDefault()
  view.value = ids[next]!
  const group = event.currentTarget as HTMLElement
  void Promise.resolve().then(() =>
    group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(),
  )
}
</script>

<template>
  <div class="dgvs" role="radiogroup" :aria-label="label" @keydown="onKeydown">
    <button
      v-for="v in DGRID_FILE_VIEWS"
      :key="v.id"
      type="button"
      role="radio"
      class="dgvs__opt"
      :class="{ 'dgvs__opt--on': v.id === view }"
      :aria-checked="v.id === view"
      :aria-controls="controls?.[v.id]"
      :tabindex="v.id === view ? 0 : -1"
      :data-mode="v.id"
      @click="view = v.id"
    >
      {{ v.label }}
    </button>
  </div>
</template>

<style scoped>
.dgvs {
  display: inline-flex;
  padding: 1px;
  border: 1px solid var(--ds-border-subtle);
  border-radius: var(--ds-radius-md);
  background: var(--ds-bg-chip);
}
.dgvs__opt {
  padding: 1px 10px;
  border: 0;
  border-radius: calc(var(--ds-radius-md) - 2px);
  background: none;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}
.dgvs__opt--on {
  background: var(--ds-bg-surface);
  box-shadow: 0 0 0 1px var(--ds-border);
  color: var(--ds-text-primary);
  font-weight: 500;
}
.dgvs__opt:focus-visible {
  outline: var(--ds-focus-ring-width, 2px) solid var(--ds-focus-ring-color, var(--ds-accent));
  outline-offset: 1px;
}
</style>
