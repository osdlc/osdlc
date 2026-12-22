<script lang="ts">
import type { InjectionKey, Ref } from 'vue'

/** Whether the enclosing `DsRowList` is `divided`; `DsListRow` reads it. */
export const DS_ROW_LIST_DIVIDED: InjectionKey<Readonly<Ref<boolean>>> = Symbol('DsRowList.divided')
</script>

<script setup lang="ts">
// @experimental
// `DsRowList` — the container for a vertical stack of `DsListRow`s. It owns
// only spacing/list semantics; the one thing it tells its rows is
// `divided`, through `DS_ROW_LIST_DIVIDED`. Do NOT use for tabular data
// (`DsTable`) or for wrapping arbitrary non-row content — it renders a
// semantic `<ul>`.
// Attributes (e.g. `aria-label`) fall through onto the root `<ul>`.
// Consumes: the literal compact-density gap scale (§1.4), and
// `--ds-border-subtle` for the rule of a divided list.
import { provide, toRef } from 'vue'

const props = withDefaults(
  defineProps<{
    /**
     * Flush rows with a rule between them and no gap, for a list that fills a
     * panel's body. Its `DsListRow`s drop their own border.
     */
    divided?: boolean
  }>(),
  { divided: false },
)

provide(DS_ROW_LIST_DIVIDED, toRef(props, 'divided'))
</script>

<template>
  <ul
    class="m-0 flex list-none flex-col p-0"
    :class="divided ? 'divide-y divide-(--ds-border-subtle)' : 'gap-1.5'"
  >
    <slot />
  </ul>
</template>
