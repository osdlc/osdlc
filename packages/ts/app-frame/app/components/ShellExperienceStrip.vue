<script setup lang="ts">
// @experimental
/**
 * The titlebar experience strip — `m5-rail.html` / `m6-subfunctions.html`'s
 * `.ttabs`.
 *
 * Icon-first with the label collapsed to zero width, expanding on hover and
 * for the active entry. That is what buys the replacement of a 256px sidebar:
 * at rest the whole experience axis costs roughly one icon per experience, and
 * the labels are one hover away rather than one navigation away.
 *
 * The mock's numbers, kept: `gap:1px`, `padding:5px 10px`, `font-size:12px`,
 * `border-radius:7px` (`--ds-radius-group`), label `max-width:0 → 96px` over
 * `.18s`, opacity over `.14s`, inactive glyphs at `opacity:.65`. Reduced
 * motion turns the transitions off.
 *
 * RIGHT-CLICK MOVES IT. `ShellContextTarget` opens the shared context-menu
 * host against `EXPERIENCE_STRIP_MENU`, whose two rows are registered from a
 * frame plugin through the ordinary public `registerContextMenu` API.
 */
import {
  activeStripEntry,
  useExperienceStripEntries,
  EXPERIENCE_STRIP_MENU,
  type ExperienceStripEntry,
} from '../composables/useExperienceStrip'
import { useActiveSubFunction, useSubFunctionNavigation } from '../composables/useSubFunction'

const props = withDefaults(
  defineProps<{
    /**
     * True when the host's native window draws an OS overlay title bar, in
     * which case this strip is part of the window's own drag surface. The
     * default layout passes `useWindowOverlayTitlebar()`; see `ShellTitlebar`.
     */
    overlay?: boolean
  }>(),
  { overlay: false },
)

const entries = useExperienceStripEntries()
const route = useRoute()
const active = computed(() => activeStripEntry(entries.value, route.path))

// ── The standalone level.
//
// When the strip carries SUB-FUNCTIONS (a single-experience product),
// every entry shares one path, so "which is on" cannot be a path comparison —
// it is the same `?fn=` resolution the centre tabs use, read from the same
// composable so the two levels can never disagree about what is selected.
const subState = useActiveSubFunction()
const { select } = useSubFunctionNavigation()

function isOn(entry: ExperienceStripEntry): boolean {
  if (entry.subFunctionId === undefined) return active.value?.to === entry.to
  return (
    subState.value.module?.id === entry.moduleId &&
    subState.value.active?.id === entry.subFunctionId
  )
}

/**
 * Selecting a sub-function `replace`s: three tab clicks cost zero history
 * entries, and the titlebar placement must not change that.
 */
function onClick(entry: ExperienceStripEntry, event: MouseEvent): void {
  if (entry.subFunctionId === undefined || !entry.module) return
  const fn = entry.module.subFunctions?.find((f) => f.id === entry.subFunctionId)
  if (!fn) return
  event.preventDefault()
  void select(entry.module, fn)
}
</script>

<template>
  <!-- This root is `flex:1 1 auto` inside the titlebar's spacer, so it COVERS
       the spacer's own drag region: without the attribute here the whole
       middle of an overlay titlebar is dead to a mouse-down, leaving only the
       traffic-light inset and the header's gaps. The tab links stay clickable
       either way — Tauri never drags from an anchor — so the draggable run is
       whatever the tabs do not fill. Bare rather than `deep` because
       `Cargo.toml` floors Tauri at `2` and `deep` arrived in 2.11, where an
       older script would match the value to nothing and drag nowhere. -->
  <ShellContextTarget
    v-if="entries.length"
    :type="EXPERIENCE_STRIP_MENU"
    subject="strip"
    class="shell-strip"
    data-shell-experience-strip="top"
    :data-tauri-drag-region="props.overlay ? '' : undefined"
  >
    <NuxtLink
      v-for="entry in entries"
      :key="entry.to"
      :to="entry.to"
      class="shell-strip__tab touch-target touch-menu"
      :class="{ 'shell-strip__tab--on': isOn(entry) }"
      :data-shell-experience="entry.moduleId"
      :data-shell-experience-active="isOn(entry) ? 'true' : 'false'"
      :data-shell-strip-subfunction="entry.subFunctionId"
      :title="
        entry.subFunctionId && entry.module ? `${entry.module.title} · ${entry.label}` : entry.label
      "
      @click="onClick(entry, $event)"
    >
      <UIcon v-if="entry.icon" :name="entry.icon" class="shell-strip__glyph" />
      <span class="shell-strip__label">{{ entry.label }}</span>
    </NuxtLink>
  </ShellContextTarget>
</template>

<style scoped>
/* `.ttabs{display:flex;align-items:center;gap:1px;overflow-x:auto;
   scrollbar-width:none}` */
.shell-strip {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  gap: 1px;
  overflow-x: auto;
  scrollbar-width: none;
}

.shell-strip::-webkit-scrollbar {
  display: none;
}

/* `.ttabs button{gap:5px;padding:5px 10px;font-size:12px;color:var(--fg2);
   border-radius:7px;white-space:nowrap}` */
.shell-strip__tab {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  padding: 5px 10px;
  border-radius: var(--ds-radius-group);
  color: var(--ds-text-secondary);
  font-size: 12px;
  white-space: nowrap;
}

.shell-strip__tab:hover {
  color: var(--ds-text-primary);
  background: var(--ds-bg-hover);
}

/* `.ttabs button.on{background:#0a60ff16;color:var(--accent);font-weight:650}`
   — `--ds-chip-on-bg` is the accent wash (`--ds-wash-firm`), derived once in the
   token tier, so the strip inherits every theme's accent without restating a mix. */
.shell-strip__tab--on {
  background: var(--ds-chip-on-bg);
  color: var(--ds-accent-text);
  font-weight: 650;
}

/* `.ttabs button .g{font-size:13.5px;filter:grayscale(1);opacity:.65}` */
.shell-strip__glyph {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
  opacity: 0.65;
  transition: opacity var(--ds-motion-fast, 0.14s ease);
}

.shell-strip__tab:hover .shell-strip__glyph,
.shell-strip__tab--on .shell-strip__glyph {
  opacity: 1;
}

/* THE HOVER-EXPAND. `max-width:0;opacity:0;overflow:hidden` at rest,
   `96px`/`1`/`margin-left:5px` on hover or when active. */
.shell-strip__label {
  max-width: 0;
  margin-left: 0;
  overflow: hidden;
  opacity: 0;
  white-space: nowrap;
  transition:
    max-width 0.18s ease,
    opacity 0.14s ease,
    margin 0.18s ease;
}

.shell-strip__tab:hover .shell-strip__label,
.shell-strip__tab--on .shell-strip__label {
  max-width: 96px;
  margin-left: 5px;
  opacity: 1;
}

/* The strip scrolls sideways, so it clips what its tabs reach above and below. */
@media (pointer: coarse) {
  .shell-strip {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .shell-strip__label,
  .shell-strip__glyph {
    transition: none;
  }
}
</style>
