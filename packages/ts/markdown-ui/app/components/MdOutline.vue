<script setup lang="ts">
// @experimental
// `MdOutline` — the document's headings as a clickable outline, one button
// per heading, indented by depth.
//
// Entries arrive as a prop typed over `MdOutlineEntry`, a shape both the
// engine's line-based `OutlineEntry` (what `MdSurface`'s `outline` event
// carries in the edit modes) and the renderer's id-based read-mode outline
// assign to. A click emits `select` with the entry instead of scrolling the
// DOM itself — where the reader lands is the host's decision (e.g. via
// `scrollToHeading`), not this component's.
import type { MdOutlineEntry } from '../utils/mdOutlineTypes'

defineProps<{ entries: MdOutlineEntry[] }>()

const emit = defineEmits<{ select: [entry: MdOutlineEntry] }>()
</script>

<template>
  <div class="p-2" data-testid="md-outline">
    <DsEmptyState
      v-if="entries.length === 0"
      icon="i-lucide-list-tree"
      title="No headings"
      description="This document has no headings to outline."
      data-testid="md-outline-empty"
    />
    <nav v-else class="flex flex-col">
      <button
        v-for="(entry, index) in entries"
        :key="entry.line ?? entry.id ?? index"
        type="button"
        class="truncate rounded-(--ds-radius-xs) px-2 py-1 text-left text-xs text-(--ds-text-secondary) hover:bg-(--ds-bg-hover) hover:text-(--ds-text-primary) pointer-coarse:min-h-11"
        :style="{ paddingLeft: `${6 + (entry.depth - 1) * 12}px` }"
        :data-line="entry.line"
        :data-id="entry.id"
        data-testid="md-outline-entry"
        @click="emit('select', entry)"
      >
        {{ entry.text }}
      </button>
    </nav>
  </div>
</template>
