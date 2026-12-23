<script setup lang="ts">
/**
 * A module treemap in Vue: the shared SVG (`treemapSvg`, the same drawing a static page
 * can embed) with this theme's colours, a legend, and a click on a nested package or repo
 * selecting it. Hover titles carry each cell's path and counts.
 */
import { computed } from 'vue'
import type { ModuleCell } from '@osdlc/system-model-views'
import { blockNouns, blocksIn } from '../composables/useEntityLoad.ts'
import { treemapLegend, treemapSvg, treemapVars } from '../render/treemap-svg.ts'

const props = withDefaults(
  defineProps<{ root: ModuleCell; width?: number; height?: number; theme?: 'light' | 'dark' }>(),
  { width: 320, height: 240, theme: 'light' },
)
const emit = defineEmits<{ select: [id: string] }>()

const svg = computed(() => treemapSvg(props.root, { width: props.width, height: props.height }))
const vars = computed(() => treemapVars(props.theme))
const legend = computed(() => treemapLegend(props.root))
const blockNoun = computed(() => blockNouns(blocksIn(props.root)).one)

function click(e: MouseEvent) {
  const cell = (e.target as Element | null)?.closest('[data-id]')
  // A host can have `data-id` on an element around the treemap (vue-flow's nodes do).
  if (!cell || !(e.currentTarget as Element).contains(cell)) return
  const id = cell.getAttribute('data-id')
  if (id) emit('select', id)
}
</script>

<template>
  <figure class="sm-treemap" data-testid="system-model-treemap" :style="vars">
    <!-- eslint-disable-next-line vue/no-v-html -- built from model data, every string escaped -->
    <div v-html="svg" @click="click" />
    <figcaption>
      <span v-for="l in legend.languages" :key="l.language">
        <i :style="{ background: l.color }" />
        {{ l.language }}
      </span>
      <span v-if="legend.packages">
        <i class="hatch" />
        nested {{ blockNoun }}
      </span>
      <span class="sm-muted">area: logic lines</span>
    </figcaption>
  </figure>
</template>

<style>
.sm-treemap {
  margin: 8px 0 0;
}
.sm-treemap svg {
  display: block;
  max-width: 100%;
  height: auto;
}
.sm-treemap figcaption {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin-top: 4px;
  font-size: 11px;
}
.sm-treemap figcaption i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 4px;
}
.sm-treemap figcaption i.hatch {
  background: repeating-linear-gradient(45deg, var(--tm-n) 0 2px, var(--tm-bg) 2px 3px);
}
</style>
