<script setup lang="ts">
// @experimental
// `MdTableMenu` — the row/column/alignment strip anchored to the table
// enclosing the cursor (`anchors.table`). Like `MdBubbleMenu` it is driven by
// the surface's one command window (`commands`/`states`/`run` from
// `useMarkdownCommands`), never a raw `EditorView`: every action is
// `run(id)` with the `table.*` ids of `MD_TABLE_MENU_GROUPS`.
//
// The strip renders while the table anchor is set (`mdTableMenuVisible`) and
// has a screen rect, and `mdTableLiveGroups` leaves at least one button; see
// that function in ../utils/mdTableCommands.ts for omitted plugins and
// read-only editors.
//
// Like the bubble menu, the strip never takes focus: `tabindex="-1"` buttons
// and `mousedown.prevent` on the root keep the editor's cursor where the
// table edit is about to happen.
import DsIconButton from '@osdlc/ui/app/components/DsIconButton.vue'
import { useAnchoredPosition } from '@osdlc/ui/app/composables/useAnchoredPosition'
import { surfaceClasses } from '@osdlc/ui/app/utils/dsSemantics'
import type { CommandState, EditorAnchors, EditorCommand } from '@osdlc/markdown-editor'
import { computed, ref } from 'vue'
import { mdTableMenuVisible } from '../utils/mdOverlays'
import { mdTableLiveGroups, type MdTableButton } from '../utils/mdTableCommands'

const props = defineProps<{
  /** The surface's `useMarkdownAnchors` window. `null` (or no table) hides. */
  anchors: EditorAnchors | null
  /** The surface's command window (`useMarkdownCommands`). */
  commands: readonly EditorCommand[]
  states: Record<string, CommandState>
  run: (id: string) => boolean
}>()

const liveGroups = computed<MdTableButton[][]>(() =>
  mdTableMenuVisible(props.anchors) ? mdTableLiveGroups(props.commands) : [],
)

const visible = computed(
  () =>
    mdTableMenuVisible(props.anchors) &&
    props.anchors?.rects.table != null &&
    liveGroups.value.length > 0,
)

const strip = ref<HTMLElement | null>(null)
// Above the table when it fits — below would cover the rows being edited.
const { position } = useAnchoredPosition({
  el: strip,
  anchor: () => props.anchors?.rects.table ?? null,
  open: () => visible.value,
  deps: () => liveGroups.value.flat().length,
  preferAbove: true,
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      ref="strip"
      role="toolbar"
      aria-label="Table actions"
      data-testid="md-table-menu"
      class="fixed z-50 flex items-center gap-1 p-0.5"
      :class="surfaceClasses('overlay')"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @mousedown.prevent
    >
      <template v-for="(group, gi) in liveGroups" :key="gi">
        <span v-if="gi > 0" class="h-4 w-px shrink-0 bg-(--ds-border)" aria-hidden="true" />
        <span class="flex items-center gap-0.5">
          <DsIconButton
            v-for="button in group"
            :key="button.id"
            tabindex="-1"
            :icon="button.icon"
            :ariaLabel="button.label"
            :title="button.label"
            intent="ghost"
            size="xs"
            :disabled="states[button.id]?.enabled === false"
            :data-command="button.id"
            @click="run(button.id)"
          />
        </span>
      </template>
    </div>
  </Teleport>
</template>
