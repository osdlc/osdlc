<script setup lang="ts">
// @experimental
/**
 * The ◫ layout control — the mock's `.layoutctl` + `.lfly`.
 *
 * Four groups, in the mock's order: panel toggles, experience-strip position,
 * a quick appearance segment (density + light/dark), and the door to the full
 * Settings surface.
 *
 * THE PANEL TOGGLES DRIVE THE REAL PANE CONTROLLER. They read
 * `useActivePaneController()` — the same controller `usePaneCommands` binds
 * `mod+1..4` to and the same one a divider drag mutates — enumerate its
 * collapsible panes that are not hidden, and call its own `toggle`. There is no parallel boolean
 * anywhere in this component: collapse a pane by dragging it shut and this
 * menu already agrees, because it is reading rather than remembering. With no
 * group mounted the list is empty and the group renders nothing.
 *
 * DIVERGENCE from the mock, deliberate: click-to-open (click outside or Escape
 * to close) rather than hover-open, and no pin button. A hover-opened menu
 * closes on the way to any control inside it that is not perfectly contiguous.
 */
import type { PaneGroupController } from '@osdlc/panes-vue'

const paneController = useActivePaneController()
const strip = useExperienceStrip()
const appearance = useAppearance()
const router = useRouter()

const open = ref(false)
const root = ref<HTMLElement | null>(null)
import { SETTINGS_ROUTE } from '../utils/routes'

/**
 * Collapsible panes on screen, in render order, straight off the live
 * controller. A pane the page hides is left out: `toggle()` does nothing to it.
 */
const panes = computed(() => {
  const controller = paneController.value
  if (!controller) return []
  return controller.order
    .filter((id) => controller.configs[id]?.collapsible && !controller.state[id]?.hidden)
    .map((id) => ({
      id,
      title: controller.configs[id]?.title ?? id,
      side: controller.configs[id]?.side ?? 'start',
      // As a narrow window draws it: a drawer is on while it is open.
      collapsed: controller.isFolded(id) && !isOpenDrawer(controller, id),
    }))
})

function isOpenDrawer(controller: PaneGroupController, id: string) {
  return controller.drawers.value && controller.peeking.value === id
}

function paneIcon(side: string) {
  return side === 'end' ? 'i-lucide-panel-right' : 'i-lucide-panel-left'
}

function togglePane(id: string) {
  paneController.value?.toggle(id)
}

function openAppearanceSettings() {
  open.value = false
  router.push({ path: SETTINGS_ROUTE, query: { section: 'shell.appearance' } })
}

const densities = [
  { value: 'comfy', label: 'Comfy' },
  { value: 'cozy', label: 'Cozy' },
  { value: 'compact', label: 'Compact' },
  { value: 'trim', label: 'Trim' },
] as const

const modes = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
] as const

function onPointerDown(event: PointerEvent) {
  if (!open.value) return
  if (root.value && !root.value.contains(event.target as Node)) open.value = false
}
// Capture phase, and the press is claimed: other window listeners for Escape
// (ScopeFocusBand's exit) skip a press that is already `defaultPrevented`, so
// closing the flyout is the only thing this keystroke does.
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !open.value) return
  event.preventDefault()
  open.value = false
}

