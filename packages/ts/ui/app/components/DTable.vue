<script setup lang="ts">
// `DTable` — thin conventions wrapper over Nuxt UI's `UTable`: compact
// row density and optional token-driven striping. It does not reshape the
// tanstack column/row API — `columns`/`data` and the rest of `UTable`'s
// props pass straight through via `$attrs`. Use for genuinely tabular,
// multi-column data. Do NOT use for a scannable single-column list — reach
// for `DRowList` + `DListRow` instead, which is denser and cheaper.
// Consumes: `--d-*` tokens for row/cell chrome; no raw palette utilities.
import { computed } from 'vue'

// `UTable` is generic over its row-data shape; this wrapper types `data`
// and `columns` as `any[]` rather than importing tanstack's `ColumnDef`
// machinery (not part of dSemantics' contract and not re-exported from the
// `@nuxt/ui` package entrypoint — only reachable through Nuxt's build-time
// `#components` types). Callers get full column/row typing from `UTable`
// itself when they need it; `DTable` only adds density/striping conventions.
const props = withDefaults(
  defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    data?: any[]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns?: any[]
    /**
     * Even rows take the `--d-bg-hover` wash, half of it in dark: under the full dark wash a
     * `DBadge`'s own wash leaves its ink below 4.5:1.
     */
    striped?: boolean
    caption?: string
  }>(),
  { data: () => [], columns: () => [], striped: false, caption: undefined },
)

// Compact-density + token-routed chrome. A caller `ui` passed through
// `$attrs` replaces this object rather than merging with it.
const ui = computed(() => ({
  base: 'text-sm',
  thead: 'bg-(--d-bg-surface)',
  th: 'h-(--d-control-h-sm) px-3 text-xs font-medium text-(--d-text-secondary)',
  td: 'px-3 py-1.5 text-(--d-text-primary)',
  tr: [
    'border-b border-(--d-border-subtle)',
    props.striped ? 'even:bg-(--d-bg-hover) dark:even:bg-(--d-bg-hover)/50' : '',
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
