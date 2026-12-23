<script lang="ts">
// Shared item/group shape for the DsMenu family (DsMenu, DsContextMenu,
// DsCommandPalette all compose these types). Lives beside its primary renderer
// rather than in app/utils.
import type { ActionIntent } from '../utils/dsSemantics'

export interface DsMenuItem {
  key: string
  label: string
  disabled?: boolean
  /** `danger` for destructive rows; `neutral` (default) otherwise. */
  intent?: Extract<ActionIntent, 'neutral' | 'danger'>
  /** Short keyboard-shortcut label rendered via `UKbd` (e.g. "⌘K"). */
  trailingHint?: string
  /** Plain-text trailing hint (e.g. a folder path), rendered without a chip. */
  trailingText?: string
  /** `DsCommandPalette` only: a second, muted line under the label. */
  secondary?: string
  /** `DsCommandPalette` only: an icon name (e.g. `i-lucide-file`) at the row start. */
  icon?: string
}

export interface DsMenuGroup {
  /** Optional section heading; omit for an unlabeled group. */
  label?: string
  items: DsMenuItem[]
}
</script>

<script setup lang="ts">
// @experimental
// `DsMenu` — a grouped, selectable list of `DsMenuRow` entries on the
// `overlay` surface tier (shadowed, elevated). Use for dropdown menus,
// popover option lists, and anywhere a flat `DsMenuItem[]` needs section
// headers.
//
// Do NOT use directly for the right-click surface (`DsContextMenu` wraps
// this with cursor positioning) or the ⌘K launcher (`DsCommandPalette`
// owns filtering + keyboard nav and renders `DsMenuRow`s in its own modal).
//
// ## `maxHeight` scrolls the card, not a box around it
//
// A menu with more items than the window has room for has to scroll
// somewhere, and the element that scrolls must be this one — the one
// carrying the background, the border, the radius and the `overlay`
// tier's shadow. Wrapping DsMenu in a scroll container instead puts
// `overflow` on an ancestor of the shadow, and `overflow` clips a child's
// box-shadow: every menu loses its elevation, including short ones that
// never scroll, and a tall one scrolls its own rounded top and bottom
// edges out of view.
//
// Unset by default: a menu sized by its content gets no max-height, no
// scroll container, nothing clipped.
//
// Consumes: surfaceClasses('overlay'), DsMenuRow, `--ds-text-muted`,
// `--ds-border-subtle`.
import { surfaceClasses, type DsSize } from '../utils/dsSemantics'
// Explicit import (not just relying on Nuxt's component auto-import):
// keeps DsMenu renderable under plain-Vite hosts (Storybook) that don't
// scan app/components the way the Nuxt runtime does.
import DsMenuRow from './DsMenuRow.vue'

withDefaults(
  defineProps<{
    groups: DsMenuGroup[]
    /** Key of the currently-selected item, if any. */
    selectedKey?: string
    size?: DsSize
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

/** A group's label and its count among the groups with that label, since two may share one. */
function groupKey(groups: DsMenuGroup[], index: number): string {
  const label = groups[index]!.label ?? ''
  const nth = groups.slice(0, index).filter((g) => (g.label ?? '') === label).length
  return `${label}-${nth}`
}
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
    <template v-for="(group, gi) in groups" :key="groupKey(groups, gi)">
      <div
        v-if="group.label"
        class="px-2 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-(--ds-text-muted) uppercase"
      >
        {{ group.label }}
      </div>
      <DsMenuRow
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
          <span class="text-(--ds-text-muted)">{{ item.trailingText }}</span>
        </template>
      </DsMenuRow>
      <div v-if="gi < groups.length - 1" class="my-1 h-px bg-(--ds-border-subtle)" />
    </template>
  </div>
</template>
