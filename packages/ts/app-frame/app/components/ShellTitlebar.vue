<script setup lang="ts">
// @experimental
/**
 * The titlebar command deck — `m8-chrome.html`'s `.utitle`.
 *
 * Left to right: an optional traffic-light region, the context path, the ghost
 * search control, a flexible middle (the experience strip), a trailing
 * region, and the ◫ layout control. Every region is a slot, so a host fills
 * one without editing this file (extension contract §2b.3).
 *
 * HEIGHT IS THE TOKEN, not a number: `--ds-titlebar-h` already rides the
 * density axis, so this component restates none of its values. Inline padding
 * is `--ds-density-sp` for the same reason — the mock hand-writes
 * `padding:0 14px` and drops it to 10px under `.dn-compact`, which is the
 * density axis expressed twice.
 *
 * NO TRAFFIC LIGHTS PAINTED, ever: this component draws none itself, in
 * either mode. The default (`overlay` unset) is a stock DECORATED window — the
 * OS draws its own chrome above this bar entirely, and this stays a COMMAND
 * DECK, not a window titlebar. A host whose native window instead declares an
 * overlay title bar (Tauri's `titleBarStyle: 'Overlay'`, see
 * `useOverlayTitlebar`) passes `overlay`, and the OS paints its REAL traffic
 * lights straight into this bar's own row; this component only reserves that
 * space as a leading spacer and paints nothing over it.
 * The OS traffic lights sit at the top of the window's own row, placed by the
 * host's `trafficLightPosition` in `src-tauri/tauri.conf.json`. Its y must be
 * (bar height - 12) / 2. The merged bar (`.shell-titlebar--merged`) is a fixed
 * 52px whatever the density, so a merged product's y is (52 - 12) / 2 = 20; a
 * non-merged bar follows `--ds-titlebar-h` (46px at the default Cozy, so 17).
 * Revisit it when this row's height changes; this component cannot move
 * OS-drawn chrome.
 * `#lights` stays the seam for a host that instead goes fully undecorated and
 * draws its own.
 *
 * DRAGGING THE WINDOW is then this bar's job, since the overlay style removes
 * the OS titlebar that used to do it — hence `data-tauri-drag-region` on the
 * header, the overlay inset and the spacer. Two non-local facts govern it.
 * First, the capability: Tauri refuses every drag unless the window is granted
 * `core:window:allow-start-dragging`, which `core:window:default` does NOT
 * include — `@osdlc/app-frame/capabilities/shell-windows.json` grants it, and
 * `scripts/sync-tauri-capabilities.ts` copies that into each app. Second, the
 * target: Tauri walks up from the mousedown target and a bare attribute drags
 * only on a DIRECT hit, so a child that covers one of these boxes must carry
 * the attribute itself (`ShellExperienceStrip` does, for `#center`); buttons
 * and links keep their clicks unless they carry the attribute themselves.
 *
 * The `leading`, `path` and readout regions follow `useShellRegions()`
 * (`appConfig.shell.chrome.profile`): the `workbench` preset keeps the vault
 * switcher and context path; `single-experience` swaps them for the product's
 * name and adds the health pill, activity indicator and settings button
 * (`ShellTitlebarReadouts`).
 *
 * `merged` (`appConfig.shell.chrome.titlebar: 'merged'`) gives the bar
 * –7's WINDOW-titlebar geometry (the numbers are on
 * `.shell-titlebar--merged`), where `overlay` above governs only the OS-lights
 * region and the drag. They are separate props because they are separate
 * facts: a host may have an overlay window without asking for the merged bar's
 * proportions.
 *
 * `material` is the last of the three: the bar paints `--ds-material-titlebar`
 * rather than `--ds-bg-panel`, and reads `--ds-material-blur` — one of the two
 * tokens `backdrop-filter` may read (design-system.md §2b). Both default to the
 * opaque surface this bar has always painted, so a theme with no translucent
 * thesis renders unchanged even with the gate on.
 *
 * A tint published with `reach: 'window'` (see `useChromeTint`) paints this bar
 * in the item's hue — the mock's `.win.focused .utitle` — so a focused window
 * says which item it is in its own chrome rather than in a band that could be
 * scrolled past. A tint with the default `stack` reach leaves this bar
 * untouched, which is what keeps the in-window focus band's rendering
 * unchanged.
 */