onMounted(() => {
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('keydown', onKeydown, true)
})
onUnmounted(() => {
  window.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <div ref="root" class="shell-layout" data-shell-layout-control>
    <button
      type="button"
      class="shell-layout__button touch-target"
      :class="{ 'shell-layout__button--on': open }"
      :aria-expanded="open"
      aria-haspopup="menu"
      aria-label="Layout"
      title="Layout — panels, experience strip, appearance"
      data-shell-layout-trigger
      @click="open = !open"
    >
      <UIcon name="i-lucide-layout-dashboard" class="shell-layout__icon" />
    </button>

    <div v-if="open" class="shell-layout__fly" role="menu" data-shell-layout-menu>
      <template v-if="panes.length">
        <p class="shell-layout__head">Panels</p>
        <div class="shell-layout__group" data-shell-layout-group="panels">
          <button
            v-for="pane in panes"
            :key="pane.id"
            type="button"
            class="shell-layout__seg"
            :class="{ 'shell-layout__seg--on': !pane.collapsed }"
            :data-shell-layout-pane="pane.id"
            :data-shell-layout-pane-visible="pane.collapsed ? 'false' : 'true'"
            :aria-pressed="!pane.collapsed"
            :title="`Toggle ${pane.title}`"
            @click="togglePane(pane.id)"
          >
            <UIcon :name="paneIcon(pane.side)" class="shell-layout__seg-icon" />
          </button>
        </div>
      </template>

      <p class="shell-layout__head">Experience strip</p>
      <div class="shell-layout__group" data-shell-layout-group="strip">
        <button
          type="button"
          class="shell-layout__seg"
          :class="{ 'shell-layout__seg--on': strip === 'top' }"
          data-shell-layout-strip="top"
          :aria-pressed="strip === 'top'"
          title="Across the titlebar"
          @click="strip = 'top'"
        >
          <UIcon name="i-lucide-panel-top" class="shell-layout__seg-icon" />
          Top
        </button>
        <button
          type="button"
          class="shell-layout__seg"
          :class="{ 'shell-layout__seg--on': strip === 'rail' }"
          data-shell-layout-strip="rail"
          :aria-pressed="strip === 'rail'"
          title="A left icon rail, VS Code style"
          @click="strip = 'rail'"
        >
          <UIcon name="i-lucide-panel-left" class="shell-layout__seg-icon" />
          Rail
        </button>
      </div>

      <p class="shell-layout__head">Density</p>
      <div class="shell-layout__group" data-shell-layout-group="density">
        <button
          v-for="option in densities"
          :key="option.value"
          type="button"
          class="shell-layout__seg"
          :class="{ 'shell-layout__seg--on': appearance.density.value === option.value }"
          :data-shell-layout-density="option.value"
          :aria-pressed="appearance.density.value === option.value"
          @click="appearance.setDensity(option.value)"
        >
          {{ option.label }}
        </button>
      </div>

      <p class="shell-layout__head">Appearance</p>
      <div class="shell-layout__group" data-shell-layout-group="mode">
        <button
          v-for="option in modes"
          :key="option.value"
          type="button"
          class="shell-layout__seg"
          :class="{ 'shell-layout__seg--on': appearance.resolvedMode.value === option.value }"
          :data-shell-layout-mode="option.value"
          :aria-pressed="appearance.resolvedMode.value === option.value"
          @click="appearance.setMode(option.value)"
        >
          <UIcon :name="option.icon" class="shell-layout__seg-icon" />
          {{ option.label }}
        </button>
      </div>

      <button
        type="button"
        class="shell-layout__settings"
        data-shell-layout-settings
        title="Themes, path style, corner radius, shadows"
        @click="openAppearanceSettings"
      >
        <UIcon name="i-lucide-palette" class="shell-layout__seg-icon" />
        All appearance settings…
      </button>
    </div>
  </div>
</template>

<style scoped>
.shell-layout {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
}

/* `.layoutctl{width:32px;height:28px;border:1px solid #cdcdd4;border-radius:7px}`
   — the height is the control-height token so it rides `data-density` (the
   mock hand-writes 24px under `.dn-compact`), unless the bar hosting it states
   one control height for the whole row, which only a merged titlebar does. */
.shell-layout__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: var(--shell-titlebar-control-h, var(--ds-control-h-sm));
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-group);
  background: var(--ds-bg-control);
  color: var(--ds-text-secondary);
  cursor: pointer;
}

.shell-layout__button:hover {
  background: var(--ds-bg-control-hover);
  color: var(--ds-text-primary);
}

.shell-layout__button--on {
  background: var(--ds-chip-on-bg);
  border-color: var(--ds-chip-on-border);
  color: var(--ds-accent-text);
}

.shell-layout__icon {
  width: 14px;
  height: 14px;
}

/* `.lfly{top:calc(100% + 6px);right:0;width:218px;border-radius:10px}` */
.shell-layout__fly {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 100;
  width: 218px;
  padding: 8px;
  border: 1px solid var(--ds-border-strong);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-elevated);
  box-shadow: var(--ds-shadow-popover);
}

/* `.lhead{font-size:9.5px;letter-spacing:.9px;text-transform:uppercase;
   font-weight:750;padding:2px 2px 6px}` + `.lhead+.lhead{padding-top:10px}` */
.shell-layout__head {
  margin: 0;
  padding: 2px 2px 6px;
  font-size: 9.5px;
  font-weight: 750;
  letter-spacing: 0.9px;
  text-transform: uppercase;
  color: var(--ds-text-label);
}

.shell-layout__group + .shell-layout__head {
  padding-top: 10px;
}

/* `.tgroup{display:flex;gap:1px;background:#e5e5ea;border:1px solid #cfcfd6;
   border-radius:8px;padding:1.5px}` */
.shell-layout__group {
  display: flex;
  gap: 1px;
  padding: 1.5px;
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-group);
  background: var(--ds-bg-chip);
}

/* `.tgroup .tbtn{height:25px;border-radius:6px;border:0;background:transparent}` */
.shell-layout__seg {
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 25px;
  min-width: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--ds-radius-control);
  background: transparent;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.shell-layout__seg:hover {
  color: var(--ds-text-primary);
}

/* `.tgroup .tbtn.on{background:#fff;color:var(--fg);box-shadow:0 .5px 2px #00000022}` */
.shell-layout__seg--on {
  background: var(--ds-bg-elevated);
  color: var(--ds-text-primary);
  font-weight: 550;
  box-shadow: var(--ds-shadow-control);
}

.shell-layout__seg-icon {
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
}

.shell-layout__settings {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  margin-top: 8px;
  padding: 5px 9px;
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-control);
  background: var(--ds-bg-control);
  color: var(--ds-text-primary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.shell-layout__settings:hover {
  background: var(--ds-bg-control-hover);
}

@media (pointer: coarse) {
  .shell-layout__seg,
  .shell-layout__settings {
    min-height: 44px;
  }
}
</style>
