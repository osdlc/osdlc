<script setup lang="ts">
// @experimental
/**
 * Centre-stage sub-function tabs — `m6-subfunctions.html`'s `.etabs`.
 *
 * The second level of the experience axis. The strip picks the experience; this
 * picks the function inside it, and the two never occupy the same row.
 *
 * CHROME ONLY, deliberately. Selecting a tab writes `?fn=<id>` and carries the
 * module's own query keys through unchanged; no module's data is wired here. A
 * module reads the query and renders its own view.
 *
 * The strip renders nothing when the active module declares no sub-functions —
 * absence is the declaration, and a single-view experience gets no empty
 * tab row.
 */
import {
  carriedModuleQuery,
  useActiveSubFunction,
  useSubFunctionNavigation,
} from '../composables/useSubFunction'
import { subFunctionRoute, type SubFunctionDecl } from '../composables/useContributions'
import { useExperienceStripLevel } from '../composables/useExperienceStrip'
import { useShellChromeOverride } from '../composables/useShellChromeOverride'

const route = useRoute()
const state = useActiveSubFunction()
const { select } = useSubFunctionNavigation()

/**
 * The module's own query, carried onto every tab's `:to`. A tab click must not
 * re-point the stage at another scope item, nor reset the view the module
 * encoded beside it.
 */
const carry = computed(() => carriedModuleQuery(route))

/**
 * A standalone product PROMOTED this row into the titlebar (see
 * `useExperienceStrip.ts`'s two levels), so rendering it here as well would
 * draw the same tabs twice. The level is a host decision, read once.
 */
const stripLevel = useExperienceStripLevel()
// A page's `hideStrip` claim hides this row too, not only the titlebar strip.
const chromeOverride = useShellChromeOverride()
// A one-experience product turns this row off: absent, not hidden.
const regions = useShellRegions()

/**
 * A plain click switches the function in place, with `replace` so walking the
 * tabs costs no history entry. A modifier or non-primary click is the browser's:
 * the tab's real href opens in a new tab or window, as RouterLink itself allows.
 */
function onTabClick(event: MouseEvent, fn: SubFunctionDecl) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
    return
  }
  event.preventDefault()
  void select(state.value.module!, fn)
}
</script>

<template>
  <nav
    v-if="
      regions.subFunctions &&
      !chromeOverride.hideStrip &&
      stripLevel !== 'sub-functions' &&
      state.module &&
      state.subFunctions.length
    "
    class="shell-fns"
    data-shell-subfunctions
    :data-shell-subfunctions-module="state.module.id"
    aria-label="Sub-functions"
  >
    <NuxtLink
      v-for="fn in state.subFunctions"
      :key="fn.id"
      :to="subFunctionRoute(state.module, fn, carry)"
      class="shell-fns__tab"
      :class="{ 'shell-fns__tab--on': state.active?.id === fn.id }"
      :data-shell-subfunction="fn.id"
      :data-shell-subfunction-active="state.active?.id === fn.id ? 'true' : 'false'"
      :title="`${state.module.title} · ${fn.title}`"
      @click="onTabClick($event, fn)"
    >
      <UIcon v-if="fn.icon" :name="fn.icon" class="shell-fns__glyph" />
      <span>{{ fn.title }}</span>
    </NuxtLink>
  </nav>
</template>

<style scoped>
/* `.etabs{display:flex;align-items:flex-end;gap:2px;padding:8px 16px 0;
   flex:0 0 auto;overflow-x:auto;scrollbar-width:none}` */
.shell-fns {
  display: flex;
  flex: 0 0 auto;
  align-items: flex-end;
  gap: 2px;
  padding: 8px 16px 0;
  overflow-x: auto;
  scrollbar-width: none;
  background: var(--ds-bg-base);
}

.shell-fns::-webkit-scrollbar {
  display: none;
}

/* `.etabs button{gap:7px;padding:7px 13px;font-size:12.5px;color:var(--fg2)}`
   plus the mock's tab silhouette (rounded top corners, hairline, no bottom). */
.shell-fns__tab {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: var(--ds-radius-surface) var(--ds-radius-surface) 0 0;
  color: var(--ds-text-secondary);
  font-size: 12.5px;
  white-space: nowrap;
}

.shell-fns__tab:hover {
  color: var(--ds-text-primary);
  background: var(--ds-bg-hover);
}

/* `.etabs button.on{background:#fff;border-color:#e3e3e8;color:var(--fg);
   font-weight:650;box-shadow:0 -2px 8px #0000000a}` — the active tab reads as
   the surface it opens onto, which is what makes it a tab rather than a chip. */
.shell-fns__tab--on {
  background: var(--ds-bg-surface);
  border-color: var(--ds-border);
  color: var(--ds-text-primary);
  font-weight: 650;
}

.shell-fns__glyph {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}

@media (pointer: coarse) {
  .shell-fns__tab {
    min-height: 44px;
  }
}
</style>
