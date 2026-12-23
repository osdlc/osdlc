<script setup lang="ts">
// @experimental
/**
 * The frame's binding of `@osdlc/node-tree-vue`'s pane: the package component
 * with the frame's icon system (`UIcon`) plugged into its `iconComponent`
 * seam. Props, emits, slots, `rowBox` and `focusNode` pass straight through — `v-bind="$attrs"`
 * carries the pane's real props, which vue-tsc cannot see, so the component
 * is widened or it would demand `rows` on the shim itself.
 */
import { ref, type Component } from 'vue'
import { UIcon } from '#components'
import { NodeTreePane } from '@osdlc/node-tree-vue'
import '@osdlc/node-tree-vue/style.css'

const PackageNodeTreePane = NodeTreePane as unknown as Component

defineOptions({ inheritAttrs: false })

type RowBox = { top: number; height: number } | null
const pane = ref<{
  rowBox(scopeId: string, address: string): RowBox
  focusNode(scopeId: string, address: string): boolean
} | null>(null)
/** The pane's `rowBox` and `focusNode`, passed through. */
defineExpose({
  rowBox: (scopeId: string, address: string): RowBox =>
    pane.value?.rowBox(scopeId, address) ?? null,
  focusNode: (scopeId: string, address: string): boolean =>
    pane.value?.focusNode(scopeId, address) ?? false,
})
</script>

<template>
  <PackageNodeTreePane ref="pane" v-bind="$attrs" :icon-component="UIcon">
    <template v-for="(_, name) in $slots" :key="name" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps ?? {}" />
    </template>
  </PackageNodeTreePane>
</template>
