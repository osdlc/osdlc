<script lang="ts">
import type { InjectionKey, Ref } from 'vue'

/** Whether the enclosing `DRowList` is `divided`; `DListRow` reads it. */
export const D_ROW_LIST_DIVIDED: InjectionKey<Readonly<Ref<boolean>>> = Symbol('DRowList.divided')
</script>

<script setup lang="ts">
// `DRowList` — the container for a vertical stack of `DListRow`s. It owns
// only spacing/list semantics; the one thing it tells its rows is
// `divided`, through `D_ROW_LIST_DIVIDED`. Do NOT use for tabular data
// (`DTable`) or for wrapping arbitrary non-row content — it renders a
// semantic `<ul>`.
// Attributes (e.g. `aria-label`) fall through onto the root `<ul>`.
// Consumes: the literal compact-density gap scale (§1.4), and
// `--d-border-subtle` for the rule of a divided list.
import { provide, toRef } from 'vue'

const props = withDefaults(
  defineProps<{
    /**
     * Flush rows with a rule between them and no gap, for a list that fills a
     * panel's body. Its `DListRow`s drop their own border.
     */
    divided?: boolean
  }>(),
  { divided: false },
)

provide(D_ROW_LIST_DIVIDED, toRef(props, 'divided'))
</script>

<template>
  <ul
    class="m-0 flex list-none flex-col p-0"
    :class="divided ? 'divide-y divide-(--d-border-subtle)' : 'gap-1.5'"
  >
    <slot />
  </ul>
</template>
