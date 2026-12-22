<script setup lang="ts">
// @experimental
// `MdBubbleMenu` — the floating format strip over a non-empty selection:
// bold / italic / insert-link, driven by the surface's one command window
// (`useMarkdownCommands`), positioned off the anchors' selection rect.
//
// A CodeMirror selection has no anchor ELEMENT, so this is `Teleport` +
// `useAnchoredPosition` over `position: fixed`, not a `UPopover`.
//
// Visibility: `mdBubbleVisible` (live mode + non-empty selection outside
// code — the source-mode rule is documented there) AND a measurable
// selection rect AND at least one of the three ids live in the catalogue —
// a host that omits the owning plugin never gets a dead button.
//
// The strip must NEVER take focus — a bubble menu that steals the selection
// it floats over destroys the thing it operates on. Mechanism: every button
// carries `tabindex="-1"` (out of the tab order) and the strip swallows
// `mousedown` with `.prevent` (the browser moves focus on mousedown; click
// still fires, the command runs against the intact selection).
import DsIconButton from '@osdlc/ui/app/components/DsIconButton.vue'
import { useAnchoredPosition } from '@osdlc/ui/app/composables/useAnchoredPosition'
import { surfaceClasses } from '@osdlc/ui/app/utils/dsSemantics'
import type { CommandState, EditorAnchors, EditorCommand } from '@osdlc/markdown-editor'
import { computed, ref } from 'vue'
import { mdChordHint } from '../utils/mdChords'
import { mdBubbleVisible } from '../utils/mdOverlays'
import type { MdMode } from '../utils/mdTypes'

const props = defineProps<{
  /** The surface's `useMarkdownAnchors` window. `null` hides. */
  anchors: EditorAnchors | null
  /** Current surface mode; the strip renders in `live` only (see header). */
  mode: MdMode
  /** The surface's command window (`useMarkdownCommands`). */
  commands: readonly EditorCommand[]
  states: Record<string, CommandState>
  run: (id: string) => boolean
}>()

/** The strip's roster, in order; each renders only while its id is in the catalogue. */
const BUBBLE_IDS = ['format.bold', 'format.italic', 'link.insert'] as const

const buttons = computed<EditorCommand[]>(() => {
  const byId = new Map(props.commands.map((command) => [command.id, command]))
  return BUBBLE_IDS.flatMap((id) => {
    const command = byId.get(id)
    return command ? [command] : []
  })
})

const visible = computed(
  () =>
    mdBubbleVisible(props.anchors, props.mode) &&
    props.anchors?.rects.selection != null &&
    buttons.value.length > 0,
)

const strip = ref<HTMLElement | null>(null)
// Above the selection when it fits — a strip below would sit where the next
// line of the selection is being extended to.
const { position } = useAnchoredPosition({
  el: strip,
  anchor: () => props.anchors?.rects.selection ?? null,
  open: () => visible.value,
  deps: () => buttons.value.length,
  preferAbove: true,
})

const { os } = useDsOs()
function title(command: EditorCommand): string {
  const hint = mdChordHint(command.keybinding, os.value)
  return hint ? `${command.label} (${hint})` : command.label
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      ref="strip"
      role="toolbar"
      aria-label="Format selection"
      data-testid="md-bubble-menu"
      class="fixed z-50 flex items-center gap-0.5 p-0.5"
      :class="surfaceClasses('overlay')"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @mousedown.prevent
    >
      <DsIconButton
        v-for="command in buttons"
        :key="command.id"
        tabindex="-1"
        :icon="command.icon ?? 'i-lucide-command'"
        :ariaLabel="command.label"
        :title="title(command)"
        :aria-pressed="states[command.id]?.active === true"
        intent="ghost"
        size="xs"
        :disabled="states[command.id]?.enabled === false"
        :data-command="command.id"
        @click="run(command.id)"
      />
    </div>
  </Teleport>
</template>
