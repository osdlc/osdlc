<script setup lang="ts">
// @experimental
// `DsDataGridFile` — a table file (CSV, TSV) read into a `DsDataGrid`, read-only
// unless `editable`. The toolbar shows what the reader decided (delimiter,
// header) and how many read problems it hit; the problems are listed under
// the grid by line. The host reads the file and builds the source
// (`dsGridFromDelimited`).
//
// Presentational: with `editable` it forwards the grid's `edit` and
// `editHeader` and never writes. An edit opens with the field as the file
// writes it (`dsGridRawField`, from the source's `raw`), and header labels
// are editable when the file has a header row. Sort and widths are kept for
// the session only, and survive a new `source` for the same file, since the
// grid is not remounted.
// Consumes: `--ds-*` tokens, DsDataGrid.
import { computed, ref } from 'vue'
import DsDataGrid from './DsDataGrid.vue'
import type { DsGridEdit, DsGridHeaderEdit } from './DsDataGrid.vue'
import type { DsGridColumn, DsGridLink, DsGridRow, DsGridSort } from '../utils/dataGrid'
import { dsGridRawField, dsGridRawHeader, type DsGridSource } from '../utils/dataGridSources'

const props = withDefaults(
  defineProps<{
    source: DsGridSource
    /** Accessible name of the grid, usually the file name. */
    label?: string
    rowNumbers?: boolean
    /** The most problems listed; the rest are counted. */
    issueLimit?: number
    /** Cells, and header labels when the file has a header, can be edited. Off by default. */
    editable?: boolean
  }>(),
  { label: 'Table', rowNumbers: true, issueLimit: 200, editable: false },
)

const emit = defineEmits<{
  openLink: [link: DsGridLink, rowKey: string]
  edit: [edit: DsGridEdit]
  editHeader: [edit: DsGridHeaderEdit]
}>()

defineSlots<{
  /** The host's own controls, at the toolbar's end. */
  actions?: () => unknown
}>()

const editText = (row: DsGridRow, column: DsGridColumn) =>
  dsGridRawField(props.source, row.key, column.id)
const headerText = (column: DsGridColumn) => dsGridRawHeader(props.source, column.id)
const editableHeader = computed(() => props.editable && !!props.source.raw?.header)

const sort = ref<DsGridSort | null>(null)
const widths = ref<Record<string, number>>({})
const showIssues = ref(true)

const meta = computed(() => Object.entries(props.source.meta))
const listed = computed(() => props.source.issues.slice(0, props.issueLimit))
const unlisted = computed(() => props.source.issues.length - listed.value.length)
const problems = computed(() => {
  const n = props.source.issues.length
  return `${n.toLocaleString('en-US')} read ${n === 1 ? 'problem' : 'problems'}`
})
</script>

<template>
  <div class="dgf" data-testid="data-grid-file">
    <DsDataGrid
      v-model:sort="sort"
      v-model:widths="widths"
      class="dgf__grid"
      :columns="source.columns"
      :rows="source.rows"
      :row-numbers="rowNumbers"
      :label="label"
      :editable="editable"
      :edit-text="editText"
      :editable-header="editableHeader"
      :header-text="headerText"
      empty-title="No rows"
      @open-link="(link, key) => emit('openLink', link, key)"
      @edit="emit('edit', $event)"
      @edit-header="emit('editHeader', $event)"
    >
      <template #toolbar>
        <span v-for="[k, v] in meta" :key="k" class="dgf__chip">
          <span class="dgf__chip-key">{{ k }}</span>
          {{ v }}
        </span>
        <button
          v-if="source.issues.length"
          type="button"
          class="dgf__problems"
          :aria-expanded="showIssues"
          data-testid="data-grid-file-problems"
          @click="showIssues = !showIssues"
        >
          <UIcon name="i-lucide-triangle-alert" class="size-3.5" />
          {{ problems }}
        </button>
        <span v-if="$slots.actions" class="dgf__actions"><slot name="actions" /></span>
      </template>
    </DsDataGrid>
    <ul
      v-if="source.issues.length && showIssues"
      class="dgf__issues"
      aria-label="Read problems"
      data-testid="data-grid-file-issues"
    >
      <li v-for="(issue, i) in listed" :key="i" class="dgf__issue">
        <span class="dgf__line">line {{ issue.line }}</span>
        · {{ issue.message }}
      </li>
      <li v-if="unlisted > 0" class="dgf__issue">
        and {{ unlisted.toLocaleString('en-US') }} more
      </li>
    </ul>
  </div>
</template>

<style scoped>
.dgf {
  display: flex;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
}
.dgf__grid {
  min-height: 0;
  flex: 1 1 auto;
}
.dgf__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-bg-chip);
  color: var(--ds-text-secondary);
  font-size: 11px;
  line-height: 20px;
}
.dgf__chip-key {
  color: var(--ds-text-muted);
}
.dgf__problems {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  border: 0;
  background: none;
  color: var(--ds-status-warning-ink);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dgf__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.dgf__problems + .dgf__actions {
  margin-left: 8px;
}
.dgf__issues {
  flex: 0 0 auto;
  max-height: 160px;
  margin: 0;
  padding: 6px 12px;
  overflow-y: auto;
  list-style: none;
  border: 1px solid var(--ds-status-warning-edge);
  border-radius: var(--ds-radius-md);
  background: var(--ds-status-warning-wash);
  color: var(--ds-text-secondary);
  font-size: 12px;
}
.dgf__issue {
  padding: 2px 0;
}
.dgf__line {
  font-family: var(--ds-font-mono);
  color: var(--ds-text-muted);
}
</style>
