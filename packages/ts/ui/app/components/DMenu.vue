<script lang="ts">
// Shared item/group shape for the DMenu family (DMenu, DContextMenu,
// DCommandPalette all compose these types). Lives beside its primary renderer
// rather than in app/utils.
import type { ActionIntent } from '../utils/dSemantics'

export interface DMenuItem {
  key: string
  label: string
  disabled?: boolean
  /** `danger` for destructive rows; `neutral` (default) otherwise. */
  intent?: Extract<ActionIntent, 'neutral' | 'danger'>
  /** Short keyboard-shortcut label rendered via `UKbd` (e.g. "⌘K"). */
  trailingHint?: string
  /** Plain-text trailing hint (e.g. a folder path), rendered without a chip. */
  trailingText?: string
  /** `DCommandPalette` only: a second, muted line under the label. */
  secondary?: string
  /** `DCommandPalette` only: an icon name (e.g. `i-lucide-file`) at the row start. */
  icon?: string
}

export interface DMenuGroup {
  /** Optional section heading; omit for an unlabeled group. */
  label?: string
  items: DMenuItem[]
}
</script>

<script setup lang="ts">
// `DMenu` — a grouped, selectable list of `DMenuRow` entries on the
// `overlay` surface tier (shadowed, elevated). Use for dropdown menus,
// popover option lists, and anywhere a flat `DMenuItem[]` needs section
// headers.
//
// Do NOT use directly for the right-click surface (`DContextMenu` wraps
// this with cursor positioning) or the ⌘K launcher (`DCommandPalette`
// owns filtering + keyboard nav and renders `DMenuRow`s in its own modal).
//
// ## `maxHeight` scrolls the card, not a box around it
//
// A menu with more items than the window has room for has to scroll
// somewhere, and the element that scrolls must be this one — the one
// carrying the background, the border, the radius and the `overlay`
// tier's shadow. Wrapping DMenu in a scroll container instead puts
// `overflow` on an ancestor of the shadow, and `overflow` clips a child's
// box-shadow: every menu loses its elevation, including short ones that
// never scroll, and a tall one scrolls its own rounded top and bottom
// edges out of view.
//
// Unset by default: a menu sized by its content gets no max-height, no
// scroll container, nothing clipped.
//
// Consumes: surfaceClasses('overlay'), DMenuRow, `--d-text-muted`,
// `--d-border-subtle`.
import { surfaceClasses, type DSize } from '../utils/dSemantics'
// Explicit import (not just relying on Nuxt's component auto-import):
// keeps DMenu renderable under plain-Vite hosts (Storybook) that don't
// scan app/components the way the Nuxt runtime does.
import DMenuRow from './DMenuRow.vue'

withDefaults(
  defineProps<{
    groups: DMenuGroup[]
    /** Key of the currently-selected item, if any. */
    selectedKey?: string
    size?: DSize
    /**
     * A CSS length capping the menu's height, e.g. `calc(100dvh - 16px)`.
     * Past it the menu scrolls itself. Omit for a menu sized by its items.
     */
    maxHeight?: string
    /** Gives each row `role="menuitem"`, for a menu inside a `role="menu"` element. */
    menu?: boolean
  }>(),
  { size: 'sm', menu: false },
)

defineEmits<{ select: [key: string] }>()
</script>

<template>
  <!-- `overscroll-contain` rides with the cap: a menu with nothing to scroll
       should not be swallowing the page's scroll chain. The rows keep their
       height under the cap (`*:shrink-0`): the card scrolls, the rows do not shrink. -->
  <div
    class="flex min-w-[180px] flex-col gap-0.5 p-1 *:shrink-0"
    :class="[surfaceClasses('overlay'), maxHeight ? 'overflow-y-auto overscroll-contain' : '']"
    :style="maxHeight ? { maxHeight } : undefined"
  >
    <template v-for="(group, gi) in groups" :key="group.label ?? gi">
      <div
        v-if="group.label"
        class="px-2 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-(--d-text-muted) uppercase"
      >
        {{ group.label }}
      </div>
      <DMenuRow
        v-for="item in group.items"
        :key="item.key"
        :selected="item.key === selectedKey"
        :disabled="item.disabled"
        :intent="item.intent"
        :size="size"
        :role="menu ? 'menuitem' : undefined"
        @click="$emit('select', item.key)"
      >
        {{ item.label }}
        <template v-if="item.trailingHint" #trailing>
          <UKbd>{{ item.trailingHint }}</UKbd>
        </template>
        <template v-else-if="item.trailingText" #trailing>
          <span class="text-(--d-text-muted)">{{ item.trailingText }}</span>
        </template>
      </DMenuRow>
      <div v-if="gi < groups.length - 1" class="my-1 h-px bg-(--d-border-subtle)" />
    </template>
  </div>
</template>
