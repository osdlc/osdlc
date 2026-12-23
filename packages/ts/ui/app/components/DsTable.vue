<script setup lang="ts">
// @experimental
// `DsTable` — thin conventions wrapper over Nuxt UI's `UTable`: compact
// row density and optional token-driven striping. It does not reshape the
// tanstack column/row API — `columns`/`data` and the rest of `UTable`'s
// props pass straight through via `$attrs`. Use for genuinely tabular,
// multi-column data. Do NOT use for a scannable single-column list — reach
// for `DsRowList` + `DsListRow` instead, which is denser and cheaper.
// Consumes: `--ds-*` tokens for row/cell chrome; no raw palette utilities.
import { computed } from 'vue'

// `UTable` is generic over its row-data shape; this wrapper types `data`
// and `columns` as `any[]` rather than importing tanstack's `ColumnDef`
// machinery (not part of dsSemantics' contract and not re-exported from the
// `@nuxt/ui` package entrypoint — only reachable through Nuxt's build-time
// `#components` types). Callers get full column/row typing from `UTable`
// itself when they need it; `DsTable` only adds density/striping conventions.
const props = withDefaults(
  defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data?: any[]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns?: any[]
    /**
     * Even rows take the `--ds-bg-hover` wash, half of it in dark: under the full dark wash a
     * `DsBadge`'s own wash leaves its ink below 4.5:1.
     */
    striped?: boolean
    caption?: string
  }>(),
  // `columns` stays undefined when left out: `UTable` then makes one column per key of the first row.
  { data: () => [], columns: undefined, striped: false, caption: undefined },
)

// Compact-density + token-routed chrome. A caller `ui` passed through
// `$attrs` replaces this object rather than merging with it.
const ui = computed(() => ({
  base: 'text-sm',
  thead: 'bg-(--ds-bg-surface)',
  th: 'h-(--ds-control-h-sm) px-3 text-xs font-medium text-(--ds-text-secondary)',
  td: 'px-3 py-1.5 text-(--ds-text-primary)',
  tr: [
    'border-b border-(--ds-border-subtle)',
    props.striped ? 'even:bg-(--ds-bg-hover) dark:even:bg-(--ds-bg-hover)/50' : '',
  ]
    .filter(Boolean)
    .join(' '),
}))
</script>

<template>
  <UTable :data="data" :columns="columns" :caption="caption" size="sm" :ui="ui" v-bind="$attrs">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps" :key="slotName">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
  </UTable>
</template>