import {
  chromeTintReachesWindow,
  chromeTintStyle,
  useChromeTint,
} from '../composables/useChromeTint'

const props = withDefaults(
  defineProps<{
    /**
     * True when the host's native window draws a macOS overlay title bar, so
     * the OS's real traffic lights land in THIS row instead of a separate one
     * above it. The default layout passes `useWindowOverlayTitlebar()`; see the
     * module doc.
     */
    overlay?: boolean
    /**
     * True when the product asked for the merged bar's own geometry through
     * `appConfig.shell.chrome.titlebar: 'merged'`. Independent
     * of {@link overlay}; see the module doc.
     */
    merged?: boolean
    /** True when `appConfig.shell.chrome.material` asked for translucent chrome. */
    material?: boolean
  }>(),
  { overlay: false, merged: false, material: false },
)

const path = useContextPath()
const regions = useShellRegions()
const appConfig = useAppConfig()
const chromeTint = useChromeTint()
const access = useAccess()
const windowTinted = computed(() => chromeTintReachesWindow(chromeTint.value))
</script>

<template>
  <header
    class="shell-titlebar"
    :class="{ 'shell-titlebar--merged': props.merged, 'shell-titlebar--material': props.material }"
    data-shell-titlebar
    :data-shell-titlebar-merged="props.merged ? '' : undefined"
    :data-shell-titlebar-overlay="props.overlay ? '' : undefined"
    :data-shell-titlebar-tint="windowTinted ? '' : undefined"
    :data-tauri-drag-region="props.overlay ? '' : undefined"
    :style="windowTinted ? chromeTintStyle(chromeTint) : undefined"
  >
    <!-- Reserves the OS's real traffic-light region when `overlay` is set —
         see the module doc. Empty by construction, so it is also the one drag
         handle no slotted content can ever cover. -->
    <div
      v-if="props.overlay"
      class="shell-titlebar__overlay-inset"
      data-tauri-drag-region
      aria-hidden="true"
    />
    <!-- Traffic lights + a drag region would live here for an undecorated host. -->
    <slot name="lights" />
    <!-- A one-experience product (`profile.preset: 'single-experience'`) shows
         its own name and mark here; a host's `#leading` still wins. -->
    <slot name="leading">
      <ShellProductIdentity
        v-if="regions.identity"
        :name="appConfig.product.name"
        :icon="appConfig.product.icon"
      />
    </slot>

    <slot name="path">
      <ShellContextPath v-if="regions.path && path.length" class="shell-titlebar__path" />
    </slot>

    <slot name="search">
      <ShellSearchIndicator />
    </slot>

    <!-- The flexible middle. The layout fills `#center` with the experience
         strip when it shows; otherwise it is the spacer that pushes the
         trailing cluster right.
         Under `overlay` it drags — but only where nothing is slotted over it,
         so a host filling `#center` with something that stretches owns the
         drag region for that run. See the module doc. -->
    <div class="shell-titlebar__spacer" :data-tauri-drag-region="props.overlay ? '' : undefined">
      <slot name="center" />
    </div>

    <span
      v-if="access.ready.value && access.readOnly.value"
      class="shell-titlebar__view-only"
      data-shell-view-only
      title="This link can look but not change anything"
    >
      View only
    </span>

    <slot name="trailing" />

    <!-- The one-experience readouts: health pill, activity indicator, settings
         button. Each is off in the workbench profile, so nothing renders. -->
    <slot name="readouts">
      <ShellTitlebarReadouts />
    </slot>

    <slot name="layout">
      <ShellLayoutControl v-if="regions.layoutControl" />
    </slot>
  </header>
</template>

<style scoped>
/* A quiet pill: says why edits are off without competing with the controls. */
.shell-titlebar__view-only {
  flex: 0 0 auto;
  padding: 2px 8px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-control);
  font-size: 11px;
  color: var(--ds-text-secondary);
}

