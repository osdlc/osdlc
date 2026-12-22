<script setup lang="ts">
/**
 * DSidebar — collapsible left navigation rail (w-64 expanded ⇄ w-14
 * collapsed), the zoo `AppSidebar` idiom. Structural chrome only: it owns
 * the collapse affordance and the frame, never the nav items themselves —
 * pass those through the default / `collapsed` slots.
 *
 * Do NOT use for transient overlays (drawers, command palettes) or for a
 * content-area sidebar that isn't primary app navigation — this is one
 * fixed rail per app shell.
 *
 * Consumes: `--d-*` tokens, `focusRingCompact`
 * (design-system.md §2, §6).
 */
import { focusRingCompact } from '../utils/dSemantics'

const props = withDefaults(
  defineProps<{
    /** Whether the rail is in its collapsed (w-14, icon-only) state. */
    collapsed?: boolean
  }>(),
  { collapsed: false },
)

const emit = defineEmits<{
  'update:collapsed': [value: boolean]
}>()

function toggle() {
  emit('update:collapsed', !props.collapsed)
}
</script>

<template>
  <aside
    :class="[
      'flex h-full flex-col border-r border-(--d-border) bg-(--d-bg-surface) transition-[width] duration-200',
      collapsed ? 'w-14' : 'w-64',
    ]"
  >
    <!-- Header: app mark / logo, plus the collapse toggle -->
    <div class="flex h-12 shrink-0 items-center gap-2 border-b border-(--d-border-subtle) px-3">
      <slot name="header" />
      <button
        type="button"
        :class="[
          'ml-auto flex size-6 shrink-0 items-center justify-center rounded-(--d-radius-xs) text-(--d-text-secondary) hover:bg-(--d-bg-hover)',
          focusRingCompact,
        ]"
        :aria-label="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
        :aria-pressed="collapsed"
        @click="toggle"
      >
        <UIcon
          :name="collapsed ? 'i-lucide-chevron-right' : 'i-lucide-chevron-left'"
          class="size-4"
        />
      </button>
    </div>

    <!-- Nav content: default slot when expanded, `collapsed` slot (icon rail) when not -->
    <div class="flex-1 overflow-y-auto p-2">
      <slot v-if="!collapsed" />
      <slot v-else name="collapsed" />
    </div>

    <!-- Optional footer (account switcher, version tag, ...) -->
    <div v-if="$slots.footer" class="shrink-0 border-t border-(--d-border-subtle) p-2">
      <slot name="footer" />
    </div>
  </aside>
</template>
