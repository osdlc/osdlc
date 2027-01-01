<script setup lang="ts">
// @experimental
/**
 * The experience rail — `m5-rail.html`'s `.xrail`, the VS Code-style
 * placement of the same axis the titlebar strip carries.
 *
 * 46px wide, 34×33 icon buttons, an accent wash plus an inset ring on the
 * active one. It occupies the layout's sidebar region: 46px instead of 256px
 * for the same axis.
 *
 * Right-click moves it back to the titlebar, through the same registered
 * context menu the strip uses — one menu, two mount points, so the two
 * placements cannot disagree about what the move does.
 *
 * The settings link is shell-owned rather than a registered experience, so it
 * renders below a separator rather than in the entry loop, the way the mock's
 * `rsep` divides the rail.
 *
 * `material` (`appConfig.shell.chrome.material`) swaps the rail's opaque ground
 * for `--ds-material-sidebar` and reads `--ds-material-blur` — one of the two
 * tokens `backdrop-filter` may read (design-system.md §2b). Both default to the
 * surface the rail already painted, so the gate shows only under a theme with a
 * translucent thesis.
 */
import {
  activeStripEntry,
  useExperienceStripEntries,
  EXPERIENCE_STRIP_MENU,
  type ExperienceStripEntry,
} from '../composables/useExperienceStrip'
import { useActiveSubFunction, useSubFunctionNavigation } from '../composables/useSubFunction'
// Imported rather than auto-imported: `samePath` is a frame `app/utils` export,
// and a host whose typecheck does not pull the layer's auto-import map (SDF's
// does not) reports it as missing on the template. An explicit import costs
// nothing at runtime and makes the component checkable in any host.
import { samePath } from '../utils/routes'

withDefaults(defineProps<{ material?: boolean }>(), { material: false })

const entries = useExperienceStripEntries()
const route = useRoute()
const active = computed(() => activeStripEntry(entries.value, route.path))

// The rail carries whatever level the strip carries — one entry source, two
// mount points, so a standalone product's rail placement shows its
// sub-functions rather than a single lit experience icon. See
// `ShellExperienceStrip.vue` for why activation and navigation differ at the
// sub-function level.
const subState = useActiveSubFunction()
const { select } = useSubFunctionNavigation()

function isOn(entry: ExperienceStripEntry): boolean {
  if (entry.subFunctionId === undefined) return active.value?.to === entry.to
  return (
    subState.value.module?.id === entry.moduleId &&
    subState.value.active?.id === entry.subFunctionId
  )
}

function onClick(entry: ExperienceStripEntry, event: MouseEvent): void {
  if (entry.subFunctionId === undefined || !entry.module) return
  const fn = entry.module.subFunctions?.find((f) => f.id === entry.subFunctionId)
  if (!fn) return
  event.preventDefault()
  void select(entry.module, fn)
}
</script>

<template>
  <ShellContextTarget
    :type="EXPERIENCE_STRIP_MENU"
    subject="strip"
    tag="aside"
    class="shell-rail"
    :class="{ 'shell-rail--material': material }"
    data-shell-experience-strip="rail"
  >
    <NuxtLink
      v-for="entry in entries"
      :key="entry.to"
      :to="entry.to"
      class="shell-rail__tab touch-menu"
      :class="{ 'shell-rail__tab--on': isOn(entry) }"
      :data-shell-experience="entry.moduleId"
      :data-shell-experience-active="isOn(entry) ? 'true' : 'false'"
      :data-shell-strip-subfunction="entry.subFunctionId"
      :title="
        entry.subFunctionId && entry.module ? `${entry.module.title} · ${entry.label}` : entry.label
      "
      :aria-label="entry.label"
      @click="onClick(entry, $event)"
    >
      <UIcon v-if="entry.icon" :name="entry.icon" class="shell-rail__glyph" />
      <span v-else class="shell-rail__initial">{{ entry.label.slice(0, 1) }}</span>
    </NuxtLink>

    <p v-if="!entries.length" class="shell-rail__empty" title="no experiences installed">…</p>

    <div class="shell-rail__spacer" />
    <div class="shell-rail__sep" />

    <NuxtLink
      to="/settings"
      class="shell-rail__tab touch-menu"
      :class="{ 'shell-rail__tab--on': samePath(route.path, '/settings') }"
      title="Settings"
      aria-label="Settings"
      data-shell-rail-settings
    >
      <UIcon name="i-lucide-settings" class="shell-rail__glyph" />
    </NuxtLink>
  </ShellContextTarget>
</template>

<style scoped>
/* `.xrail{width:46px;background:#e7e7eb;border-right:1px solid #dedee3;
   flex-direction:column;align-items:center;padding:8px 0 10px;gap:2px}` */
.shell-rail {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 46px;
  height: 100%;
  padding: 8px 0 10px;
  border-right: 1px solid var(--ds-border);
  background: var(--ds-bg-rail);
  overflow-y: auto;
  overflow-x: hidden;
}

/* ── Materials (`appConfig.shell.chrome.material`), design-system.md §2b. */
.shell-rail--material {
  background: var(--ds-material-sidebar);
  backdrop-filter: blur(var(--ds-material-blur));
}

/* `.xrail button{width:34px;height:33px;border-radius:8px;filter:grayscale(1);
   opacity:.6}` */
.shell-rail__tab {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 33px;
  border-radius: var(--ds-radius-control);
  color: var(--ds-text-secondary);
  opacity: 0.6;
}

.shell-rail__tab:hover {
  opacity: 0.95;
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

/* `.xrail button.on{background:#0a60ff1c;opacity:1;
   box-shadow:inset 0 0 0 1px #0a60ff3a}` */
.shell-rail__tab--on {
  opacity: 1;
  background: var(--ds-chip-on-bg);
  color: var(--ds-accent-text);
  box-shadow: inset 0 0 0 1px var(--ds-chip-on-border);
}

.shell-rail__glyph {
  width: 16px;
  height: 16px;
}

.shell-rail__initial {
  font-size: 13px;
  font-weight: 600;
}

.shell-rail__spacer {
  flex: 1 1 auto;
}

/* `.xrail .rsep{width:22px;border-top:1px solid #d0d0d6;margin:5px 0}` */
.shell-rail__sep {
  width: 22px;
  margin: 5px 0;
  border-top: 1px solid var(--ds-border);
}

.shell-rail__empty {
  margin: 0;
  color: var(--ds-text-muted);
  font-size: 12px;
}

@media (pointer: coarse) {
  .shell-rail__tab {
    width: 44px;
    height: 44px;
  }
}
</style>