/* `.utitle{height:46px;display:flex;align-items:center;gap:10px;padding:0 14px;
   border-bottom:1px solid #dcdce1;user-select:none}` */
.shell-titlebar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
  height: var(--ds-titlebar-h);
  padding-inline: var(--ds-density-sp);
  border-bottom: 1px solid var(--ds-border);
  background: var(--ds-bg-panel);
  color: var(--ds-text-secondary);
  user-select: none;
  /* The identity-dot overlap ring is cut in this bar's own ground. */
  --shell-dot-ring: var(--ds-bg-panel);
}

/* ── The merged bar (`appConfig.shell.chrome.titlebar: 'merged'`).
   –7's numbers: one 52px row instead of two, 20px inline padding, 28px
   controls. The height is a literal here where the stacked bar's is a token,
   because a merged bar is a WINDOW titlebar and macOS gives that row 52px
   whatever the app's density is — a density that shrank it would put the OS's
   own lights outside the row that carries them. The lights region itself is
   `.shell-titlebar__overlay-inset` below, which `overlay` governs. */
.shell-titlebar--merged {
  height: 52px;
  padding-inline: 20px;
  /* The one control height for this bar's controls and a host's own slotted
     ones. Declared only here, so on a stacked bar each control keeps its own
     fallback height. */
  --shell-titlebar-control-h: 28px;
}

/* ── Materials (`appConfig.shell.chrome.material`). The ground moves to the
   §2b material token and the bar reads the one blur radius the materials
   share. Declared BEFORE the tint block below on purpose: a focused window
   saying which item it is in its own chrome outranks translucency. */
.shell-titlebar--material {
  background: var(--ds-material-titlebar);
  backdrop-filter: blur(var(--ds-material-blur));
  --shell-dot-ring: var(--ds-material-titlebar);
}

/* THE WINDOW TINT — the mock's own vault-hue ratios, read from the
   `--ds-vault-wash-strength` / `--ds-vault-edge-strength` tokens that own them
   rather than written here. Both are `color-mix` over the tier the bar already
   paints, so the tint follows every theme and both colour modes with no
   per-theme rule. `ScopeFocusBand` reads the same tokens, so the two surfaces
   share one ratio.

   Declared next to `--ds-vault-color` on the same element for the reason
   `chromeTintStyle` documents: a `var()`-composed custom property resolves
   where it is DECLARED. The strengths are plain percentages, so they inherit
   from `:root`/`.dark` and re-substitute in this element's own mix. */
.shell-titlebar[data-shell-titlebar-tint] {
  background: color-mix(
    in srgb,
    var(--ds-vault-color) var(--ds-vault-wash-strength),
    var(--ds-bg-panel)
  );
  border-bottom-color: color-mix(
    in srgb,
    var(--ds-vault-color) var(--ds-vault-edge-strength),
    transparent
  );
  --shell-dot-ring: color-mix(
    in srgb,
    var(--ds-vault-color) var(--ds-vault-wash-strength),
    var(--ds-bg-panel)
  );
}

/* A narrow window (`NARROW_WINDOW_WIDTH`) has room for the vault, search and the experiences, not for the
   path as well. The leading region and the strip already name both its ends. */
@media not all and (min-width: 900px) {
  .shell-titlebar__path {
    display: none;
  }
}

.shell-titlebar__spacer {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  justify-content: flex-start;
}

/* The mock's own `.utitle .lights` region (m8-chrome.html): three 12px circles
   + two 8px gaps + a 4px margin-right = 56px. This is measured from the END of
   the header's own `padding-inline` (`--ds-density-sp`), not from the window
   edge — that left padding already sits before this spacer, so the mock's 14px
   is NOT counted again here. macOS paints its real traffic lights into roughly
   that footprint under `titleBarStyle: 'Overlay'`, so an overlay host reserves
   it here instead of drawing under them. */
.shell-titlebar__overlay-inset {
  flex: 0 0 auto;
  width: var(--shell-titlebar-overlay-inset, 56px);
}
</style>
